from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import event

from app.channels.router import DeliveryPending, DeliveryRouter
from app.config import Settings
from app.qq_official.moderation import QQ_VIOLATION_NOTICE, AIContentModerator
from app.rules.models import TelegramForwardMessage
from app.rules.service import ForwardRuleService
from app.storage.db import Database
from app.storage.models import ForwardRule, ForwardStatus, ForwardTarget
from app.web.schemas import RuleCreateRequest, RuleResponse
from app.weixin.models import WeixinApiError, WeixinCredentials
from app.weixin.service import WeixinService
from app.worker.forward_queue import ForwardQueue


def make_message(**overrides) -> TelegramForwardMessage:
    data = {
        "message_id": 1,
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
    data.update(overrides)
    return TelegramForwardMessage(**data)


def make_rule(**overrides) -> ForwardRule:
    data = {
        "name": "rule",
        "qq_target_type": "group",
        "qq_target_id": "qq-a",
        "message_template": "{text}",
    }
    data.update(overrides)
    return ForwardRule(**data)


async def open_service(tmp_path) -> tuple[Database, ForwardRuleService]:
    db = Database(f"sqlite+aiosqlite:///{tmp_path / 'app.db'}")
    await db.init()
    return db, ForwardRuleService(db)


def target(
    platform: str, target_type: str, target_id: str, *, enabled: bool = True
) -> ForwardTarget:
    return ForwardTarget(
        rule_id=0,
        platform=platform,
        target_type=target_type,
        target_id=target_id,
        enabled=enabled,
    )


def test_schema_targets_drive_legacy_fields() -> None:
    payload = RuleCreateRequest(
        name="multi",
        message_template="{text}",
        targets=[
            {"platform": "qq", "target_type": "group", "target_id": "qq-a"},
            {"platform": "weixin", "target_type": "group", "target_id": "wxid_b"},
        ],
    )

    values = payload.to_rule_values()
    assert values["target_platform"] == "qq"
    assert values["qq_target_type"] == "group"
    assert values["qq_target_id"] == "qq-a"

    targets = payload.to_targets()
    assert [item.target_id for item in targets] == ["qq-a", "wxid_b"]
    # 微信目标类型强制 friend，频道字段被清空。
    assert targets[1].target_type == "friend"
    assert targets[1].channel_id is None


def test_schema_requires_a_target() -> None:
    with pytest.raises(ValidationError):
        RuleCreateRequest(name="x", message_template="{text}")


def test_schema_empty_targets_fall_back_to_legacy_fields() -> None:
    payload = RuleCreateRequest(
        name="x",
        qq_target_id="qq-a",
        message_template="{text}",
        targets=[],
    )
    assert payload.targets is None
    assert [item.target_id for item in payload.to_targets()] == ["qq-a"]


async def test_service_persists_every_target(tmp_path) -> None:
    db, service = await open_service(tmp_path)
    try:
        result = await service.create_or_merge_rule(
            make_rule(),
            [
                target("qq", "group", "qq-a"),
                target("qq", "c2c", "qq-b"),
                target("weixin", "friend", "wxid_c"),
            ],
        )
        rule = result.rule
        rows = await service.target_rows(int(rule.id or 0))
        assert [row.target_id for row in rows] == ["qq-a", "qq-b", "wxid_c"]
        # 兼容列跟随第一个目标，旧代码/旧接口行为不变。
        assert rule.target_platform == "qq"
        assert rule.qq_target_type == "group"
        assert rule.qq_target_id == "qq-a"

        response = RuleResponse.from_rule(rule, rows)
        assert [item.target_id for item in response.targets] == ["qq-a", "qq-b", "wxid_c"]
    finally:
        await db.dispose()


async def test_service_update_replaces_targets(tmp_path) -> None:
    db, service = await open_service(tmp_path)
    try:
        created = await service.create_or_merge_rule(
            make_rule(), [target("qq", "group", "qq-a"), target("qq", "group", "qq-b")]
        )
        rule_id = int(created.rule.id or 0)
        updated = await service.update_rule(
            rule_id,
            {"name": "rule"},
            [target("weixin", "friend", "wxid_z")],
        )
        assert updated is not None
        rows = await service.target_rows(rule_id)
        assert [row.target_id for row in rows] == ["wxid_z"]
        assert updated.target_platform == "weixin"
        assert updated.qq_target_type == "friend"
        assert updated.qq_target_id == "wxid_z"
    finally:
        await db.dispose()


async def test_targets_for_falls_back_to_legacy_columns(tmp_path) -> None:
    db, service = await open_service(tmp_path)
    try:
        legacy = await service.create_rule(make_rule(qq_target_id="legacy-openid"))
        rows = await service.targets_for(legacy)
        assert len(rows) == 1
        assert rows[0].platform == "qq"
        assert rows[0].target_id == "legacy-openid"
    finally:
        await db.dispose()


async def test_targets_for_skips_disabled_targets(tmp_path) -> None:
    db, service = await open_service(tmp_path)
    try:
        created = await service.create_or_merge_rule(
            make_rule(),
            [
                target("qq", "group", "qq-a", enabled=False),
                target("qq", "group", "qq-b"),
            ],
        )
        rows = await service.targets_for(created.rule)
        assert [row.target_id for row in rows] == ["qq-b"]

        rule_id = int(created.rule.id or 0)
        await service.update_rule(
            rule_id,
            {"name": "rule"},
            [target("qq", "group", "qq-a", enabled=False)],
        )
        refreshed = await service.get_rule(rule_id)
        assert refreshed is not None
        # 全部停用时不再回退到兼容列，避免「停用」被静默绕过。
        assert await service.targets_for(refreshed) == []
    finally:
        await db.dispose()


async def test_duplicate_rule_copies_targets(tmp_path) -> None:
    db, service = await open_service(tmp_path)
    try:
        created = await service.create_or_merge_rule(
            make_rule(), [target("qq", "group", "qq-a"), target("weixin", "friend", "wxid_c")]
        )
        copy = await service.duplicate_rule(int(created.rule.id or 0), name="copy")
        assert copy is not None
        rows = await service.target_rows(int(copy.id or 0))
        assert [row.target_id for row in rows] == ["qq-a", "wxid_c"]
    finally:
        await db.dispose()


async def test_merge_keeps_rules_with_different_targets_separate(tmp_path) -> None:
    db, service = await open_service(tmp_path)
    try:
        first = await service.create_or_merge_rule(make_rule(), [target("qq", "group", "qq-a")])
        second = await service.create_or_merge_rule(make_rule(), [target("qq", "group", "qq-b")])
        assert first.created
        assert second.created
        assert len(await service.list_rules()) == 2
    finally:
        await db.dispose()


class FakeQQSender:
    def __init__(self, fail_ids: set[str] | None = None) -> None:
        self.calls: list = []
        self.fail_ids = fail_ids or set()

    async def send(self, outbound) -> dict:
        self.calls.append(outbound)
        if outbound.target_id in self.fail_ids:
            raise RuntimeError("qq boom")
        return {"ok": True}


class FakeWeixinService:
    def __init__(self) -> None:
        self.enabled = True
        self.calls: list = []

    async def send(self, outbound) -> None:
        self.calls.append(outbound)


class FakeService:
    """返回一条规则和预置目标。"""

    def __init__(self, rule, targets) -> None:
        self.rule = rule
        self.targets = targets
        self.log_calls: list[dict] = []
        self.formatter = SimpleNamespace(format=lambda rule, message: message.text)

    async def is_paused(self) -> bool:
        return False

    async def delivery_skip_reason(self, rule):
        return None

    async def matching_rules(self, message):
        return [self.rule]

    async def targets_by_rule(self, rules):
        return {self.rule.id: self.targets}

    async def add_forward_log(self, **kwargs):
        self.log_calls.append(kwargs)


def make_router(settings: Settings, qq: FakeQQSender, weixin: FakeWeixinService):
    return DeliveryRouter(settings, qq, weixin)  # type: ignore[arg-type]


async def test_forward_queue_delivers_to_every_target() -> None:
    settings = Settings()
    qq = FakeQQSender()
    weixin = FakeWeixinService()
    rule = SimpleNamespace(id=1, name="rule")
    service = FakeService(
        rule,
        [
            target("qq", "group", "qq-a"),
            target("qq", "c2c", "qq-b"),
            target("weixin", "friend", "wxid_c"),
        ],
    )
    queue = ForwardQueue(settings, service, qq, weixin, router=make_router(settings, qq, weixin))

    await queue._process_message(make_message())

    assert [item.target_id for item in qq.calls] == ["qq-a", "qq-b"]
    assert [item.target_user_id for item in weixin.calls] == ["wxid_c"]
    assert len(service.log_calls) == 3
    assert all(call["status"] == ForwardStatus.SUCCESS for call in service.log_calls)
    assert [call["target"].target_id for call in service.log_calls] == ["qq-a", "qq-b", "wxid_c"]


async def test_one_target_failure_does_not_block_others() -> None:
    settings = Settings()
    qq = FakeQQSender(fail_ids={"qq-a"})
    weixin = FakeWeixinService()
    rule = SimpleNamespace(id=1, name="rule")
    service = FakeService(
        rule,
        [target("qq", "group", "qq-a"), target("weixin", "friend", "wxid_c")],
    )
    queue = ForwardQueue(settings, service, qq, weixin, router=make_router(settings, qq, weixin))

    await queue._process_message(make_message())

    assert [item.target_user_id for item in weixin.calls] == ["wxid_c"]
    assert [call["status"] for call in service.log_calls] == [
        ForwardStatus.FAILED,
        ForwardStatus.SUCCESS,
    ]
    assert service.log_calls[0]["target"].target_id == "qq-a"
    assert "qq boom" in service.log_calls[0]["error_message"]


async def test_queue_logs_pending_status_for_parked_delivery() -> None:
    settings = Settings()
    rule = SimpleNamespace(id=1, name="rule")
    service = FakeService(rule, [target("weixin", "friend", "wxid_c")])

    class PendingRouter:
        async def deliver(self, rule, message, text, target=None):
            raise DeliveryPending("微信 token 暂不可用，消息已挂起")

    queue = ForwardQueue(
        settings,
        service,
        FakeQQSender(),
        FakeWeixinService(),
        router=PendingRouter(),  # type: ignore[arg-type]
    )

    await queue._process_message(make_message())

    assert [call["status"] for call in service.log_calls] == [ForwardStatus.PENDING]
    assert "挂起" in service.log_calls[0]["error_message"]


async def test_rule_without_enabled_target_sends_nothing() -> None:
    settings = Settings()
    qq = FakeQQSender()
    weixin = FakeWeixinService()
    service = FakeService(SimpleNamespace(id=1, name="rule"), [])
    queue = ForwardQueue(settings, service, qq, weixin, router=make_router(settings, qq, weixin))

    await queue._process_message(make_message())

    assert qq.calls == []
    assert service.log_calls == []


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ("disable", "已停用"),
        ("delete", "已删除"),
        ("pause", "已暂停"),
        ("replace", "已变更"),
        ("merge", "已变更"),
        ("resubmit", None),
        ("resubmit_regex", None),
        ("resave", None),
    ],
)
async def test_queued_delivery_revalidates_rule_versions(tmp_path, change, reason) -> None:
    db, service = await open_service(tmp_path)
    first_started = asyncio.Event()
    release_first = asyncio.Event()
    calls = []

    class Router:
        async def deliver(self, rule, message, text, target):
            calls.append((message.message_id, target.target_id))
            if message.message_id == 1:
                first_started.set()
                await release_first.wait()

    old = target("qq", "group", "old")
    fields = {"source_chat_id": -100123}
    if change == "resubmit_regex":
        fields["text_include_regex"] = r"^h.llo$"
    rule = (await service.create_or_merge_rule(make_rule(**fields), [old])).rule
    queue = ForwardQueue(Settings(), service, FakeQQSender(), router=Router())
    await queue.start()

    async def wait_for_second_delivery():
        while not any(queue._target_queues.values()):
            await asyncio.sleep(0)

    try:
        await queue.enqueue(make_message(message_id=1))
        await asyncio.wait_for(first_started.wait(), timeout=1)
        await queue.enqueue(make_message(message_id=2))
        await asyncio.wait_for(wait_for_second_delivery(), timeout=1)
        if change == "disable":
            await service.set_rule_enabled(rule.id, False)
        elif change == "delete":
            await service.delete_rule(rule.id)
        elif change == "pause":
            await service.set_paused(True)
        elif change == "replace":
            await service.update_rule(rule.id, {}, [target("qq", "group", "new")])
        elif change == "merge":
            merged = await service.create_or_merge_rule(
                make_rule(**fields), [target("qq", "group", "old", enabled=False)]
            )
            assert merged.rule.id == rule.id
            assert merged.updated
        elif change.startswith("resubmit"):
            merged = await service.create_or_merge_rule(make_rule(**fields), [old])
            assert merged.rule.id == rule.id
            assert not merged.updated
            assert merged.rule.updated_at == rule.updated_at
        elif change == "resave":
            refreshed = await service.update_rule(rule.id, {"source_chat_id": "-100123"}, [old])
            assert refreshed.updated_at == rule.updated_at

        release_first.set()
        await asyncio.wait_for(queue.queue.join(), timeout=1)
        logs = await service.recent_logs()
        if reason is None:
            assert calls == [(1, "old"), (2, "old")]
            assert [log.status for log in logs] == [ForwardStatus.SUCCESS.value] * 2
            return

        assert calls == [(1, "old")]
        assert [(log.tg_message_id, log.status, log.qq_target_id) for log in logs] == [
            (2, ForwardStatus.SKIPPED.value, "old"),
            (1, ForwardStatus.SUCCESS.value, "old"),
        ]
        assert reason in logs[0].error_message

        if change == "replace":
            await queue.enqueue(make_message(message_id=3))
            await asyncio.wait_for(queue.queue.join(), timeout=1)
            assert calls[-1] == (3, "new")
    finally:
        release_first.set()
        await queue.stop()
        await db.dispose()


@pytest.fixture
async def parked_weixin_forward(tmp_path):
    db, rules = await open_service(tmp_path)
    settings = Settings(
        _env_file=None,
        data_dir=tmp_path,
        media_dir=tmp_path / "media",
        weixin_state_dir=tmp_path / "weixin",
        weixin_enabled=True,
        weixin_pending_send_enabled=True,
        weixin_send_min_interval_seconds=0,
        weixin_send_retry_delays_seconds=[],
    )
    sender = FakeQQSender()

    async def on_message(message):
        await queue.enqueue(message)

    weixin = WeixinService(settings, on_message)
    weixin.client = SimpleNamespace(send_message=AsyncMock(return_value={}), aclose=AsyncMock())
    weixin.state.credentials = WeixinCredentials(token="test", user_id="self")
    queue = ForwardQueue(settings, rules, sender, weixin)
    result = await rules.create_or_merge_rule(
        make_rule(source_platform="telegram"), [target("weixin", "friend", "wxid_friend")]
    )
    await queue.start()
    try:
        await queue.enqueue(make_message(text="outbound text"))
        await asyncio.wait_for(queue.queue.join(), timeout=2)
        [pending] = await rules.recent_logs()
        assert pending.status == ForwardStatus.PENDING.value
        assert weixin.pending_count() == 1
        yield weixin, rules, result.rule, pending
    finally:
        await queue.stop()
        await weixin.stop()
        await queue.router.close()
        await db.dispose()


@pytest.mark.parametrize(
    ("change", "status", "reason"),
    [
        ("none", ForwardStatus.SUCCESS, None),
        ("pause", ForwardStatus.SKIPPED, "已暂停"),
        ("disable", ForwardStatus.SKIPPED, "已停用"),
        ("delete", ForwardStatus.SKIPPED, "已删除"),
        ("replace", ForwardStatus.SKIPPED, "已变更"),
        ("expiry", ForwardStatus.FAILED, "已过期"),
        ("error", ForwardStatus.FAILED, "send failed"),
        ("missing_media", ForwardStatus.FAILED, "附件缓存已失效"),
    ],
)
async def test_weixin_retry_updates_the_forward_log(
    parked_weixin_forward, tmp_path, change, status, reason
):
    weixin, rules, rule, pending = parked_weixin_forward
    if change == "pause":
        await rules.set_paused(True)
    elif change == "disable":
        await rules.set_rule_enabled(rule.id, False)
    elif change == "delete":
        await rules.delete_rule(rule.id)
    elif change == "replace":
        await rules.update_rule(rule.id, {}, [target("weixin", "friend", "other")])
    elif change == "expiry":
        message = weixin._pending["wxid_friend"][0]
        message.created_at -= weixin.settings.weixin_pending_send_ttl_seconds + 1
    elif change == "error":
        weixin.client.send_message.side_effect = WeixinApiError("send failed", errcode=1)
    elif change == "missing_media":
        weixin._pending["wxid_friend"][0].outbound.media_paths.append(tmp_path / "expired.png")

    await weixin._handle_inbound({
        "from_user_id": "wxid_friend",
        "message_id": "token-refresh",
        "context_token": "fresh-token",
    })
    await asyncio.wait_for(asyncio.gather(*weixin._flush_tasks), timeout=2)

    [finished] = await rules.recent_logs()
    assert finished.id == pending.id
    assert finished.status == status.value
    assert finished.qq_target_id == "wxid_friend"
    assert weixin.pending_count() == 0
    if reason is None:
        assert finished.error_message is None
    else:
        assert reason in finished.error_message
    if change in {"none", "error", "missing_media"}:
        weixin.client.send_message.assert_awaited_once()
    else:
        weixin.client.send_message.assert_not_awaited()


async def test_weixin_retry_rechecks_rule_after_rate_limit_wait(parked_weixin_forward, monkeypatch):
    weixin, rules, _, pending = parked_weixin_forward
    weixin.state.context_tokens["wxid_friend"] = "fresh-token"
    weixin.settings.weixin_send_min_interval_seconds = 1
    checked = asyncio.Event()
    skip_reason = rules.delivery_skip_reason

    async def observe_rule_check(rule):
        reason = await skip_reason(rule)
        checked.set()
        return reason

    monkeypatch.setattr(rules, "delivery_skip_reason", observe_rule_check)
    await weixin._send_lock.acquire()
    flush = asyncio.create_task(weixin._flush_pending("wxid_friend"))
    try:
        await asyncio.wait_for(checked.wait(), timeout=2)
        await rules.set_paused(True)
    finally:
        weixin._send_lock.release()
        await asyncio.wait_for(flush, timeout=2)

    weixin.client.send_message.assert_not_awaited()
    [finished] = await rules.recent_logs()
    assert finished.id == pending.id
    assert finished.status == ForwardStatus.SKIPPED.value


async def test_forward_queue_bulk_loads_targets_including_legacy_rules(tmp_path) -> None:
    db, service = await open_service(tmp_path)
    reads = []

    def record_target_read(_conn, _cursor, statement, _parameters, _context, _executemany):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select ") and " from forward_target " in sql:
            reads.append(sql)

    try:
        await service.create_rule(make_rule(name="legacy", qq_target_id="legacy-group"))
        await service.create_or_merge_rule(
            make_rule(name="disabled"), [target("qq", "group", "disabled", enabled=False)]
        )
        for number in range(23):
            await service.create_or_merge_rule(
                make_rule(name=f"rule-{number}"), [target("qq", "group", f"group-{number}")]
            )
        event.listen(db.engine.sync_engine, "before_cursor_execute", record_target_read)

        sender = FakeQQSender()
        queue = ForwardQueue(Settings(), service, sender)
        await queue.start()
        try:
            await queue.enqueue(make_message())
            await asyncio.wait_for(queue.queue.join(), timeout=1)
        finally:
            await queue.stop()

        assert {outbound.target_id for outbound in sender.calls} == {
            "legacy-group", *(f"group-{number}" for number in range(23)),
        }
        assert len(sender.calls) == 24
        assert len(reads) == 1
    finally:
        await db.dispose()


async def test_router_prefers_explicit_target() -> None:
    settings = Settings()
    qq = FakeQQSender()
    weixin = FakeWeixinService()
    router = make_router(settings, qq, weixin)
    rule = make_rule(qq_target_id="legacy-openid")

    await router.deliver(rule, make_message(), "hi", target("weixin", "friend", "wxid_x"))

    assert qq.calls == []
    assert [item.target_user_id for item in weixin.calls] == ["wxid_x"]


async def test_router_channel_target_uses_channel_id() -> None:
    settings = Settings()
    qq = FakeQQSender()
    weixin = FakeWeixinService()
    router = make_router(settings, qq, weixin)
    rule = make_rule()

    await router.deliver(
        rule,
        make_message(),
        "hi",
        ForwardTarget(
            rule_id=0,
            platform="qq",
            target_type="channel",
            target_id="channel-a",
            guild_id="guild-a",
            channel_id="channel-b",
        ),
    )

    assert qq.calls[0].target_id == "channel-b"
    assert qq.calls[0].guild_id == "guild-a"


async def test_legacy_database_gains_target_table_without_data_loss(tmp_path) -> None:
    from sqlalchemy import text

    db = Database(f"sqlite+aiosqlite:///{tmp_path / 'app.db'}")
    await db.init()
    async with db.engine.begin() as conn:
        # 模拟升级前的老库：没有 forward_target 表，规则目标只存在历史列里。
        await conn.execute(text("DROP TABLE forward_target"))
        await conn.execute(
            text(
                "INSERT INTO forwardrule (name, enabled, qq_target_type, qq_target_id,"
                " message_template, priority, target_platform, created_at, updated_at)"
                " VALUES ('legacy', 1, 'group', 'legacy-openid', '{text}', 0, 'qq',"
                " '2026-01-01 00:00:00', '2026-01-01 00:00:00')"
            )
        )
    await db.init()
    service = ForwardRuleService(db)
    try:
        rules = await service.list_rules()
        assert len(rules) == 1
        assert await service.target_rows(int(rules[0].id or 0)) == []
        rows = await service.targets_for(rules[0])
        assert [(row.platform, row.target_id) for row in rows] == [("qq", "legacy-openid")]
    finally:
        await db.dispose()


async def test_telegram_target_account_id_is_persisted(tmp_path) -> None:
    db, service = await open_service(tmp_path)
    try:
        result = await service.create_or_merge_rule(
            make_rule(),
            [
                ForwardTarget(
                    rule_id=0,
                    platform="telegram",
                    target_type="chat",
                    target_id="-1001234567890",
                    account_id="news",
                ),
                ForwardTarget(
                    rule_id=0,
                    platform="telegram",
                    target_type="bot",
                    target_id="@channel",
                ),
            ],
        )
        rows = await service.target_rows(int(result.rule.id or 0))
        assert [(row.target_type, row.account_id) for row in rows] == [
            ("chat", "news"),
            ("bot", None),
        ]
        # 兼容列跟随第一个目标，Telegram 目标同样适用。
        assert result.rule.target_platform == "telegram"
        assert result.rule.qq_target_type == "chat"
    finally:
        await db.dispose()


def test_qq_skip_keywords_accepts_string_or_list() -> None:
    payload = RuleCreateRequest(
        name="skip",
        qq_target_id="qq-a",
        message_template="{text}",
        qq_skip_keywords="习近平, 违禁词；敏感",
    )
    assert payload.qq_skip_keywords == ["习近平", "违禁词", "敏感"]
    assert payload.to_rule_values()["qq_skip_keywords"] == ["习近平", "违禁词", "敏感"]

    empty = RuleCreateRequest(name="skip", qq_target_id="qq-a", message_template="{text}")
    assert empty.qq_skip_keywords == []
    assert empty.to_rule().qq_skip_keywords == []


def test_qq_skip_keywords_round_trip_through_response() -> None:
    payload = RuleCreateRequest(
        name="skip",
        qq_target_id="qq-a",
        message_template="{text}",
        qq_skip_keywords=["违禁词"],
    )
    rule = payload.to_rule()
    rule.id = 7
    response = RuleResponse.from_rule(rule)
    assert response.qq_skip_keywords == ["违禁词"]


@pytest.mark.parametrize("block_mode", ["keyword", "ai"])
async def test_blocked_qq_targets_notify_while_other_platforms_and_later_messages_continue(
    block_mode,
) -> None:
    settings = Settings(_env_file=None, qq_ai_moderation_enabled=block_mode == "ai")
    qq = FakeQQSender()
    weixin = FakeWeixinService()
    telegram_calls = []
    review_calls = []

    async def send_telegram(target, message, text):
        telegram_calls.append(text)

    def review(request):
        review_calls.append(request)
        blocked = b"restricted" in request.content
        content = (
            '{"blocked":true,"categories":["political_sensitive"]}'
            if blocked else '{"blocked":false,"categories":[]}'
        )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": content}}]},
        )

    rule = SimpleNamespace(
        id=1, name="rule", qq_skip_keywords=["restricted"] if block_mode == "keyword" else []
    )
    service = FakeService(
        rule,
        [
            target("qq", "group", "qq-a"),
            target("qq", "c2c", "qq-b"),
            target("weixin", "friend", "wxid_c"),
            target("telegram", "chat", "-100456"),
        ],
    )
    router = DeliveryRouter(
        settings,
        qq,
        weixin,
        telegram_delivery=SimpleNamespace(enabled=True, send=send_telegram),
    )
    router.qq_moderator = AIContentModerator(settings, transport=httpx.MockTransport(review))
    queue = ForwardQueue(settings, service, qq, weixin, router=router)
    try:
        await queue._process_message(
            make_message(
                text="restricted source https://example.com/private",
                media_paths=[Path("image.jpg")],
                media_types=["photo"],
            )
        )

        assert [item.text for item in qq.calls] == [QQ_VIOLATION_NOTICE, QQ_VIOLATION_NOTICE]
        assert all(item.media_paths == [] for item in qq.calls)
        assert weixin.calls[0].text == "restricted source https://example.com/private"
        assert weixin.calls[0].media_paths == [Path("image.jpg")]
        assert telegram_calls == [weixin.calls[0].text]
        assert [call["status"] for call in service.log_calls] == [
            ForwardStatus.SKIPPED,
            ForwardStatus.SKIPPED,
            ForwardStatus.SUCCESS,
            ForwardStatus.SUCCESS,
        ]
        # One initial review and one confirmation, shared across both QQ targets.
        assert len(review_calls) == (2 if block_mode == "ai" else 0)

        await queue._process_message(make_message(message_id=2, text="safe follow-up"))
        assert [item.text for item in qq.calls[-2:]] == ["safe follow-up", "safe follow-up"]
        assert all(call["status"] == ForwardStatus.SUCCESS for call in service.log_calls[-4:])
        assert len(review_calls) == (3 if block_mode == "ai" else 0)
    finally:
        await router.close()


async def test_ai_failure_logs_keyword_fallback_as_a_normal_successful_forward() -> None:
    settings = Settings(_env_file=None, qq_ai_moderation_enabled=True)
    qq = FakeQQSender()
    rule = SimpleNamespace(id=1, name="rule", qq_skip_keywords=["restricted"])
    service = FakeService(rule, [target("qq", "group", "qq-a")])
    router = DeliveryRouter(settings, qq)
    router.qq_moderator = AIContentModerator(
        settings, transport=httpx.MockTransport(lambda request: httpx.Response(503))
    )
    queue = ForwardQueue(settings, service, qq, router=router)
    try:
        await queue._process_message(make_message(text="ordinary source"))
        assert [item.text for item in qq.calls] == ["ordinary source"]
        assert service.log_calls[0]["status"] == ForwardStatus.SUCCESS
        assert service.log_calls[0]["forwarded_text"] == "ordinary source"
        assert "回落 QQ 屏蔽词检测" in service.log_calls[0]["error_message"]
    finally:
        await router.close()
