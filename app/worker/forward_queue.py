from __future__ import annotations

import asyncio
import logging
import time
from collections import OrderedDict, deque
from dataclasses import dataclass

from app.channels.router import DeliveryError, DeliveryPending, DeliveryRouter
from app.config import Settings
from app.platforms import Platform
from app.qq_official.sender import QQOfficialSender
from app.rules.models import TelegramForwardMessage, id_key
from app.rules.service import ForwardRuleService
from app.storage.models import ForwardLog, ForwardRule, ForwardStatus, ForwardTarget, QQTargetType
from app.telegram_outbound.delivery import SAVED_MESSAGE_ALIASES
from app.weixin.models import WeixinPendingHooks
from app.weixin.service import WeixinService

logger = logging.getLogger(__name__)

type _TargetKey = tuple[str, str, str]


@dataclass(slots=True)
class _MessageBatch:
    message: TelegramForwardMessage
    remaining: int
    failed: bool = False


@dataclass(slots=True)
class _Delivery:
    batch: _MessageBatch
    rule: ForwardRule
    text: str
    target: ForwardTarget


class ForwardQueue:
    def __init__(
        self,
        settings: Settings,
        service: ForwardRuleService,
        qq_sender: QQOfficialSender,
        weixin_service: WeixinService | None = None,
        *,
        router: DeliveryRouter | None = None,
    ) -> None:
        self.settings = settings
        self.service = service
        self.qq_sender = qq_sender
        self.weixin_service = weixin_service
        self.router = router or DeliveryRouter(settings, qq_sender, weixin_service)
        self.queue: asyncio.Queue[TelegramForwardMessage] = asyncio.Queue(
            maxsize=settings.forward_queue_size
        )
        self._task: asyncio.Task | None = None
        self._workers: list[asyncio.Task] = []
        self._ready_targets: asyncio.Queue[_TargetKey] = asyncio.Queue()
        self._target_queues: dict[_TargetKey, deque[_Delivery]] = {}
        self._accepting = True
        self._outstanding = 0
        self._stopping = asyncio.Event()
        self._recent_message_rules: OrderedDict[tuple[str, str], tuple[float, set[int]]] = (
            OrderedDict()
        )
        self._dedupe_ttl_seconds = 300.0
        self._dropped_total = 0
        self._processed_total = 0
        self._error_total = 0
        self._restart_total = 0
        self._last_error: str | None = None
        self._high_water_warned = False

    @property
    def size(self) -> int:
        return self._outstanding

    @property
    def alive(self) -> bool:
        return self._task is not None and not self._task.done()

    @property
    def dropped_total(self) -> int:
        return self._dropped_total

    @property
    def restart_total(self) -> int:
        return self._restart_total

    def status_snapshot(self) -> dict[str, object]:
        return {
            "queue_size": self.size,
            "queue_max_size": self.settings.forward_queue_size,
            "queue_dropped_total": self._dropped_total,
            "forward_consumer_alive": self.alive,
            "forward_consumer_restarts": self._restart_total,
            "forward_processed_total": self._processed_total,
            "forward_error_total": self._error_total,
            "forward_last_error": self._last_error,
        }

    async def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._accepting = True
        self._stopping.clear()
        self._workers = [
            asyncio.create_task(self._run_deliveries(), name=f"forward-delivery-{number}")
            for number in range(self.settings.forward_concurrency)
        ]
        self._task = asyncio.create_task(self._run_supervisor(), name="forward-queue")
        logger.info("Forward queue started")

    async def stop(self, *, deadline: float | None = None) -> None:
        self._accepting = False
        task = self._task
        if task is None:
            return
        try:
            if self.size:
                timeout = self.settings.forward_drain_timeout_seconds
                if deadline is not None:
                    timeout = max(0.0, deadline - asyncio.get_running_loop().time())
                await asyncio.wait_for(self.queue.join(), timeout=timeout)
        except TimeoutError:
            logger.warning("Forward queue shutdown deadline reached")
        finally:
            self._stopping.set()
            tasks = [task, *self._workers]
            for worker in tasks:
                worker.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if self.size:
                logger.warning("Discarding %s unfinished messages at shutdown", self.size)
                self._dropped_total += self.size
                while not self.queue.empty():
                    self.queue.get_nowait()
                while self._outstanding:
                    self._finish_message(processed=False)
            self._target_queues.clear()
            self._ready_targets = asyncio.Queue()
            self._workers.clear()
            self._task = None
            self._high_water_warned = False
        logger.info("Forward queue stopped")

    async def enqueue(self, message: TelegramForwardMessage) -> None:
        if not self._accepting:
            return
        max_size = self.queue.maxsize
        if max_size > 0 and self.size >= max_size:
            self._dropped_total += 1
            logger.error(
                "Forward queue is full; dropping %s message "
                "account=%s message=%s chat=%s "
                "queue_size=%s max=%s dropped_total=%s consumer_alive=%s",
                message.source_platform,
                message.account_id,
                message.message_id,
                message.chat_id,
                self.size,
                max_size,
                self._dropped_total,
                self.alive,
            )
            return

        self.queue.put_nowait(message)
        self._outstanding += 1
        if max_size <= 0:
            return
        current = self.size
        high_water = max(1, int(max_size * 0.8))
        if current >= high_water and not self._high_water_warned:
            self._high_water_warned = True
            logger.warning(
                "Forward queue high water queue_size=%s max=%s consumer_alive=%s",
                current,
                max_size,
                self.alive,
            )

    async def _run_supervisor(self) -> None:
        while not self._stopping.is_set():
            try:
                await self._run()
                if self._stopping.is_set():
                    return
                logger.error("Forward queue consumer loop exited unexpectedly; restarting")
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Forward queue consumer crashed; restarting")
            self._restart_total += 1
            try:
                await asyncio.sleep(1.0)
            except asyncio.CancelledError:
                raise

    async def _run(self) -> None:
        while not self._stopping.is_set():
            message = await self.queue.get()
            try:
                if not await self._process_message(message, queued=True):
                    self._finish_message(processed=True)
            except Exception as exc:
                self._record_error(message, exc)
                self._finish_message(processed=False)

    async def _run_deliveries(self) -> None:
        while True:
            key = await self._ready_targets.get()
            pending = self._target_queues[key]
            delivery = pending.popleft()
            batch = delivery.batch
            try:
                await self._deliver_one(
                    delivery.rule, batch.message, delivery.text, delivery.target
                )
            except Exception as exc:
                batch.failed = True
                self._record_error(batch.message, exc)
            batch.remaining -= 1
            if batch.remaining == 0:
                self._finish_message(processed=not batch.failed)
            if pending:
                self._ready_targets.put_nowait(key)
            else:
                del self._target_queues[key]
            self._ready_targets.task_done()

    def _finish_message(self, *, processed: bool) -> None:
        self._outstanding -= 1
        if processed:
            self._processed_total += 1
        if self.size <= self.queue.maxsize // 2:
            self._high_water_warned = False
        self.queue.task_done()

    def _record_error(self, message: TelegramForwardMessage, exc: Exception) -> None:
        self._error_total += 1
        self._last_error = f"{type(exc).__name__}: {exc}"
        logger.exception(
            "Unhandled error processing %s message account=%s message=%s chat=%s",
            message.source_platform,
            message.account_id,
            message.message_id,
            message.chat_id,
        )

    def _recent_rules_for(self, message: TelegramForwardMessage) -> set[int] | None:
        if (
            not self.settings.telegram_dedupe_cross_account
            or message.source_platform != Platform.TELEGRAM.value
        ):
            return None
        chat_id, message_id = id_key(message.chat_id), id_key(message.message_id)
        if chat_id is None or message_id is None:
            return None
        now = time.monotonic()
        while self._recent_message_rules:
            seen_at, _ = next(iter(self._recent_message_rules.values()))
            if now - seen_at <= self._dedupe_ttl_seconds:
                break
            self._recent_message_rules.popitem(last=False)
        _, rules = self._recent_message_rules.setdefault((chat_id, message_id), (now, set()))
        return rules

    async def _safe_add_forward_log(
        self,
        *,
        rule: ForwardRule | None,
        message: TelegramForwardMessage,
        status: ForwardStatus,
        forwarded_text: str | None = None,
        error_message: str | None = None,
        target: ForwardTarget | None = None,
    ) -> ForwardLog | None:
        try:
            return await self.service.add_forward_log(
                rule=rule,
                message=message,
                status=status,
                forwarded_text=forwarded_text,
                error_message=error_message,
                target=target,
            )
        except Exception:
            logger.exception(
                "Failed to write forward log rule=%s account=%s message=%s status=%s",
                getattr(rule, "id", None),
                message.account_id,
                message.message_id,
                status.value,
            )
            return None

    async def _process_message(
        self, message: TelegramForwardMessage, *, queued: bool = False
    ) -> bool:
        """Match in arrival order and report whether a queued batch is outstanding."""
        if await self.service.is_paused():
            logger.info(
                "Forwarding is paused; skip Telegram message account=%s message=%s",
                message.account_id,
                message.message_id,
            )
            return False

        rules = await self.service.matching_rules(message)
        if not rules:
            logger.debug(
                "No rule matched account=%s chat=%s message=%s sender=%s",
                message.account_id,
                message.chat_id,
                message.message_id,
                message.sender_id,
            )
            return False

        recent_rules = self._recent_rules_for(message)
        if recent_rules is not None:
            rules = [rule for rule in rules if rule.id not in recent_rules]
            if not rules:
                return False
        targets_by_rule = await self.service.targets_by_rule(rules)
        deliveries = []
        for rule in rules:
            targets = [target for target in targets_by_rule[rule.id] if target.enabled]
            if not targets:
                logger.info("Rule %s has no enabled target; skip", rule.id)
                continue
            forwarded_text = self.service.formatter.format(rule, message)
            deliveries.extend((rule, forwarded_text, target) for target in targets)
        if not deliveries:
            return False
        if recent_rules is not None:
            recent_rules.update(int(rule.id) for rule, _, _ in deliveries)
        if not queued:
            for rule, text, target in deliveries:
                await self._deliver_one(rule, message, text, target)
            return False

        batch = _MessageBatch(message, remaining=len(deliveries))
        keys = [self._target_key(target) for _, _, target in deliveries]
        for key, (rule, text, target) in zip(keys, deliveries, strict=True):
            if key not in self._target_queues:
                self._target_queues[key] = deque()
                self._ready_targets.put_nowait(key)
            self._target_queues[key].append(_Delivery(batch, rule, text, target))
        return True

    @staticmethod
    def _target_key(target: ForwardTarget) -> _TargetKey:
        platform = (target.platform or Platform.QQ.value).strip()
        target_id = (getattr(target, "channel_id", None) or target.target_id).strip()
        if platform == Platform.TELEGRAM.value:
            ref = target_id.casefold()
            if ref in SAVED_MESSAGE_ALIASES:
                return platform, "chat", "me"
            if ref.removeprefix("-").isdecimal():
                ref = str(int(ref))
            return platform, "chat", ref.removeprefix("@")
        if platform == Platform.QQ.value and target.target_type == QQTargetType.DMS:
            target_id = target.guild_id or target_id
        return platform, target.target_type, target_id

    def _weixin_pending_hooks(
        self,
        rule: ForwardRule,
        message: TelegramForwardMessage,
        forwarded_text: str,
        target: ForwardTarget,
    ) -> WeixinPendingHooks:
        pending_log: ForwardLog | None = None

        async def skip_reason() -> str | None:
            return await self.service.delivery_skip_reason(rule)

        async def report_status(status: ForwardStatus, reason: str | None) -> None:
            nonlocal pending_log
            if pending_log is not None:
                try:
                    await self.service.finish_pending_forward_log(pending_log, status, reason)
                except Exception:
                    logger.exception("Failed to update pending forward log %s", pending_log.id)
                return
            pending_log = await self._safe_add_forward_log(
                rule=rule,
                message=message,
                status=status,
                forwarded_text=forwarded_text,
                error_message=reason,
                target=target,
            )

        return WeixinPendingHooks(skip_reason, report_status)

    async def _deliver_one(
        self,
        rule: ForwardRule,
        message: TelegramForwardMessage,
        forwarded_text: str,
        target: ForwardTarget,
    ) -> None:
        """单个目标失败不影响其它目标，每个目标单独记一条日志。"""
        skip_reason = await self.service.delivery_skip_reason(rule)
        if skip_reason is None and self._is_echo_target(message, target):
            skip_reason = "目标与来源是同一个会话，已跳过以避免回环"
        if skip_reason:
            logger.info("Skip forwarding by rule %s to %s: %s", rule.id, target.label, skip_reason)
            await self._safe_add_forward_log(
                rule=rule,
                message=message,
                status=ForwardStatus.SKIPPED,
                forwarded_text=forwarded_text,
                error_message=skip_reason,
                target=target,
            )
            return
        try:
            options: dict[str, WeixinPendingHooks] = {}
            if (
                self.settings.weixin_pending_send_enabled
                and target.platform == Platform.WEIXIN.value
            ):
                options["weixin_pending"] = self._weixin_pending_hooks(
                    rule, message, forwarded_text, target
                )
            result = await self.router.deliver(rule, message, forwarded_text, target, **options)
            # 审核拦截仅发固定提醒，日志记录实际文本并标记原文已跳过。
            sent_text = getattr(result, "sent_text", None) or forwarded_text
            note = getattr(result, "note", None)
            blocked = getattr(result, "blocked", False)
            await self._safe_add_forward_log(
                rule=rule,
                message=message,
                status=ForwardStatus.SKIPPED if blocked else ForwardStatus.SUCCESS,
                forwarded_text=sent_text,
                error_message=note,
                target=target,
            )
            if note:
                logger.warning(
                    "Forward result note by rule %s to %s: %s", rule.id, target.label, note
                )
            logger.info(
                "Forwarded %s message %s from account %s chat %s by rule %s to %s",
                message.source_platform,
                message.message_id,
                message.account_id,
                message.chat_id,
                rule.id,
                target.label,
            )
        except DeliveryPending as exc:
            logger.info("Forward pending by rule %s to %s: %s", rule.id, target.label, exc)
            if not exc.status_reported:
                await self._safe_add_forward_log(
                    rule=rule,
                    message=message,
                    status=ForwardStatus.PENDING,
                    forwarded_text=forwarded_text,
                    error_message=str(exc),
                    target=target,
                )
        except Exception as exc:
            logger.exception("Failed to forward message by rule %s to %s", rule.id, target.label)
            error_message = str(exc).strip() or type(exc).__name__
            if isinstance(exc, TimeoutError):
                error_message = (
                    f"发送超时（QQ {self.settings.qq_send_timeout_seconds}s / "
                    f"微信 {self.settings.weixin_send_timeout_seconds}s / "
                    f"Telegram {self.settings.telegram_send_timeout_seconds}s）"
                )
            elif isinstance(exc, DeliveryError):
                error_message = str(exc)
            await self._safe_add_forward_log(
                rule=rule,
                message=message,
                status=ForwardStatus.FAILED,
                forwarded_text=forwarded_text,
                error_message=error_message,
                target=target,
            )

    @staticmethod
    def _is_echo_target(message: TelegramForwardMessage, target: ForwardTarget) -> bool:
        """目标就是来源会话本身 = 自己转给自己，跳过避免回环。"""
        platform = (target.platform or "").strip()
        if not platform or platform != message.source_platform:
            return False
        chat_id = id_key(message.chat_id)
        if chat_id is None:
            return False
        candidates = {
            (target.target_id or "").strip(),
            (target.delivery_id or "").strip(),
        }
        candidates.discard("")
        if not candidates:
            return False
        if platform == Platform.TELEGRAM.value and any(
            item.lower() in {"me", "self", "saved", "saved_messages"} for item in candidates
        ):
            return False
        return chat_id in candidates or chat_id.lstrip("-") in candidates
