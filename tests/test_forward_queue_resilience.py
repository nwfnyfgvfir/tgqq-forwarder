from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from app.channels.router import DeliveryResult
from app.config import Settings
from app.qq_official.moderation import QQ_VIOLATION_NOTICE
from app.rules.models import TelegramForwardMessage
from app.storage.models import ForwardStatus, ForwardTarget
from app.worker.forward_queue import ForwardQueue


def make_message(**kwargs) -> TelegramForwardMessage:
    data = {
        "message_id": 11,
        "chat_id": -100123,
        "chat_title": "news",
        "chat_type": "channel",
        "sender_id": 42,
        "sender_username": "sender",
        "sender_display_name": "Sender",
        "sender_is_bot": False,
        "text": "hello",
        "media_type": None,
        "media_path": None,
        "date": None,
        "account_id": "main",
    }
    data.update(kwargs)
    return TelegramForwardMessage(**data)


class FakeService:
    def __init__(
        self,
        *,
        rules: list | None = None,
        raise_on_match: bool = False,
        raise_on_log: bool = False,
    ) -> None:
        self.rules = rules or []
        self.raise_on_match = raise_on_match
        self.raise_on_log = raise_on_log
        self.matcher_calls = 0
        self.log_calls: list[dict] = []
        self.formatter = SimpleNamespace(format=lambda rule, message: message.text)

    async def is_paused(self) -> bool:
        return False

    async def delivery_skip_reason(self, rule):
        return None

    async def matching_rules(self, message: TelegramForwardMessage):
        self.matcher_calls += 1
        if self.raise_on_match:
            raise RuntimeError("match boom")
        return self.rules

    async def targets_by_rule(self, rules):
        return {
            rule.id: [
                ForwardTarget(rule_id=rule.id, target_type="group", target_id="group-openid")
            ]
            for rule in rules
        }

    async def add_forward_log(self, **kwargs):
        if self.raise_on_log:
            raise RuntimeError("log boom")
        self.log_calls.append(kwargs)


class FakeSender:
    def __init__(self, *, hang: bool = False, fail: bool = False) -> None:
        self.hang = hang
        self.fail = fail
        self.calls = 0

    async def send(self, outbound) -> dict:
        self.calls += 1
        if self.hang:
            await asyncio.Event().wait()
        if self.fail:
            raise RuntimeError("send boom")
        return {"ok": True}


def make_rule(rule_id: int = 1) -> SimpleNamespace:
    return SimpleNamespace(
        id=rule_id,
        name="rule",
        qq_target_type="group",
        qq_target_id="group-openid",
        qq_channel_id=None,
        qq_guild_id=None,
    )


@pytest.mark.asyncio
async def test_process_message_exception_does_not_kill_worker() -> None:
    settings = Settings(forward_queue_size=10)
    service = FakeService(raise_on_match=True)
    queue = ForwardQueue(settings, service, FakeSender())
    await queue.start()
    try:
        await queue.enqueue(make_message(message_id=1))
        await queue.enqueue(make_message(message_id=2))
        for _ in range(50):
            if service.matcher_calls >= 2 and queue.size == 0:
                break
            await asyncio.sleep(0.02)
        assert service.matcher_calls >= 2
        assert queue.alive is True
        assert queue.size == 0
        assert queue._error_total >= 1
    finally:
        await queue.stop()


@pytest.mark.asyncio
async def test_failed_log_write_does_not_kill_worker() -> None:
    settings = Settings(forward_queue_size=10)
    service = FakeService(rules=[make_rule()], raise_on_log=True)
    sender = FakeSender(fail=True)
    queue = ForwardQueue(settings, service, sender)
    await queue.start()
    try:
        await queue.enqueue(make_message(message_id=1))
        await queue.enqueue(make_message(message_id=2))
        for _ in range(50):
            if sender.calls >= 2 and queue.size == 0:
                break
            await asyncio.sleep(0.02)
        assert sender.calls >= 2
        assert queue.alive is True
        assert queue.size == 0
    finally:
        await queue.stop()


@pytest.mark.asyncio
async def test_send_timeout_marks_failed_and_continues() -> None:
    settings = Settings(forward_queue_size=10, qq_send_timeout_seconds=0.05)
    service = FakeService(rules=[make_rule()])
    sender = FakeSender(hang=True)
    queue = ForwardQueue(settings, service, sender)

    await queue._process_message(make_message(message_id=1))
    assert sender.calls == 1
    assert len(service.log_calls) == 1
    assert service.log_calls[0]["status"] == ForwardStatus.FAILED
    assert "timed out" in (service.log_calls[0]["error_message"] or "").lower()

    # Second message must still process even after timeout path.
    sender.hang = False
    await queue._process_message(make_message(message_id=2))
    assert sender.calls == 2
    assert service.log_calls[-1]["status"] == ForwardStatus.SUCCESS


@pytest.mark.asyncio
async def test_enqueue_drops_when_full() -> None:
    settings = Settings(forward_queue_size=1)
    service = FakeService()
    queue = ForwardQueue(settings, service, FakeSender())

    await queue.enqueue(make_message(message_id=1))
    await queue.enqueue(make_message(message_id=2))

    assert queue.size == 1
    assert queue.dropped_total == 1
    snapshot = queue.status_snapshot()
    assert snapshot["queue_size"] == 1
    assert snapshot["queue_max_size"] == 1
    assert snapshot["queue_dropped_total"] == 1
    assert snapshot["forward_consumer_alive"] is False


@pytest.mark.asyncio
async def test_slow_target_preserves_its_order_without_blocking_other_targets() -> None:
    settings = Settings(forward_concurrency=2, forward_drain_timeout_seconds=2)
    slow_started = asyncio.Event()
    fast_finished = asyncio.Event()
    release_slow = asyncio.Event()
    deliveries = {"qq-group": [], "telegram-chat": []}

    class MultiTargetService(FakeService):
        async def targets_by_rule(self, rules):
            return {
                rule.id: [
                    ForwardTarget(rule_id=rule.id, target_type="group", target_id="qq-group"),
                    ForwardTarget(
                        rule_id=rule.id, platform="telegram", target_type="chat",
                        target_id="telegram-chat",
                    ),
                ]
                for rule in rules
            }

    class Router:
        async def deliver(self, rule, message, text, target):
            deliveries[target.target_id].append(message.message_id)
            if target.platform == "qq" and message.message_id == 1:
                slow_started.set()
                await release_slow.wait()
            if target.platform == "telegram" and message.message_id == 2:
                fast_finished.set()
            return DeliveryResult()

    service = MultiTargetService(rules=[make_rule()])
    queue = ForwardQueue(settings, service, FakeSender(), router=Router())
    await queue.start()
    try:
        await queue.enqueue(make_message(message_id=1))
        await asyncio.wait_for(slow_started.wait(), timeout=1)
        await queue.enqueue(make_message(message_id=2))
        await asyncio.wait_for(fast_finished.wait(), timeout=1)
        assert deliveries == {"qq-group": [1], "telegram-chat": [1, 2]}

        stop_task = asyncio.create_task(queue.stop())
        await asyncio.sleep(0)
        assert not stop_task.done()
        await queue.enqueue(make_message(message_id=3))
        release_slow.set()
        await asyncio.wait_for(stop_task, timeout=1)
    finally:
        release_slow.set()
        await queue.stop()

    assert deliveries == {"qq-group": [1, 2], "telegram-chat": [1, 2]}
    assert queue.size == 0 and queue.dropped_total == 0
    assert len(service.log_calls) == 4


@pytest.mark.asyncio
async def test_shutdown_deadline_cancels_unfinished_messages_and_queue_can_restart() -> None:
    settings = Settings(
        forward_queue_size=2, forward_concurrency=1, forward_drain_timeout_seconds=0.05
    )
    sending = asyncio.Event()
    cancelled = asyncio.Event()

    class BlockingSender(FakeSender):
        async def send(self, outbound):
            try:
                sending.set()
                await asyncio.Event().wait()
            finally:
                cancelled.set()

    service = FakeService(rules=[make_rule()])
    queue = ForwardQueue(settings, service, BlockingSender())
    await queue.start()
    try:
        await queue.enqueue(make_message(message_id=1))
        await asyncio.wait_for(sending.wait(), timeout=1)
        await queue.enqueue(make_message(message_id=2))
        await asyncio.wait_for(queue.stop(), timeout=1)
        assert cancelled.is_set()
        assert queue.size == 0 and queue.dropped_total == 2
        await asyncio.wait_for(queue.queue.join(), timeout=1)

        service.rules.clear()
        await queue.start()
        await queue.enqueue(make_message(message_id=3))
        await asyncio.wait_for(queue.queue.join(), timeout=1)
        assert queue.status_snapshot()["forward_processed_total"] == 1
    finally:
        await queue.stop()


@pytest.mark.asyncio
async def test_supervisor_restarts_after_consumer_crash() -> None:
    settings = Settings(forward_queue_size=10)
    service = FakeService()
    queue = ForwardQueue(settings, service, FakeSender())

    original_run = queue._run

    async def boom_then_original() -> None:
        if queue._restart_total == 0 and not getattr(queue, "_boom_done", False):
            queue._boom_done = True  # type: ignore[attr-defined]
            raise RuntimeError("forced consumer crash")
        await original_run()

    queue._run = boom_then_original  # type: ignore[method-assign]
    await queue.start()
    try:
        for _ in range(100):
            if queue.restart_total >= 1 and queue.alive:
                break
            await asyncio.sleep(0.02)
        assert queue.restart_total >= 1
        assert queue.alive is True
        await queue.enqueue(make_message(message_id=99))
        for _ in range(50):
            if service.matcher_calls >= 1 and queue.size == 0:
                break
            await asyncio.sleep(0.02)
        assert service.matcher_calls >= 1
    finally:
        await queue.stop()


class AuditOnceSender(FakeSender):
    """第一次抛审核错误，第二次成功。"""

    def __init__(self, error: Exception) -> None:
        super().__init__()
        self.error = error
        self.texts: list[str] = []

    async def send(self, outbound) -> dict:
        self.calls += 1
        self.texts.append(outbound.text)
        if self.calls == 1:
            raise self.error
        return {"ok": True}


@pytest.mark.asyncio
async def test_audit_notice_records_skipped_with_actual_sent_text() -> None:
    import botpy.errors

    from app.storage.models import ForwardStatus

    service = FakeService(rules=[make_rule()])
    sender = AuditOnceSender(botpy.errors.ServerError("消息内容违规"))
    queue = ForwardQueue(Settings(forward_queue_size=10), service, sender)  # type: ignore[arg-type]
    message = make_message()
    message.text = "含敏感词的正文"
    message.webpage_url = "https://example.com/a"

    await queue._process_message(message)

    assert sender.texts == ["含敏感词的正文", QQ_VIOLATION_NOTICE]
    log = service.log_calls[-1]
    assert log["status"] == ForwardStatus.SKIPPED
    assert log["forwarded_text"] == QQ_VIOLATION_NOTICE
    assert "仅发送提醒" in (log["error_message"] or "")


@pytest.mark.asyncio
async def test_qq_skip_keywords_send_only_notice_and_log_skipped() -> None:
    from app.storage.models import ForwardStatus

    service = FakeService(rules=[make_rule()])
    sender = FakeSender()
    queue = ForwardQueue(Settings(forward_queue_size=10), service, sender)  # type: ignore[arg-type]
    service.rules[0].qq_skip_keywords = ["习近平", "违禁词"]
    message = make_message()
    message.text = "今天聊聊 习近平 的讲话"

    await queue._process_message(message)

    assert sender.calls == 1
    log = service.log_calls[-1]
    assert log["status"] == ForwardStatus.SKIPPED
    assert log["forwarded_text"] == QQ_VIOLATION_NOTICE
    assert "命中 QQ 屏蔽词" in log["error_message"]
    assert "习近平" in log["error_message"]


@pytest.mark.asyncio
async def test_qq_skip_keywords_match_is_case_insensitive() -> None:
    service = FakeService(rules=[make_rule()])
    sender = FakeSender()
    queue = ForwardQueue(Settings(forward_queue_size=10), service, sender)  # type: ignore[arg-type]
    service.rules[0].qq_skip_keywords = ["Sensitive"]
    message = make_message()
    message.text = "a sensitive topic"

    await queue._process_message(message)

    assert sender.calls == 1
    assert service.log_calls[-1]["forwarded_text"] == QQ_VIOLATION_NOTICE


@pytest.mark.asyncio
async def test_qq_skip_keywords_miss_still_sends() -> None:
    from app.storage.models import ForwardStatus

    service = FakeService(rules=[make_rule()])
    sender = FakeSender()
    queue = ForwardQueue(Settings(forward_queue_size=10), service, sender)  # type: ignore[arg-type]
    service.rules[0].qq_skip_keywords = ["习近平"]
    message = make_message()
    message.text = "普通的技术讨论"

    await queue._process_message(message)

    assert sender.calls == 1
    assert service.log_calls[-1]["status"] == ForwardStatus.SUCCESS
