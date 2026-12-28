from __future__ import annotations

import hashlib
import hmac
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlencode

import httpx
import pytest

from app.config import Settings
from app.qq_official.client import QQTargetInfo
from app.rules.keywords import keywords_from_text_include_regex
from app.rules.service import ForwardRuleService
from app.storage.db import Database
from app.telegram_user.accounts import TelegramAccountStatus
from app.web.app import _read_build_version, create_mini_app

TOKEN = "123456:TEST_TOKEN"
AUTH_DATE = 1_700_000_000


@dataclass(slots=True)
class FakeDialog:
    id: int
    name: str
    type: str


class FakeAccountManager:
    def is_any_connected(self) -> bool:
        return True

    def list_status(self) -> list[TelegramAccountStatus]:
        return [
            TelegramAccountStatus(
                id="default",
                enabled=True,
                connected=True,
                authorized=True,
                user_id=10001,
                username="default_user",
                phone=None,
                session_path="data/sessions/user.session",
            ),
            TelegramAccountStatus(
                id="news",
                enabled=True,
                connected=False,
                authorized=False,
                user_id=None,
                username=None,
                phone=None,
                session_path="data/sessions/news.session",
                last_error="not authorized",
            ),
        ]

    def get(self, account_id: str | None = None):
        class _Listener:
            account_id = "default"

        return _Listener()

    async def list_dialogs(
        self,
        *,
        account_id: str | None = None,
        limit: int = 50,
        query: str | None = None,
    ) -> list[FakeDialog]:
        if account_id not in (None, "default", "news"):
            raise KeyError(f"Telegram account not found or not started: {account_id}")
        items = [
            FakeDialog(id=-1001, name="AI Channel", type="channel"),
            FakeDialog(id=-1002, name="Python Group", type="group"),
        ]
        if query:
            lowered = query.lower()
            items = [
                item for item in items if lowered in item.name.lower() or lowered in str(item.id)
            ]
        return items[:limit]


@pytest.fixture
async def api_client(tmp_path):
    db = Database(f"sqlite+aiosqlite:///{tmp_path / 'app.db'}")
    await db.init()
    settings = Settings(
        tg_admin_bot_token=TOKEN,
        admin_telegram_user_ids=[1],
        mini_app_enabled=True,
        mini_app_auth_ttl_seconds=0,
        default_message_template="{text}\n{links_note}",
        telegram_accounts_json=(
            '[{"id":"default","session_path":"data/sessions/user.session"},'
            '{"id":"news","session_path":"data/sessions/news.session"}]'
        ),
    )
    service = ForwardRuleService(db)
    app = create_mini_app(
        settings=settings,
        service=service,
        account_manager_getter=lambda: FakeAccountManager(),
        qq_status_getter=lambda: "running",
        qq_targets_getter=lambda: [
            QQTargetInfo(
                target_type="group",
                target_id="group-openid",
                last_message_id="msg-1",
                display_name="测试群",
                updated_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        ],
        queue_status_getter=lambda: {
            "queue_size": 3,
            "queue_max_size": 1000,
            "queue_dropped_total": 2,
            "forward_consumer_alive": True,
            "forward_consumer_restarts": 1,
        },
    )
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        client.headers.update({"X-Telegram-Init-Data": make_init_data()})
        yield client, service
    await db.dispose()


def make_init_data(*, user_id: int = 1, first_name: str = "Admin") -> str:
    pairs = {
        "auth_date": str(AUTH_DATE),
        "query_id": "query-1",
        "user": json.dumps(
            {"id": user_id, "first_name": first_name, "username": "root"},
            separators=(",", ":"),
        ),
    }
    data_check_string = "\n".join(f"{key}={value}" for key, value in sorted(pairs.items()))
    secret_key = hmac.new(b"WebAppData", TOKEN.encode(), hashlib.sha256).digest()
    pairs["hash"] = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()
    return urlencode(pairs)


def rule_payload(**overrides):
    data = {
        "name": "AI 转发",
        "enabled": True,
        "source_account_id": "default",
        "source_chat_id": -1001,
        "source_chat_type": "channel",
        "source_sender_id": None,
        "source_sender_is_bot": None,
        "match_mode": "keywords",
        "keywords": ["AI", "Python"],
        "text_include_regex": None,
        "text_exclude_regex": None,
        "media_types": None,
        "qq_target_type": "group",
        "qq_target_id": "group-openid",
        "qq_guild_id": None,
        "qq_channel_id": None,
        "message_template": "{text}\n{links_note}",
        "priority": 0,
    }
    data.update(overrides)
    return data


def test_build_version_uses_only_the_image_stamp(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("TGQQ_IMAGE", "ghcr.io/example/forwarder:v9.9.9")
    stamp = tmp_path / "BUILD_VERSION"
    assert _read_build_version(stamp) is None
    for invalid in (b"\n", b"latest", b"v1.2.3\nother", b"\xff"):
        stamp.write_bytes(invalid)
        assert _read_build_version(stamp) is None
    stamp.write_text("v1.2.3\n", encoding="ascii")
    assert _read_build_version(stamp) == "v1.2.3"


async def test_status_me_dialogs_targets_and_static(api_client) -> None:
    client, _service = api_client

    me = await client.get("/api/me")
    status = await client.get("/api/status")
    dialogs = await client.get("/api/dialogs", params={"query": "ai", "account": "default"})
    targets = await client.get("/api/qq-targets")
    options = await client.get("/api/options")
    index = await client.get("/")
    app_js = await client.get("/static/app.js?v=20261019-wxpending")

    assert me.status_code == 200
    assert me.json()["user"]["id"] == 1
    assert "build_version" in status.json()
    assert status.json()["telegram_connected"] is True
    assert status.json()["queue_size"] == 3
    assert status.json()["queue_max_size"] == 1000
    assert status.json()["queue_dropped_total"] == 2
    assert status.json()["forward_consumer_alive"] is True
    assert status.json()["forward_consumer_restarts"] == 1
    assert len(status.json()["telegram_accounts"]) == 2
    assert status.json()["telegram_accounts"][0]["id"] == "default"
    assert dialogs.json()[0]["name"] == "AI Channel"
    assert dialogs.json()[0]["account_id"] == "default"
    assert targets.json()[0]["target_id"] == "group-openid"
    assert "media_path" not in options.json()["template_variables"]
    assert "footer_note" in options.json()["template_variables"]
    assert options.json()["telegram_account_ids"] == ["default", "news"]
    assert index.status_code == 200
    assert index.headers["cache-control"] == "no-store, no-cache, must-revalidate, max-age=0"
    assert "TGQQ Forwarder Mini App" in index.text
    # 只断言带了缓存版本号，具体版本随发版变化，别把字面量写死。
    assert re.search(r"/static/styles\.css\?v=[\w.-]+", index.text)
    assert re.search(r"/static/app\.js\?v=[\w.-]+", index.text)
    assert app_js.status_code == 200
    assert app_js.headers["cache-control"] == "no-store, no-cache, must-revalidate, max-age=0"
    assert re.search(r"\./views/rule-studio\.js\?v=[\w.-]+", app_js.text)


async def test_rule_crud_preview_and_pause(api_client) -> None:
    client, service = api_client

    created = await client.post("/api/rules", json=rule_payload())
    assert created.status_code == 201
    created_rule = created.json()["rule"]
    assert created_rule["keywords"] == ["AI", "Python"]
    assert created_rule["source_account_id"] == "default"

    duplicate_merge = await client.post(
        "/api/rules",
        json=rule_payload(keywords=["机器人", "AI"]),
    )
    assert duplicate_merge.status_code == 201
    assert duplicate_merge.json()["created"] is False
    rules = await client.get("/api/rules")
    assert len(rules.json()) == 1
    stored_rule = await service.get_rule(created_rule["id"])
    assert stored_rule is not None
    assert keywords_from_text_include_regex(stored_rule.text_include_regex) == [
        "AI",
        "Python",
        "机器人",
    ]

    preview = await client.post(
        "/api/rules/preview",
        json={"rule": rule_payload(), "message": {"text": "Python docs"}},
    )
    assert preview.status_code == 200
    assert preview.json()["matches"] is True
    assert preview.json()["detected_keywords"] == ["Python"]
    assert "***Python***" in preview.json()["rendered_text"]
    assert "检测到关键词：Python" in preview.json()["rendered_text"]

    updated = await client.patch(
        f"/api/rules/{created_rule['id']}",
        json=rule_payload(name="AI 精选", keywords=["AI"]),
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "AI 精选"
    assert updated.json()["keywords"] == ["AI"]

    copied = await client.post(
        f"/api/rules/{created_rule['id']}/duplicate",
        json={"enabled": False},
    )
    assert copied.status_code == 200
    assert copied.json()["enabled"] is False

    toggled = await client.patch(
        f"/api/rules/{created_rule['id']}/enabled",
        json={"enabled": False},
    )
    assert toggled.status_code == 200
    assert toggled.json()["enabled"] is False

    paused = await client.patch("/api/settings/paused", json={"paused": True})
    assert paused.status_code == 200
    assert paused.json() == {"paused": True}
    assert await service.is_paused() is True

    deleted = await client.delete(f"/api/rules/{copied.json()['id']}")
    assert deleted.status_code == 200


async def test_auth_required_for_api(api_client) -> None:
    client, _service = api_client
    response = await client.get(
        "/api/me",
        headers={"X-Telegram-Init-Data": make_init_data(user_id=2)},
    )

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "admin_required"


async def test_unknown_account_rejected(api_client) -> None:
    client, _service = api_client
    created = await client.post("/api/rules", json=rule_payload(source_account_id="missing"))
    assert created.status_code == 422


@pytest.mark.parametrize(
    ("mode", "fields", "message"),
    [
        ("keywords", {"keywords": ",，； ; "}, "关键词模式至少需要一个关键词"),
        ("regex", {"text_include_regex": "   "}, "正则模式需要填写包含正则"),
    ],
)
async def test_explicit_filter_cannot_be_saved_without_its_input(
    api_client, mode, fields, message
) -> None:
    client, _ = api_client
    payload = rule_payload(match_mode=mode, **fields)
    created = await client.post("/api/rules", json=payload)
    preview = await client.post("/api/rules/preview", json={"rule": payload})
    for response in (created, preview):
        assert response.status_code == 422
        assert message in response.json()["detail"][0]["msg"]

    payload["match_mode"] = "all"
    unfiltered = await client.post("/api/rules", json=payload)
    assert unfiltered.status_code == 201
    assert unfiltered.json()["rule"]["match_mode"] == "all"


async def test_source_identifiers_round_trip_without_losing_digits(api_client) -> None:
    client, _ = api_client
    chat_id = "123456789012345678"
    sender_id = "0000000123456789"
    payload = rule_payload(
        source_platform="qq",
        source_account_id=None,
        source_chat_id=chat_id,
        source_sender_id=sender_id,
    )
    created = await client.post("/api/rules", json=payload)
    assert created.status_code == 201
    rule = created.json()["rule"]
    assert (rule["source_chat_id"], rule["source_sender_id"]) == (chat_id, sender_id)

    fetched = await client.get(f"/api/rules/{rule['id']}")
    assert fetched.status_code == 200
    rule = fetched.json()
    assert (rule["source_chat_id"], rule["source_sender_id"]) == (chat_id, sender_id)
    preview = await client.post(
        "/api/rules/preview",
        json={
            "rule": payload,
            "message": {"chat_id": chat_id, "sender_id": sender_id, "text": "AI"},
        },
    )
    assert preview.status_code == 200
    assert preview.json()["matches"] is True


async def test_rule_multi_target_api(api_client) -> None:
    client, _service = api_client
    payload = rule_payload(
        qq_target_id="",
        targets=[
            {"platform": "qq", "target_type": "group", "target_id": "qq-a"},
            {"platform": "weixin", "target_type": "friend", "target_id": "wxid_b"},
        ],
    )

    created = await client.post("/api/rules", json=payload)
    assert created.status_code == 201
    rule = created.json()["rule"]
    assert [item["target_id"] for item in rule["targets"]] == ["qq-a", "wxid_b"]
    # 兼容字段跟随第一个目标。
    assert rule["qq_target_id"] == "qq-a"
    assert rule["target_platform"] == "qq"

    listed = await client.get("/api/rules")
    assert [item["target_id"] for item in listed.json()[0]["targets"]] == ["qq-a", "wxid_b"]

    updated = await client.patch(
        f"/api/rules/{rule['id']}",
        json=rule_payload(
            qq_target_id="",
            targets=[{"platform": "qq", "target_type": "c2c", "target_id": "qq-c"}],
        ),
    )
    assert updated.status_code == 200
    assert [item["target_id"] for item in updated.json()["targets"]] == ["qq-c"]

    copied = await client.post(f"/api/rules/{rule['id']}/duplicate", json={})
    assert copied.status_code == 200
    assert [item["target_id"] for item in copied.json()["targets"]] == ["qq-c"]


async def test_create_qq_to_telegram_rule(api_client) -> None:
    client, _service = api_client
    payload = {
        "name": "QQ 到 TG",
        "enabled": True,
        "source_platform": "qq",
        "match_mode": "all",
        "targets": [
            {
                "platform": "telegram",
                "target_type": "chat",
                "target_id": "-1001",
                "account_id": "news",
            },
            {"platform": "telegram", "target_type": "bot", "target_id": "@channel"},
        ],
        "message_template": "{source_title} {text}",
    }

    response = await client.post("/api/rules", json=payload)

    assert response.status_code == 201
    body = response.json()
    assert body["created"] is True
    rule = body["rule"]
    assert rule["source_platform"] == "qq"
    assert [
        (item["platform"], item["target_type"], item["account_id"]) for item in rule["targets"]
    ] == [
        ("telegram", "chat", "news"),
        ("telegram", "bot", None),
    ]

    fetched = await client.get(f"/api/rules/{rule['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["targets"][0]["account_id"] == "news"
