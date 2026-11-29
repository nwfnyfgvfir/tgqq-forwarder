from __future__ import annotations

import asyncio
import logging
from collections import Counter
from datetime import datetime
from types import SimpleNamespace

from sqlalchemy import delete, func, insert, select, update

from app.config import Settings
from app.rss.errors import RssError
from app.rss.fetcher import RssFetcher
from app.rss.formatting import (
    keyword_skip_reason,
    matches_keywords,
    render_entry,
    translated_fields,
)
from app.rss.schemas import SubscriptionInput
from app.rss.translator import AITranslator
from app.storage.db import Database
from app.storage.models import RssEntry, RssSeenEntry, RssSubscription, utc_now

logger = logging.getLogger(__name__)
FEED_CHANGED_REASON = "订阅源已更换"


def translation_policy(sub: RssSubscription | SubscriptionInput) -> tuple[bool, str, str]:
    return sub.translate, sub.translation_detection, sub.message_template


class RssService:
    """CRUD 与 worker 共用订阅锁；仅支持一个进程内的单实例 worker。"""

    def __init__(self, db: Database, settings: Settings, fetcher=None, translator=None) -> None:
        self.db = db
        self.settings = settings
        self.fetcher = fetcher if fetcher is not None else RssFetcher(settings)
        self.translator = translator if translator is not None else AITranslator(settings)
        self._locks: dict[int, asyncio.Lock] = {}

    def subscription_lock(self, subscription_id: int) -> asyncio.Lock:
        # 删除后不移除锁，避免持有旧锁的排队任务与新锁发生竞争。
        return self._locks.setdefault(subscription_id, asyncio.Lock())

    @staticmethod
    async def _get(session, subscription_id: int) -> RssSubscription:
        sub = await session.get(RssSubscription, subscription_id)
        if sub is None:
            raise RssError("rss_not_found", 404, "RSS 订阅不存在")
        return sub

    @staticmethod
    def _serialize(sub: RssSubscription, *, sent: int, pending: int, failed: int) -> dict:
        return {
            **sub.model_dump(),
            "sent_count": sent,
            "pending_count": pending,
            "failed_count": failed,
        }

    @staticmethod
    def _counts_query():
        return select(
            func.count().filter(RssEntry.status == "sent").label("sent"),
            func.count().filter(RssEntry.status.in_(["pending", "sending"])).label("pending"),
            func.count().filter(RssEntry.status == "failed").label("failed"),
        )

    async def _serialize_one(self, session, sub: RssSubscription) -> dict:
        counts = (
            await session.execute(
                self._counts_query().where(RssEntry.subscription_id == sub.id)
            )
        ).one()
        return self._serialize(sub, sent=counts.sent, pending=counts.pending, failed=counts.failed)

    async def list_subscriptions(self) -> list[dict]:
        counts = (
            self._counts_query()
            .add_columns(RssEntry.subscription_id)
            .group_by(RssEntry.subscription_id)
            .subquery()
        )
        async with self.db.session() as session:
            rows = (
                await session.execute(
                    select(RssSubscription, counts.c.sent, counts.c.pending, counts.c.failed)
                    .outerjoin(counts, counts.c.subscription_id == RssSubscription.id)
                    .order_by(RssSubscription.id)
                )
            ).all()
        return [
            self._serialize(sub, sent=sent or 0, pending=pending or 0, failed=failed or 0)
            for sub, sent, pending, failed in rows
        ]

    async def create_subscription(self, payload: SubscriptionInput) -> dict:
        sub = RssSubscription(**payload.model_dump())
        async with self.db.session() as session:
            session.add(sub)
            await session.flush()
            result = await self._serialize_one(session, sub)
        return result

    async def get_subscription(self, subscription_id: int) -> dict:
        async with self.subscription_lock(subscription_id), self.db.session() as session:
            return await self._serialize_one(session, await self._get(session, subscription_id))

    async def update_subscription(self, subscription_id: int, payload: SubscriptionInput) -> dict:
        async with self.subscription_lock(subscription_id), self.db.session() as session:
            sub = await self._get(session, subscription_id)
            keywords_changed = (sub.include_keywords, sub.exclude_keywords) != (
                payload.include_keywords,
                payload.exclude_keywords,
            )
            translation_changed = translation_policy(sub) != translation_policy(payload)
            if sub.feed_url != payload.feed_url:
                # 保留历史 sent 与去重记录；旧源未完成条目终止，不会错发到新源。
                await session.execute(
                    update(RssEntry)
                    .where(
                        RssEntry.subscription_id == subscription_id,
                        RssEntry.status.in_(["pending", "sending", "failed"]),
                    )
                    .values(
                        status="skipped",
                        next_retry_at=None,
                        last_error=FEED_CHANGED_REASON,
                        skip_reason=FEED_CHANGED_REASON,
                    )
                )
                sub.feed_version += 1
                sub.initialized = False
                sub.etag = None
                sub.last_modified = None
                sub.feed_title = ""
                sub.last_checked_at = None
                sub.last_success_at = None
                sub.last_error = None
                sub.failure_count = 0
            # 目标修改影响之后的 pending；已在途发送不能撤回，sent 不重发。
            for key, value in payload.model_dump().items():
                setattr(sub, key, value)
            sub.updated_at = utc_now()
            sub.next_check_at = None
            if translation_changed:
                await session.execute(
                    update(RssEntry)
                    .where(
                        RssEntry.subscription_id == subscription_id,
                        RssEntry.status.in_(["pending", "failed"]),
                    )
                    .values(
                        detected_language=None, translated_title=None, translated_summary=None
                    )
                )
            if keywords_changed:
                # 只收紧不放宽：改关键词后把排队中不再命中的条目撤下来，
                # 但不把历史 skipped 补发出去（补发由用户显式触发）。
                await self._tighten_pending(session, sub)
            await session.flush()
            return await self._serialize_one(session, sub)

    @staticmethod
    async def _tighten_pending(session, sub: RssSubscription) -> int:
        """关键词变更后，把已排队但不再命中的 pending 条目改成 skipped。"""
        entries = (
            (
                await session.execute(
                    select(RssEntry).where(
                        RssEntry.subscription_id == sub.id,
                        RssEntry.status == "pending",
                    )
                )
            )
            .scalars()
            .all()
        )
        changed = 0
        for entry in entries:
            reason = keyword_skip_reason(sub, entry)
            if reason is None:
                continue
            entry.status = "skipped"
            entry.skip_reason = reason
            entry.next_retry_at = None
            changed += 1
        if changed:
            logger.info("订阅 %s 改关键词后撤回 %s 条排队条目", sub.id, changed)
        return changed

    async def set_enabled(self, subscription_id: int, enabled: bool) -> dict:
        async with self.subscription_lock(subscription_id), self.db.session() as session:
            sub = await self._get(session, subscription_id)
            sub.enabled = enabled
            sub.updated_at = utc_now()
            if enabled:
                sub.next_check_at = None
            await session.flush()
            return await self._serialize_one(session, sub)

    async def delete_subscription(self, subscription_id: int) -> bool:
        async with self.subscription_lock(subscription_id), self.db.session() as session:
            await self._get(session, subscription_id)
            await session.execute(
                delete(RssEntry).where(RssEntry.subscription_id == subscription_id)
            )
            await session.execute(
                delete(RssSeenEntry).where(RssSeenEntry.subscription_id == subscription_id)
            )
            await session.execute(
                delete(RssSubscription).where(RssSubscription.id == subscription_id)
            )
        return True

    async def archive_history(self, cutoff: datetime, *, batch_size: int = 500) -> int:
        expired = (
            RssEntry.status.in_(["sent", "skipped"]),
            func.coalesce(RssEntry.sent_at, RssEntry.created_at) < cutoff,
        )
        async with self.db.session() as session:
            rows = await session.scalars(
                select(RssEntry.subscription_id).where(*expired).distinct()
            )
            subscriptions = list(rows)

        archived = 0
        key_exists = select(RssSeenEntry.entry_key).where(
            RssSeenEntry.subscription_id == RssEntry.subscription_id,
            RssSeenEntry.entry_key == RssEntry.entry_key,
        ).exists()
        for subscription_id in subscriptions:
            while True:
                async with self.subscription_lock(subscription_id), self.db.session() as session:
                    rows = await session.scalars(
                        select(RssEntry.id)
                        .where(RssEntry.subscription_id == subscription_id, *expired)
                        .order_by(RssEntry.id)
                        .limit(batch_size)
                    )
                    ids = list(rows)
                    if not ids:
                        break
                    selected = RssEntry.id.in_(ids)
                    await session.execute(
                        insert(RssSeenEntry).from_select(
                            ["subscription_id", "entry_key"],
                            select(RssEntry.subscription_id, RssEntry.entry_key)
                            .where(selected, ~key_exists),
                        )
                    )
                    await session.execute(delete(RssEntry).where(selected))
                archived += len(ids)
                if len(ids) < batch_size:
                    break
        return archived

    async def list_entries(self, subscription_id: int, limit: int = 50) -> list[dict]:
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 500:
            raise RssError("rss_invalid_limit", 422, "条目数量必须在 1 到 500 之间")
        async with self.subscription_lock(subscription_id), self.db.session() as session:
            await self._get(session, subscription_id)
            entries = (
                (
                    await session.execute(
                        select(RssEntry)
                        .where(RssEntry.subscription_id == subscription_id)
                        .order_by(RssEntry.id.desc())
                        .limit(limit)
                    )
                )
                .scalars()
                .all()
            )
            return [entry.model_dump() for entry in entries]

    async def preview(self, payload: SubscriptionInput) -> dict:
        try:
            result = await self.fetcher.fetch(payload.feed_url)
        except RssError:
            raise
        except Exception:
            raise RssError("rss_fetch_failed", 502, "订阅预览抓取失败") from None
        warnings = list(result.warnings)
        if len(result.entries) > 10:
            warnings.append("预览仅展示最近 10 条，已截断其余条目")
        selected = result.entries[-10:]
        translations: dict[int, dict] = {}
        if payload.translate and self.settings.rss_translate_enabled and selected:
            translations = await self._translate_preview(
                selected, payload.message_template, warnings,
                detection_mode=payload.translation_detection,
            )
        entries = []
        for index, entry in enumerate(selected):
            translation = translations.get(index, {})
            target = self._with_translation(entry, translation)
            try:
                rendered = render_entry(payload, target, result.feed_title)
            except RssError:
                rendered = ""
                warnings.append("部分原文链接超过消息长度限制，将跳过发布")
            entries.append(
                {
                    "title": entry.title,
                    "link": entry.link,
                    "summary": entry.summary,
                    "published_at": entry.published_at,
                    "translated_title": translation.get("translated_title"),
                    "translated_summary": translation.get("translated_summary"),
                    "detected_language": translation.get("detected_language"),
                    "translation_decisions": translation.get("translation_decisions", []),
                    "rendered_text": rendered,
                    "matches": matches_keywords(payload, entry),
                }
            )
        return {
            "feed_title": result.feed_title,
            "entries": entries,
            "warnings": list(dict.fromkeys(warnings)),
        }

    @staticmethod
    def _with_translation(entry, translation: dict):
        # FeedEntry 是 slots dataclass，用 SimpleNamespace 包装以承载译文字段。
        return SimpleNamespace(
            title=entry.title,
            summary=entry.summary,
            link=entry.link,
            published_at=entry.published_at,
            feed_title=getattr(entry, "feed_title", ""),
            translated_title=translation.get("translated_title"),
            translated_summary=translation.get("translated_summary"),
            detected_language=translation.get("detected_language"),
        )

    async def _translate_preview(
        self, entries: list, template: str, warnings: list[str], *, detection_mode: str = "local"
    ) -> dict[int, dict]:
        """批量翻译预览条目（最多 10 条）；失败时提示按原文展示，不写库。"""
        wanted = translated_fields(template)
        texts: list[str] = []
        index: list[tuple[int, str]] = []
        for position, entry in enumerate(entries):
            for name, value in (("title", entry.title), ("summary", entry.summary)):
                if name in wanted and value.strip():
                    texts.append(value)
                    index.append((position, name))
        if not texts:
            return {}
        try:
            outcomes = await self.translator.translate(
                texts, target=self.settings.rss_translate_target, detection_mode=detection_mode
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            warnings.append("部分条目翻译失败，预览按原文展示")
            return {}
        for outcome in outcomes:
            if outcome.warning and outcome.warning not in warnings:
                warnings.append(outcome.warning)
        if len(outcomes) != len(texts) or any(outcome.error for outcome in outcomes):
            warnings.append("部分条目翻译失败，预览按原文展示")
            return {}
        result: dict[int, dict] = {}
        for (position, field), outcome in zip(index, outcomes, strict=True):
            bucket = result.setdefault(
                position,
                {"detected_language": None, "translated_title": None, "translated_summary": None},
            )
            if outcome.language and bucket["detected_language"] is None:
                bucket["detected_language"] = outcome.language
            if outcome.decision:
                bucket.setdefault("translation_decisions", []).append(
                    {"field": field, **outcome.decision.serialize()}
                )
            if not outcome.skipped and outcome.text:
                bucket[f"translated_{field}"] = outcome.text
        return result

    async def status(self) -> dict:
        async with self.db.session() as session:
            total, enabled = (
                await session.execute(
                    select(
                        func.count(RssSubscription.id),
                        func.count(RssSubscription.id).filter(RssSubscription.enabled.is_(True)),
                    )
                )
            ).one()
            rows = (
                await session.execute(
                    select(RssEntry.status, func.count()).group_by(RssEntry.status)
                )
            ).all()
            counts = Counter(dict(rows))
        return {
            "enabled": self.settings.rss_enabled,
            "publisher_configured": bool(
                self.settings.rss_bot_token or self.settings.tg_admin_bot_token
            ),
            "total_subscriptions": total,
            "enabled_subscriptions": enabled,
            "pending_count": counts["pending"] + counts["sending"],
            "failed_count": counts["failed"],
            "sent_count": counts["sent"],
        }
