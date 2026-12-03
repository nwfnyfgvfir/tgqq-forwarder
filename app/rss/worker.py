from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import Awaitable, Callable
from datetime import timedelta
from itertools import batched

from sqlalchemy import insert, select, union_all, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from telegram.error import BadRequest, Forbidden, NetworkError, RetryAfter, TelegramError

from app.config import Settings
from app.rss.errors import RssError
from app.rss.formatting import (
    EXCLUDE_KEYWORD_SKIP_PREFIX,
    INCLUDE_KEYWORD_SKIP_REASON,
    keyword_skip_reason,
    matches_keywords,
    render_entry,
    translated_fields,
)
from app.rss.publisher import PublishDeferred, RssPublisher
from app.rss.service import RssService, translation_policy
from app.rss.translator import AITranslator
from app.storage.models import RssEntry, RssSeenEntry, RssSubscription, utc_now

logger = logging.getLogger(__name__)

# 首次建立基线时被跳过的条目，重新评估关键词时不补发，避免建订阅时的旧文章被灌进频道。
BASELINE_SKIP_REASON = "首次基线未发送"
_ENTRY_BATCH_SIZE = 500


class RssWorker:
    """进程内单实例调度器；响应丢失或 sending 恢复可能重复发送，非 exactly-once。"""

    def __init__(
        self,
        settings: Settings,
        service: RssService,
        publisher=None,
        can_publish: Callable[[], Awaitable[bool]] | None = None,
        translator=None,
    ) -> None:
        self.settings = settings
        self.service = service
        self.publisher = publisher if publisher is not None else RssPublisher(settings)
        self.can_publish = can_publish
        self.translator = translator if translator is not None else AITranslator(settings)
        self._task: asyncio.Task | None = None
        self._jobs: dict[int, asyncio.Task] = {}
        self._job_locks: dict[int, asyncio.Lock] = {}
        self._check_requests: set[int] = set()
        self._wake = asyncio.Event()
        self._lifecycle_lock = asyncio.Lock()
        self._send_lock = asyncio.Lock()
        self._next_send_at = 0.0
        self._last_worker_error: str | None = None

    async def start(self) -> None:
        async with self._lifecycle_lock:
            if self._task is not None and not self._task.done():
                return
            async with self.service.db.session() as session:
                ids = list((await session.execute(select(RssSubscription.id))).scalars())
            for subscription_id in ids:
                async with self._job_lock(subscription_id):
                    await self._recover_sending(subscription_id)
            self._last_worker_error = None
            self._task = asyncio.create_task(self._scheduler(), name="rss-scheduler")
            self._wake.set()

    async def stop(self) -> None:
        async with self._lifecycle_lock:
            tasks = ([self._task] if self._task else []) + list(self._jobs.values())
            for task in tasks:
                task.cancel()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            self._task = None
            self._jobs.clear()
            self._check_requests.clear()
            try:
                await self.publisher.stop()
            except Exception:
                self._last_worker_error = "RSS 发布连接关闭失败"
            close = getattr(self.service.fetcher, "close", None)
            if close is not None:
                try:
                    await close()
                except Exception:
                    self._last_worker_error = "RSS 抓取连接关闭失败"
            # 发布与预览各自持有 translator，逐一关闭；重复关闭是幂等的。
            for translator in (self.translator, getattr(self.service, "translator", None)):
                close = getattr(translator, "close", None)
                if close is None:
                    continue
                try:
                    await close()
                except Exception:
                    self._last_worker_error = "RSS 翻译连接关闭失败"

    def status_snapshot(self) -> dict:
        return {
            "worker_running": self._task is not None and not self._task.done(),
            "last_worker_error": self._last_worker_error,
        }

    async def _require_enabled(self, session, subscription_id: int) -> RssSubscription:
        sub = await self.service._get(session, subscription_id)
        if not sub.enabled or not self.settings.rss_enabled:
            raise RssError("rss_disabled", 409, "RSS 订阅或功能已禁用")
        return sub

    async def trigger_check(self, subscription_id: int) -> dict:
        async with (
            self.service.subscription_lock(subscription_id),
            self.service.db.session() as session,
        ):
            sub = await self._require_enabled(session, subscription_id)
            sub.next_check_at = None
        self._check_requests.add(subscription_id)
        self._schedule(subscription_id)
        return {"scheduled": True, "subscription_id": subscription_id}

    async def retry_failed(self, subscription_id: int) -> dict:
        async with (
            self.service.subscription_lock(subscription_id),
            self.service.db.session() as session,
        ):
            await self._require_enabled(session, subscription_id)
            result = await session.execute(
                update(RssEntry)
                .where(
                    RssEntry.subscription_id == subscription_id,
                    RssEntry.status == "failed",
                )
                .values(status="pending", attempts=0, last_error=None, next_retry_at=None)
            )
            count = result.rowcount
        self._schedule(subscription_id)
        return {"scheduled": True, "subscription_id": subscription_id, "retried_count": count}

    async def reevaluate_keywords(self, subscription_id: int) -> dict:
        """按当前关键词重新评估历史跳过条目，把现在命中的放回发送队列。

        用户显式触发：只补发「因关键词被跳过」的条目，首次基线跳过的历史保持不动，
        避免改一次关键词就把建订阅时的全部旧文章灌进频道。
        """
        async with (
            self.service.subscription_lock(subscription_id),
            self.service.db.session() as session,
        ):
            sub = await self._require_enabled(session, subscription_id)
            entries = (
                (
                    await session.execute(
                        select(RssEntry).where(
                            RssEntry.subscription_id == subscription_id,
                            RssEntry.status == "skipped",
                        )
                    )
                )
                .scalars()
                .all()
            )
            requeued = 0
            kept = 0
            feed_prefix = f"{sub.feed_version}:"
            for entry in entries:
                reason = entry.skip_reason or ""
                if (
                    not entry.entry_key.startswith(feed_prefix)
                    or not (entry.link or "").strip()
                    or (
                        reason != INCLUDE_KEYWORD_SKIP_REASON
                        and not reason.startswith(EXCLUDE_KEYWORD_SKIP_PREFIX)
                    )
                ):
                    kept += 1
                    continue
                reason = keyword_skip_reason(sub, entry)
                if reason is not None:
                    if entry.skip_reason != reason:
                        entry.skip_reason = reason
                    kept += 1
                    continue
                entry.status = "pending"
                entry.skip_reason = None
                entry.attempts = 0
                entry.next_retry_at = None
                requeued += 1
        if requeued:
            self._schedule(subscription_id)
        return {
            "scheduled": bool(requeued),
            "subscription_id": subscription_id,
            "requeued_count": requeued,
            "kept_count": kept,
        }

    async def test_send_latest(self, subscription_id: int) -> dict:
        """手动试发当前源最新一条，用于端到端自检整条链路。

        同步执行：抓取 → 翻译 → 渲染 → 发布到 TG 频道。绕过首次基线与去重，
        关键词未命中时仍强制发送（在 warnings 中提示）；不写条目历史，避免污染
        去重基线。返回结构化结果，发布失败不抛异常，交由调用方展示。
        """
        async with self.service.db.session() as session:
            sub = await session.get(RssSubscription, subscription_id)
        if sub is None:
            raise RssError("rss_not_found", 404, "RSS 订阅不存在")
        if not getattr(self.publisher, "configured", True):
            raise RssError("rss_publisher_missing", 409, "RSS 发布 Bot 尚未配置，无法试发")
        try:
            result = await self.service.fetcher.fetch(sub.feed_url)
        except RssError:
            raise
        except Exception:
            raise RssError("rss_fetch_failed", 502, "订阅抓取失败或超时") from None
        candidates = [entry for entry in result.entries if entry.link]
        if not candidates:
            raise RssError("rss_no_entries", 422, "该订阅源当前没有可试发的条目（缺少有效链接）")
        entry = candidates[-1]
        warnings = list(result.warnings)
        translation: dict[str, str] = {}
        if sub.translate and self.settings.rss_translate_enabled:
            translation = await self._translate_for_test(
                entry, sub.message_template, warnings, detection_mode=sub.translation_detection
            )
        target = RssService._with_translation(entry, translation)
        try:
            text = render_entry(sub, target, result.feed_title)
        except RssError:
            raise
        except ValueError:
            raise RssError(
                "rss_template_invalid", 422, "订阅消息模板无效，无法渲染试发内容"
            ) from None
        matched = matches_keywords(sub, entry)
        if not matched:
            warnings.append("该条目未命中订阅关键词过滤，正式发布会跳过；本次为手动试发，已强制发送。")
        base = {
            "matched": matched,
            "translated": bool(translation),
            "entry": self._entry_summary(entry),
        }
        try:
            published = await self.publisher.send(sub.tg_chat_id, text, entry.link)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            return {
                **base,
                "sent": False,
                "error": self._test_send_error(error),
                "warnings": warnings,
            }
        return {
            **base,
            "sent": True,
            "message_id": published.message_id,
            "chat_id": published.chat_id,
            "rendered_text": text,
            "warnings": warnings,
        }

    async def _translate_for_test(
        self, entry, template: str, warnings: list[str], *, detection_mode: str = "local"
    ) -> dict[str, str]:
        """试发路径的翻译：失败只记 warning 并按原文发送，不阻断试发。"""
        fields = self._translation_fields(entry.title, entry.summary, template)
        if not fields:
            return {}
        try:
            outcomes = await self.translator.translate(
                [text for _, text in fields], target=self.settings.rss_translate_target,
                detection_mode=detection_mode,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            warnings.append("翻译失败，本次试发按原文发送。")
            return {}
        for outcome in outcomes:
            if outcome.warning and outcome.warning not in warnings:
                warnings.append(outcome.warning)
        if len(outcomes) != len(fields) or any(outcome.error for outcome in outcomes):
            warnings.append("翻译失败，本次试发按原文发送。")
            return {}
        values: dict[str, str] = {}
        for (name, _), outcome in zip(fields, outcomes, strict=True):
            if not outcome.skipped and outcome.text:
                values[f"translated_{name}"] = outcome.text
        if not values:
            warnings.append("原文已是目标语言，本次试发未附加译文。")
        return values

    @staticmethod
    def _entry_summary(entry) -> dict:
        return {"title": entry.title, "link": entry.link, "published_at": entry.published_at}

    @staticmethod
    def _test_send_error(error: Exception) -> str:
        if isinstance(error, RssError):
            return error.message
        if isinstance(error, RetryAfter):
            return "TG 发送被限流，请稍后重试。"
        if isinstance(error, Forbidden):
            return "TG 拒绝发送：发布 Bot 需为目标频道管理员并具备发消息权限。"
        if isinstance(error, BadRequest):
            return "TG 拒绝发送：目标频道或消息内容无效。"
        if isinstance(error, NetworkError | TimeoutError | OSError):
            return "TG 发送失败：网络错误或超时。"
        return "TG 发送失败，请检查发布 Bot 配置。"

    def _schedule(self, subscription_id: int) -> None:
        task = self._jobs.get(subscription_id)
        if task is not None and not task.done():
            self._wake.set()
            return
        self._jobs[subscription_id] = asyncio.create_task(
            self._run_job(subscription_id), name=f"rss-subscription-{subscription_id}"
        )

    async def _run_job(self, subscription_id: int) -> None:
        try:
            while True:
                force = subscription_id in self._check_requests
                self._check_requests.discard(subscription_id)
                await self.process_subscription(subscription_id, force=force)
                # 网络期间收到的手动请求不能被旧结果的 next_check_at 覆盖而丢失。
                if subscription_id not in self._check_requests:
                    break
        except RssError as error:
            if error.code != "rss_not_found":
                self._last_worker_error = "RSS 订阅处理失败"
        except Exception:
            self._last_worker_error = "RSS 订阅处理失败"

    async def _scheduler(self) -> None:
        while True:
            try:
                if self.settings.rss_enabled:
                    async with self.service.db.session() as session:
                        now = utc_now()
                        pending_ids = select(RssEntry.subscription_id).where(
                            RssEntry.status.in_(["pending", "sending"]),
                            (RssEntry.next_retry_at.is_(None)) | (RssEntry.next_retry_at <= now),
                        )
                        ids = list(
                            (
                                await session.execute(
                                    select(RssSubscription.id).where(
                                        RssSubscription.enabled.is_(True),
                                        (RssSubscription.next_check_at.is_(None))
                                        | (RssSubscription.next_check_at <= now)
                                        | RssSubscription.id.in_(pending_ids),
                                    )
                                )
                            ).scalars()
                        )
                    for subscription_id in ids:
                        self._schedule(subscription_id)
                # 清理已完成 task 引用，异常已由 _run_job 消费。
                self._jobs = {key: task for key, task in self._jobs.items() if not task.done()}
                self._wake.clear()
                try:
                    await asyncio.wait_for(
                        self._wake.wait(), timeout=self.settings.rss_poll_seconds
                    )
                except TimeoutError:
                    pass
            except asyncio.CancelledError:
                raise
            except Exception:
                self._last_worker_error = "RSS 调度失败"
                try:
                    await asyncio.wait_for(
                        self._wake.wait(), timeout=self.settings.rss_poll_seconds
                    )
                except TimeoutError:
                    pass

    def _job_lock(self, subscription_id: int) -> asyncio.Lock:
        return self._job_locks.setdefault(subscription_id, asyncio.Lock())

    async def _recover_sending(self, subscription_id: int) -> None:
        async with (
            self.service.subscription_lock(subscription_id),
            self.service.db.session() as session,
        ):
            await session.execute(
                update(RssEntry)
                .where(
                    RssEntry.subscription_id == subscription_id,
                    RssEntry.status == "sending",
                )
                .values(
                    status="pending",
                    last_error="上次发送结果未知，恢复后可能重复",
                    next_retry_at=None,
                )
            )

    async def process_subscription(self, subscription_id: int, force: bool = False) -> None:
        async with self._job_lock(subscription_id):
            async with (
                self.service.subscription_lock(subscription_id),
                self.service.db.session() as session,
            ):
                sub = await self.service._get(session, subscription_id)
            if not sub.enabled or not self.settings.rss_enabled:
                return
            await self._recover_sending(subscription_id)
            if force or sub.next_check_at is None or sub.next_check_at <= utc_now():
                await self._check_feed(sub)
            # 抓取失败/304 仍处理已持久化且源中已消失的 pending。
            await self._publish_pending(subscription_id)

    def _same_feed(self, stored: RssSubscription | None, snapshot: RssSubscription) -> bool:
        return bool(
            stored is not None
            and stored.enabled
            and self.settings.rss_enabled
            and stored.feed_url == snapshot.feed_url
            and stored.feed_version == snapshot.feed_version
            and stored.created_at == snapshot.created_at
        )

    async def _check_feed(self, sub: RssSubscription) -> None:
        async with (
            self.service.subscription_lock(sub.id),
            self.service.db.session() as session,
        ):
            stored = await session.get(RssSubscription, sub.id)
            if not self._same_feed(stored, sub):
                return
            stored.last_checked_at = utc_now()
            sub = stored
        # 抓取期间仅持有 worker job 锁，不阻塞列表、停用、更新和删除。
        try:
            result = await self.service.fetcher.fetch(
                sub.feed_url, etag=sub.etag, last_modified=sub.last_modified
            )
        except Exception as error:
            async with (
                self.service.subscription_lock(sub.id),
                self.service.db.session() as session,
            ):
                stored = await session.get(RssSubscription, sub.id)
                if not self._same_feed(stored, sub):
                    return
                stored.failure_count += 1
                stored.last_error = (
                    f"{error.code}: {error.message}"
                    if isinstance(error, RssError)
                    else "RSS 抓取失败"
                )
                delay = min(86400, stored.interval_seconds * 2 ** min(stored.failure_count, 16))
                stored.next_check_at = utc_now() + timedelta(seconds=delay)
            return
        async with (
            self.service.subscription_lock(sub.id),
            self.service.db.session() as session,
        ):
            stored = await session.get(RssSubscription, sub.id)
            if not self._same_feed(stored, sub):
                return
            stored.last_success_at = utc_now()
            stored.last_error = None
            stored.failure_count = 0
            stored.next_check_at = utc_now() + timedelta(seconds=stored.interval_seconds)
            if result.not_modified:
                if result.etag is not None:
                    stored.etag = result.etag
                if result.last_modified is not None:
                    stored.last_modified = result.last_modified
                return
            stored.etag = result.etag
            stored.last_modified = result.last_modified
            stored.feed_title = result.feed_title
            selected = {e.entry_key for e in result.entries[-stored.initial_count :]}
            # feed_version 隔离更换源后的去重空间，旧表历史保留。
            keys = [f"{stored.feed_version}:{entry.entry_key}" for entry in result.entries]
            existing: set[str] = set()
            seen = union_all(
                select(RssEntry.entry_key).where(RssEntry.subscription_id == stored.id),
                select(RssSeenEntry.entry_key).where(RssSeenEntry.subscription_id == stored.id),
            ).subquery()
            for batch in batched(dict.fromkeys(keys), _ENTRY_BATCH_SIZE):
                rows = await session.scalars(
                    select(seen.c.entry_key).where(seen.c.entry_key.in_(batch))
                )
                existing.update(rows)
            new_entries = []
            for entry, entry_key in zip(result.entries, keys, strict=True):
                if entry_key in existing:
                    continue
                existing.add(entry_key)
                # 关键词过滤先算原因，跳过时把原因落库，便于在条目历史里自查。
                reason = keyword_skip_reason(stored, entry)
                if not entry.link:
                    reason = "条目缺少有效原文链接"
                send = reason is None
                if not stored.initialized:
                    send = (
                        send and stored.initial_policy == "latest" and entry.entry_key in selected
                    )
                    if not send:
                        reason = reason or BASELINE_SKIP_REASON
                new_entries.append(
                    {
                        "subscription_id": stored.id,
                        "entry_key": entry_key,
                        "feed_title": result.feed_title,
                        "title": entry.title,
                        "link": entry.link,
                        "summary": entry.summary,
                        "published_at": entry.published_at,
                        "status": "pending" if send else "skipped",
                        "skip_reason": None if send else reason,
                        "created_at": utc_now(),
                    }
                )
            await self._insert_feed_entries(session, new_entries)
            stored.initialized = True

    @staticmethod
    async def _insert_feed_entries(session: AsyncSession, entries: list[dict]) -> None:
        table = RssEntry.__table__
        if session.get_bind().dialect.name == "sqlite":
            statement = sqlite_insert(table).on_conflict_do_nothing(
                index_elements=[table.c.subscription_id, table.c.entry_key]
            )
            for batch in batched(entries, _ENTRY_BATCH_SIZE):
                await session.execute(statement, list(batch))
            return

        statement = insert(table)
        for batch in batched(entries, _ENTRY_BATCH_SIZE):
            try:
                async with session.begin_nested():
                    await session.execute(statement, list(batch))
            except IntegrityError:
                # 其他数据库逐条重试冲突的批次，保留同批中的新条目。
                for entry in batch:
                    try:
                        async with session.begin_nested():
                            await session.execute(statement, entry)
                    except IntegrityError:
                        pass

    async def _publish_pending(self, subscription_id: int) -> None:
        if not getattr(self.publisher, "configured", True):
            return
        async with (
            self.service.subscription_lock(subscription_id),
            self.service.db.session() as session,
        ):
            ids = list(
                (
                    await session.execute(
                        select(RssEntry.id)
                        .where(
                            RssEntry.subscription_id == subscription_id,
                            RssEntry.status == "pending",
                            (RssEntry.next_retry_at.is_(None))
                            | (RssEntry.next_retry_at <= utc_now()),
                        )
                        .order_by(RssEntry.id)
                    )
                ).scalars()
            )
        for entry_id in ids:
            # 外层就绪回调可能等待网络，不持有 CRUD 锁或 bot 全局发送锁。
            if self.can_publish is not None and not await self.can_publish():
                return
            await self._send_one(subscription_id, entry_id)

    async def _send_one(self, subscription_id: int, entry_id: int) -> None:
        if not self.settings.rss_enabled:
            return
        # 翻译与不同订阅的发布并行，发送锁只覆盖限流与投递。
        prepared = await self._translate_pending(subscription_id, entry_id)
        async with self._send_lock:
            delay = self._next_send_at - asyncio.get_running_loop().time()
            if delay > 0:
                await asyncio.sleep(delay)
            if not self.settings.rss_enabled:
                return
            # 短锁读条目并原子占用：订阅被删/禁用、entry 被删或不再 pending 时跳过，
            # 不发送、不报错、不复活旧状态。
            async with (
                self.service.subscription_lock(subscription_id),
                self.service.db.session() as session,
            ):
                sub = await session.get(RssSubscription, subscription_id)
                entry = await session.get(RssEntry, entry_id)
                if sub is None or not sub.enabled or not self.settings.rss_enabled:
                    return
                if (
                    entry is None
                    or entry.subscription_id != subscription_id
                    or entry.status != "pending"
                ):
                    return
                if entry.next_retry_at is not None and entry.next_retry_at > utc_now():
                    return
                if self.settings.rss_translate_enabled and (
                    prepared is None
                    or not self._same_feed(sub, prepared)
                    or translation_policy(sub) != translation_policy(prepared)
                ):
                    # 等待发送期间改了翻译配置，下一轮按新配置准备。
                    return
                # 发送前复查当前关键词：pending 可能来自旧关键词队列或「重试失败」，
                # 关键词改过之后不能把不再命中的条目发出去。
                reason = keyword_skip_reason(sub, entry)
                if reason is not None:
                    entry.status = "skipped"
                    entry.skip_reason = reason
                    entry.next_retry_at = None
                    return
                if entry.attempts >= self.settings.rss_max_send_attempts:
                    entry.status = "failed"
                    entry.last_error = "RSS 发送已达到重试上限"
                    entry.next_retry_at = None
                    return
                retry_at = entry.next_retry_at
                entry.status = "sending"
                entry.attempts += 1
                entry.next_retry_at = None
            # 渲染在锁外进行，耗时计算不阻塞列表、停用、更新和删除。
            try:
                text = render_entry(sub, entry)
            except (RssError, ValueError):
                async with (
                    self.service.subscription_lock(subscription_id),
                    self.service.db.session() as session,
                ):
                    stored = await session.get(RssEntry, entry_id)
                    if not self._same_sending(stored, entry):
                        return
                    stored.status = "failed"
                    stored.last_error = "RSS 消息模板或长度无效"
                    stored.next_retry_at = None
                return
            # 已在途发送无法撤回；网络期间不持有 CRUD 锁或 DB transaction，
            # 取消保留 sending。
            try:
                result = await self._publish_entry(sub, entry, text)
            except PublishDeferred as error:
                async with (
                    self.service.subscription_lock(subscription_id),
                    self.service.db.session() as session,
                ):
                    stored = await session.get(RssEntry, entry_id)
                    if self._same_sending(stored, entry):
                        current = await session.get(RssSubscription, subscription_id)
                        if (
                            current is not None
                            and translation_policy(current) != translation_policy(sub)
                        ):
                            stored.detected_language = None
                            stored.translated_title = None
                            stored.translated_summary = None
                        stored.status = "pending"
                        stored.attempts -= 1
                        stored.next_retry_at = retry_at
                if error.__cause__ is not None:
                    raise
            except Exception as error:
                await self._record_failure(entry, error)
            else:
                async with (
                    self.service.subscription_lock(subscription_id),
                    self.service.db.session() as session,
                ):
                    stored = await session.get(RssEntry, entry_id)
                    if not self._same_sending(stored, entry):
                        return
                    stored.status = "sent"
                    stored.sent_at = utc_now()
                    stored.tg_message_id = result.message_id
                    stored.tg_chat_id = result.chat_id
                    stored.last_error = None
                    stored.next_retry_at = None

    async def _publish_entry(self, sub: RssSubscription, entry: RssEntry, text: str):
        async def before_send() -> bool:
            try:
                async with self.service.subscription_lock(sub.id):
                    async with self.service.db.session() as session:
                        result = await session.execute(
                            select(RssSubscription, RssEntry)
                            .join(RssEntry, RssEntry.subscription_id == RssSubscription.id)
                            .where(RssSubscription.id == sub.id, RssEntry.id == entry.id)
                        )
                        live = result.one_or_none()
                    if live is None:
                        return False
                    current, queued = live
                    if (
                        not self._same_feed(current, sub)
                        or current.updated_at != sub.updated_at
                        or current.tg_chat_id != sub.tg_chat_id
                        or not self._same_sending(queued, entry)
                    ):
                        return False
                    if self.can_publish is not None and not await self.can_publish():
                        return False
            except Exception as error:
                raise PublishDeferred from error
            self._next_send_at = (
                asyncio.get_running_loop().time() + self.settings.rss_send_interval_seconds
            )
            return True

        # 正式发布在 Bot 自身的限流等待结束后再检查。直接注入的发送器在调用前检查。
        send_if_ready = getattr(self.publisher, "send_if_ready", None)
        if send_if_ready is not None:
            return await send_if_ready(sub.tg_chat_id, text, entry.link, before_send)
        if not await before_send():
            raise PublishDeferred
        return await self.publisher.send(sub.tg_chat_id, text, entry.link)

    async def _translate_pending(
        self, subscription_id: int, entry_id: int
    ) -> RssSubscription | None:
        """翻译后短事务写回，返回准备阶段的订阅配置供投递前复查。"""
        if not self.settings.rss_translate_enabled:
            return None
        async with (
            self.service.subscription_lock(subscription_id),
            self.service.db.session() as session,
        ):
            sub = await session.get(RssSubscription, subscription_id)
            entry = await session.get(RssEntry, entry_id)
            if sub is None or not sub.enabled:
                return None
            if (
                entry is None or entry.subscription_id != subscription_id
                or entry.status != "pending"
            ):
                return None
            if entry.next_retry_at is not None and entry.next_retry_at > utc_now():
                return None
            # 已缓存译文（含「已是中文」的检测结果）不重复请求。
            if (
                not sub.translate
                or entry.detected_language
                or entry.translated_title
                or entry.translated_summary
            ):
                return sub
            fields = self._translation_fields(entry.title, entry.summary, sub.message_template)
            policy = translation_policy(sub)
        if not fields:
            return sub
        result = await self._translate_fields(fields, detection_mode=sub.translation_detection)
        if result is None:
            return sub
        detected, values = result
        async with (
            self.service.subscription_lock(subscription_id),
            self.service.db.session() as session,
        ):
            stored = await session.get(RssEntry, entry_id)
            current = await session.get(RssSubscription, subscription_id)
            if not self._same_feed(current, sub) or policy != translation_policy(current):
                return sub
            if (
                stored is None
                or stored.status != "pending"
                or stored.subscription_id != subscription_id
                or stored.entry_key != entry.entry_key
                or stored.created_at != entry.created_at
            ):
                return sub
            if stored.detected_language or stored.translated_title or stored.translated_summary:
                return sub
            stored.detected_language = detected
            stored.translated_title = values.get("title")
            stored.translated_summary = values.get("summary")
        return sub

    @staticmethod
    def _translation_fields(
        title: str | None, summary: str | None, template: str
    ) -> list[tuple[str, str]]:
        """只取模板真正引用的字段：模板没写 `{title}` 就不翻译标题。"""
        values = {"title": title, "summary": summary}
        fields: list[tuple[str, str]] = []
        for name in translated_fields(template):
            value = values[name]
            if isinstance(value, str) and value.strip():
                fields.append((name, value))
        return fields

    async def _translate_fields(
        self, fields: list[tuple[str, str]], *, detection_mode: str = "local"
    ) -> tuple[str | None, dict[str, str]] | None:
        """一次批量调用翻译 title/summary；失败返回 None，由调用方按原文发布。"""
        try:
            outcomes = await self.translator.translate(
                [text for _, text in fields], target=self.settings.rss_translate_target,
                detection_mode=detection_mode,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("RSS 翻译失败，按原文发布")
            return None
        if len(outcomes) != len(fields) or any(outcome.error for outcome in outcomes):
            logger.warning("RSS 翻译失败，按原文发布")
            return None
        detected = next((outcome.language for outcome in outcomes if outcome.language), None)
        values: dict[str, str] = {}
        for (name, _), outcome in zip(fields, outcomes, strict=True):
            if not outcome.skipped and outcome.text:
                values[name] = outcome.text
        return detected, values

    @staticmethod
    def _same_sending(stored: RssEntry | None, snapshot: RssEntry) -> bool:
        return bool(
            stored is not None
            and stored.status == "sending"
            and stored.subscription_id == snapshot.subscription_id
            and stored.entry_key == snapshot.entry_key
            and stored.created_at == snapshot.created_at
            and stored.attempts == snapshot.attempts
        )

    async def _record_failure(self, snapshot: RssEntry, error: Exception) -> None:
        permanent = isinstance(error, BadRequest | Forbidden | RssError)
        retry_after = isinstance(error, RetryAfter)
        transient = isinstance(error, NetworkError | TimeoutError | OSError) or retry_after
        delay = 0.0
        if retry_after:
            raw = error.retry_after
            delay = raw.total_seconds() if isinstance(raw, timedelta) else float(raw)
            if not math.isfinite(delay):
                delay = 60.0
            delay = max(0.0, delay)
            self._next_send_at = max(self._next_send_at, asyncio.get_running_loop().time() + delay)
            defer = getattr(self.publisher, "defer", None)
            if defer is not None:
                defer(delay)
        async with (
            self.service.subscription_lock(snapshot.subscription_id),
            self.service.db.session() as session,
        ):
            entry = await session.get(RssEntry, snapshot.id)
            if not self._same_sending(entry, snapshot):
                return
            exhausted = entry.attempts >= self.settings.rss_max_send_attempts
            # 未知异常也终止，防止程序错误/未知永久失败形成无限发送循环。
            if permanent or not transient or exhausted:
                entry.status = "failed"
                entry.next_retry_at = None
            else:
                entry.status = "pending"
                if not retry_after:
                    delay = min(3600, 5 * 2 ** min(entry.attempts - 1, 10))
                entry.next_retry_at = utc_now() + timedelta(seconds=delay)
            if retry_after:
                entry.last_error = "TG 发送限流，等待重试"
            elif permanent or isinstance(error, TelegramError) and not transient:
                entry.last_error = "TG 永久拒绝发送"
            else:
                entry.last_error = "TG 发送失败或响应未知，重试可能重复"
