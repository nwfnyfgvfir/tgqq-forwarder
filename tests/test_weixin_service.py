from __future__ import annotations

import asyncio
import base64
import json

import pytest

from app.config import Settings
from app.weixin.models import (
    WeixinApiError,
    WeixinContact,
    WeixinCredentials,
    WeixinError,
    WeixinMissingToken,
    WeixinOutboundMessage,
    WeixinPending,
    WeixinSessionExpired,
)
from app.weixin.service import WeixinService, split_text

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"fake-image"


def make_settings(tmp_path, **overrides) -> Settings:
    data = {
        "_env_file": None,
        "data_dir": tmp_path,
        "log_dir": tmp_path / "logs",
        "media_dir": tmp_path / "media",
        "weixin_state_dir": tmp_path / "weixin",
        "weixin_enabled": True,
        # 测试里不要真的等待节流/退避
        "weixin_send_min_interval_seconds": 0.0,
        "weixin_send_retry_delays_seconds": [],
    }
    data.update(overrides)
    return Settings(**data)


class FakeClient:
    def __init__(self) -> None:
        self.token: str | None = None
        self.base_url = "https://ilink.example"
        self.qrcode_payload: dict = {
            "qrcode": "qr-1",
            "qrcode_img_content": base64.b64encode(PNG_BYTES).decode(),
            "qrcode_url": "https://qr.example/1",
        }
        self.qrcode_status: dict | Exception = {"status": "wait"}
        self.updates: dict = {"ret": 0, "msgs": [], "get_updates_buf": "buf-1"}
        self.updates_error: Exception | None = None
        self.sent: list[dict] = []
        self.downloads: list[dict] = []
        self.closed = False

    async def get_bot_qrcode(self, bot_type: str = "3") -> dict:
        return dict(self.qrcode_payload)

    async def get_qrcode_status(self, qrcode: str, *, timeout_seconds: float = 35.0) -> dict:
        if isinstance(self.qrcode_status, Exception):
            raise self.qrcode_status
        return dict(self.qrcode_status)

    async def get_updates(self, buf: str, *, timeout_seconds: float = 35.0) -> dict:
        # 真实长轮询一定会 await I/O；这里加一个极小 sleep，避免忙轮询饿死事件循环。
        import asyncio

        await asyncio.sleep(0.005)
        if self.updates_error is not None:
            raise self.updates_error
        return dict(self.updates)

    async def send_message(
        self,
        *,
        to_user_id: str,
        item_list: list[dict],
        context_token: str,
        client_id: str | None = None,
    ) -> dict:
        self.sent.append(
            {
                "to_user_id": to_user_id,
                "item_list": item_list,
                "context_token": context_token,
            }
        )
        return {"ret": 0}

    async def download_media(
        self, *, encrypted_query_param: str, aes_key: str, max_bytes: int = 0
    ) -> bytes:
        self.downloads.append(
            {"encrypted_query_param": encrypted_query_param, "aes_key": aes_key,
             "max_bytes": max_bytes}
        )
        return PNG_BYTES

    async def upload_and_build_media_payload(
        self, *, to_user_id: str, media_path, upload_media_type: int
    ):
        return (
            {"encrypt_query_param": "dl-param", "aes_key": "a2V5", "encrypt_type": 1},
            32,
        )

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture
def fake_client() -> FakeClient:
    return FakeClient()


@pytest.fixture
def service(tmp_path, fake_client) -> WeixinService:
    collected: list = []
    svc = WeixinService(
        make_settings(tmp_path),
        collected.append,  # type: ignore[arg-type]
        client_factory=lambda credentials: fake_client,
    )
    svc.client = fake_client
    svc.collected = collected  # type: ignore[attr-defined]
    svc.state.credentials = WeixinCredentials(token="bot-token", account_id="bot", user_id="me")
    fake_client.token = "bot-token"
    return svc


async def test_inbound_text_message_maps_to_forward_message(service, fake_client) -> None:
    raw = {
        "message_id": "msg-1",
        "from_user_id": "wxid_friend",
        "message_type": 1,
        "context_token": "ctx-1",
        "create_time": 1_700_000_000,
        "item_list": [{"type": 1, "text_item": {"text": "你好 世界"}}],
    }

    await service._handle_inbound(raw)

    assert len(service.collected) == 1
    message = service.collected[0]
    assert message.source_platform == "weixin"
    assert message.chat_id == "wxid_friend"
    assert message.sender_id == "wxid_friend"
    assert message.chat_type == "private"
    assert message.text == "你好 世界"
    assert message.message_id == "msg-1"
    assert message.account_id == "default"
    assert message.date is not None
    assert service.state.context_tokens["wxid_friend"] == "ctx-1"
    assert service.state.contacts["wxid_friend"].last_seen > 0


async def test_inbound_skips_bot_messages(service) -> None:
    await service._handle_inbound(
        {
            "message_id": "msg-2",
            "from_user_id": "wxid_friend",
            "message_type": 2,
            "item_list": [{"type": 1, "text_item": {"text": "bot"}}],
        }
    )
    assert service.collected == []


async def test_inbound_deduplicates_by_message_id(service) -> None:
    raw = {
        "message_id": "msg-3",
        "from_user_id": "wxid_friend",
        "item_list": [{"type": 1, "text_item": {"text": "hi"}}],
    }
    await service._handle_inbound(dict(raw))
    await service._handle_inbound(dict(raw))
    assert len(service.collected) == 1


async def test_inbound_media_is_downloaded(service, fake_client) -> None:
    raw = {
        "message_id": "msg-4",
        "from_user_id": "wxid_friend",
        "item_list": [
            {
                "type": 2,
                "image_item": {
                    "media": {"encrypt_query_param": "eqp", "aes_key": "a2V5"},
                },
            }
        ],
    }

    await service._handle_inbound(raw)

    message = service.collected[0]
    assert message.text == "[图片]"
    assert message.media_type == "photo"
    assert len(message.media_paths) == 1
    assert message.media_paths[0].exists()
    assert message.media_paths[0].suffix == ".png"
    assert fake_client.downloads == [
        {"encrypted_query_param": "eqp", "aes_key": "a2V5", "max_bytes": 20 * 1024 * 1024}
    ]


async def test_send_requires_context_token(service) -> None:
    with pytest.raises(WeixinError):
        await service.send(WeixinOutboundMessage(target_user_id="wxid_unknown", text="hi"))


async def test_send_splits_long_text_and_sends_media(service, fake_client, tmp_path) -> None:
    service.settings.weixin_max_text_chars = 50
    service.state.context_tokens["wxid_friend"] = "ctx-1"
    media = tmp_path / "a.jpg"
    media.write_bytes(b"jpeg")

    await service.send(
        WeixinOutboundMessage(
            target_user_id="wxid_friend",
            text="a" * 120,
            media_paths=[media],
            media_types=["photo"],
            media_caption="rule",
        )
    )

    text_items = [call for call in fake_client.sent if call["item_list"][0]["type"] == 1]
    assert len(text_items) == 3
    assert "".join(call["item_list"][0]["text_item"]["text"] for call in text_items) == "a" * 120
    assert all(call["context_token"] == "ctx-1" for call in fake_client.sent)
    image_calls = [call for call in fake_client.sent if call["item_list"][0]["type"] == 2]
    assert len(image_calls) == 1
    assert service.status().outbound_total == 1


async def test_begin_login_saves_qrcode_image(service, tmp_path) -> None:
    login = await service.begin_login()

    assert login.qrcode == "qr-1"
    assert login.image_path is not None
    assert login.image_path.read_bytes() == PNG_BYTES
    assert login.image_url == "https://qr.example/1"
    assert login.pending is True


async def test_begin_login_renders_qrcode_from_scan_url(service, fake_client) -> None:
    """真实接口的 qrcode_img_content 是 liteapp 链接，必须本地渲染成图片。"""
    scan_url = "https://liteapp.weixin.qq.com/q/7GiQu1?qrcode=qr-2&bot_type=3"
    fake_client.qrcode_payload = {"qrcode": "qr-2", "qrcode_img_content": scan_url}

    login = await service.begin_login()

    assert login.scan_url == scan_url
    assert login.image_url is None
    assert login.image_path is not None
    assert login.image_path.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")


async def test_begin_login_ignores_non_image_payload(service, fake_client) -> None:
    fake_client.qrcode_payload = {
        "qrcode": "qr-3",
        "qrcode_img_content": base64.b64encode(b"not-an-image").decode(),
    }

    login = await service.begin_login()

    assert login.scan_url is None
    assert login.image_path is None
    assert login.image_url is None


async def test_login_poll_timeout_keeps_status(service, fake_client) -> None:
    await service.begin_login()
    fake_client.qrcode_status = {"status": "scaned"}
    await service._poll_login_once()
    assert service.login.status == "scaned"

    # 长轮询超时返回空响应，不应把 scaned 打回 wait
    fake_client.qrcode_status = {}
    await service._poll_login_once()
    assert service.login.status == "scaned"
    assert service.login.qrcode == "qr-1"


async def test_login_confirmation_persists_credentials(service, fake_client, tmp_path) -> None:
    await service.begin_login()
    fake_client.qrcode_status = {
        "status": "confirmed",
        "bot_token": "new-token",
        "ilink_bot_id": "bot-1",
        "ilink_user_id": "user-1",
        "baseurl": "https://ilink.example",
    }

    await service._poll_login_once()
    login = service.login_status()

    assert login is not None and login.confirmed is True
    assert service.logged_in is True
    assert service.status().connected is True
    assert service.state.credentials is not None
    assert service.state.credentials.account_id == "bot-1"

    stored = json.loads(service.store.path.read_text(encoding="utf-8"))
    assert stored["token"] == "new-token"
    assert stored["account_id"] == "bot-1"


async def test_expired_qrcode_is_refreshed(service, fake_client) -> None:
    await service.begin_login()
    fake_client.qrcode_status = {"status": "expired"}

    await service._poll_login_once()

    assert service.login is not None
    assert service.login.qrcode == "qr-1"
    assert service._qr_expired_count == 1


async def test_session_expiry_clears_credentials(service, fake_client) -> None:
    await service._handle_session_expired(WeixinSessionExpired("expired", errcode=-14))

    assert service.logged_in is False
    assert service.status().logged_in is False
    assert service.store.path.exists() is False


async def test_status_reports_contacts(service) -> None:
    service.state.contacts.clear()
    await service._handle_inbound(
        {
            "message_id": "msg-9",
            "from_user_id": "wxid_a",
            "context_token": "ctx-a",
            "item_list": [{"type": 1, "text_item": {"text": "hi"}}],
        }
    )

    status = service.status()
    assert status.contacts == 1
    assert status.inbound_total == 1
    contacts = service.list_contacts()
    assert contacts[0].user_id == "wxid_a"
    assert contacts[0].has_context_token is True


def test_split_text_prefers_newline_boundaries() -> None:
    text = "line1\nline2\nline3"
    assert split_text(text, 100) == [text]
    chunks = split_text(text, 12)
    assert chunks[0] == "line1\nline2"
    assert "".join(chunk.replace("\n", "") for chunk in chunks) == "line1line2line3"


def test_split_text_returns_empty_for_blank() -> None:
    assert split_text("   ", 10) == []


async def test_service_loop_logs_in_then_receives(tmp_path, fake_client) -> None:
    import asyncio

    collected: list = []
    settings = make_settings(
        tmp_path,
        weixin_qr_poll_interval_seconds=0.01,
        weixin_long_poll_timeout_seconds=0.01,
    )
    svc = WeixinService(
        settings,
        collected.append,  # type: ignore[arg-type]
        client_factory=lambda credentials: fake_client,
    )
    fake_client.qrcode_status = {
        "status": "confirmed",
        "bot_token": "loop-token",
        "ilink_bot_id": "bot-loop",
        "ilink_user_id": "user-loop",
    }
    fake_client.updates = {
        "ret": 0,
        "msgs": [
            {
                "message_id": "loop-msg-1",
                "from_user_id": "wxid_loop",
                "context_token": "ctx-loop",
                "item_list": [{"type": 1, "text_item": {"text": "来自微信"}}],
            }
        ],
        "get_updates_buf": "buf-loop",
    }

    await svc.start()
    try:
        for _ in range(200):
            if collected:
                break
            await asyncio.sleep(0.01)
        assert svc.logged_in is True
        assert len(collected) == 1
        assert collected[0].text == "来自微信"
        assert svc.state.context_tokens["wxid_loop"] == "ctx-loop"
    finally:
        await svc.stop()

    assert fake_client.closed is True
    stored = json.loads(svc.store.path.read_text(encoding="utf-8"))
    assert stored["token"] == "loop-token"
    assert stored["context_tokens"]["wxid_loop"] == "ctx-loop"
    assert stored["get_updates_buf"] == "buf-loop"


async def test_inbound_file_keeps_original_name(service, fake_client) -> None:
    raw = {
        "message_id": "msg-file-1",
        "from_user_id": "wxid_friend",
        "item_list": [
            {
                "type": 4,
                "file_item": {
                    "media": {"encrypt_query_param": "eqp", "aes_key": "a2V5"},
                    "file_name": "季度报表.xlsx",
                },
            }
        ],
    }

    await service._handle_inbound(raw)

    message = service.collected[0]
    assert message.media_types == ["document"]
    assert message.media_filenames == ["季度报表.xlsx"]
    assert message.media_paths[0].suffix == ".xlsx"


async def test_send_uses_original_file_name(service, fake_client, tmp_path) -> None:
    service.state.context_tokens["wxid_friend"] = "ctx-1"
    media = tmp_path / "local.bin"
    media.write_bytes(b"pdf-bytes")

    await service.send(
        WeixinOutboundMessage(
            target_user_id="wxid_friend",
            text="",
            media_paths=[media],
            media_types=["document"],
            media_filenames=["季度报表.pdf"],
        )
    )

    file_calls = [call for call in fake_client.sent if call["item_list"][0]["type"] == 4]
    assert len(file_calls) == 1
    assert file_calls[0]["item_list"][0]["file_item"]["file_name"] == "季度报表.pdf"


async def test_send_appends_suffix_when_file_name_lacks_one(
    service, fake_client, tmp_path
) -> None:
    service.state.context_tokens["wxid_friend"] = "ctx-1"
    media = tmp_path / "local.pdf"
    media.write_bytes(b"pdf-bytes")

    await service.send(
        WeixinOutboundMessage(
            target_user_id="wxid_friend",
            text="",
            media_paths=[media],
            media_types=["document"],
            media_filenames=["季度报表"],
        )
    )

    file_calls = [call for call in fake_client.sent if call["item_list"][0]["type"] == 4]
    assert file_calls[0]["item_list"][0]["file_item"]["file_name"] == "季度报表.pdf"


async def test_send_retries_on_prepare_failed(service, fake_client) -> None:
    service.settings.weixin_send_retry_delays_seconds = [0.0, 0.0]
    service.state.context_tokens["wxid_friend"] = "ctx-1"
    calls: list[list[dict]] = []
    original = fake_client.send_message

    async def flaky(*, to_user_id: str, item_list: list[dict], context_token: str):
        calls.append(item_list)
        if len(calls) == 1:
            raise WeixinApiError("发送微信消息 失败：errcode=-2 prepare failed", errcode=-2)
        return await original(
            to_user_id=to_user_id, item_list=item_list, context_token=context_token
        )

    fake_client.send_message = flaky  # type: ignore[method-assign]

    await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="hi"))

    assert len(calls) == 2
    assert len(fake_client.sent) == 1
    assert service.status().outbound_total == 1


async def test_send_surfaces_prepare_failed_hint(service, fake_client) -> None:
    service.settings.weixin_send_retry_delays_seconds = [0.0]
    service.state.context_tokens["wxid_friend"] = "ctx-1"
    calls: list[list[dict]] = []

    async def always_fail(*, to_user_id: str, item_list: list[dict], context_token: str):
        calls.append(item_list)
        raise WeixinApiError("发送微信消息 失败：errcode=-2 prepare failed", errcode=-2)

    fake_client.send_message = always_fail  # type: ignore[method-assign]

    with pytest.raises(WeixinApiError) as excinfo:
        await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="hi"))

    assert excinfo.value.errcode == -2
    assert "context_token" in str(excinfo.value)
    assert "重试 1 次" in str(excinfo.value)
    assert len(calls) == 2


async def test_send_does_not_retry_other_errors(service, fake_client) -> None:
    service.settings.weixin_send_retry_delays_seconds = [0.0, 0.0]
    service.state.context_tokens["wxid_friend"] = "ctx-1"
    calls: list[list[dict]] = []

    async def boom(*, to_user_id: str, item_list: list[dict], context_token: str):
        calls.append(item_list)
        raise WeixinApiError("发送微信消息 失败：errcode=-1 unknown", errcode=-1)

    fake_client.send_message = boom  # type: ignore[method-assign]

    with pytest.raises(WeixinApiError):
        await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="hi"))

    assert len(calls) == 1


async def test_partial_media_failure_keeps_other_items(
    service, fake_client, tmp_path
) -> None:
    service.state.context_tokens["wxid_friend"] = "ctx-1"
    first = tmp_path / "a.jpg"
    second = tmp_path / "b.jpg"
    first.write_bytes(b"jpeg-1")
    second.write_bytes(b"jpeg-2")
    seen: list[int] = []

    async def flaky(*, to_user_id: str, item_list: list[dict], context_token: str):
        item_type = item_list[0]["type"]
        seen.append(item_type)
        if item_type == 2 and seen.count(2) == 1:
            raise WeixinApiError("发送微信消息 失败：errcode=-2 prepare failed", errcode=-2)
        fake_client.sent.append(
            {"to_user_id": to_user_id, "item_list": item_list, "context_token": context_token}
        )

    fake_client.send_message = flaky  # type: ignore[method-assign]

    with pytest.raises(WeixinError) as excinfo:
        await service.send(
            WeixinOutboundMessage(
                target_user_id="wxid_friend",
                text="",
                media_paths=[first, second],
                media_types=["photo", "photo"],
            )
        )

    # 第一张失败，但第二张仍然发出去了，错误信息里说明是「部分失败」
    assert "部分内容发送失败" in str(excinfo.value)
    assert len(fake_client.sent) == 1


async def test_send_retry_uses_refreshed_token(service, fake_client) -> None:
    """退避期间对方发来消息刷新了 token，重试要立刻用新的。"""
    service.settings.weixin_send_retry_delays_seconds = [0.0]
    service.state.context_tokens["wxid_friend"] = "old-token"
    used: list[str] = []

    async def flaky(*, to_user_id: str, item_list: list[dict], context_token: str):
        used.append(context_token)
        if len(used) == 1:
            service.state.context_tokens["wxid_friend"] = "new-token"
            raise WeixinApiError("发送微信消息 失败：errcode=-2 prepare failed", errcode=-2)
        return {}

    fake_client.send_message = flaky  # type: ignore[method-assign]

    await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="hi"))

    assert used == ["old-token", "new-token"]


async def test_send_stores_token_from_response(service, fake_client) -> None:
    service.state.context_tokens["wxid_friend"] = "old-token"
    service.state.contacts["wxid_friend"] = WeixinContact(user_id="wxid_friend")

    async def rotated(*, to_user_id: str, item_list: list[dict], context_token: str):
        return {"context_token": "rotated-token"}

    fake_client.send_message = rotated  # type: ignore[method-assign]

    await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="hi"))

    contact = service.state.contacts["wxid_friend"]
    assert service.state.context_tokens["wxid_friend"] == "rotated-token"
    assert contact.token_stale is False
    assert contact.token_updated_at > 0


async def test_send_marks_token_stale_after_exhausting_retries(
    service, fake_client
) -> None:
    service.settings.weixin_send_retry_delays_seconds = []
    service.state.context_tokens["wxid_friend"] = "ctx-1"
    service.state.contacts["wxid_friend"] = WeixinContact(user_id="wxid_friend")

    async def always_fail(*, to_user_id: str, item_list: list[dict], context_token: str):
        raise WeixinApiError("发送微信消息 失败：errcode=-2 prepare failed", errcode=-2)

    fake_client.send_message = always_fail  # type: ignore[method-assign]

    with pytest.raises(WeixinApiError):
        await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="hi"))

    assert service.state.contacts["wxid_friend"].token_stale is True


async def test_inbound_message_clears_stale_token(service) -> None:
    service.state.contacts["wxid_friend"] = WeixinContact(
        user_id="wxid_friend",
        has_context_token=True,
        token_stale=True,
    )

    await service._handle_inbound(
        {
            "message_id": "msg-refresh-1",
            "from_user_id": "wxid_friend",
            "message_type": 1,
            "context_token": "ctx-fresh",
            "item_list": [{"type": 1, "text_item": {"text": "在吗"}}],
        }
    )

    contact = service.state.contacts["wxid_friend"]
    assert service.state.context_tokens["wxid_friend"] == "ctx-fresh"
    assert contact.token_stale is False
    assert contact.token_updated_at > 0


async def test_send_parks_message_when_token_missing(service, fake_client) -> None:
    service.settings.weixin_pending_send_enabled = True

    with pytest.raises(WeixinPending):
        await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="hi"))

    assert service.pending_count() == 1
    assert fake_client.sent == []


async def test_parked_message_flushes_after_new_inbound_token(
    service, fake_client
) -> None:
    service.settings.weixin_pending_send_enabled = True
    with pytest.raises(WeixinPending):
        await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="补发我"))
    scheduled: list[str] = []
    service._schedule_flush = scheduled.append  # type: ignore[method-assign]

    await service._handle_inbound(
        {
            "message_id": "msg-flush-1",
            "from_user_id": "wxid_friend",
            "message_type": 1,
            "context_token": "ctx-new",
            "item_list": [{"type": 1, "text_item": {"text": "我回来了"}}],
        }
    )

    assert scheduled == ["wxid_friend"]
    await service._flush_pending("wxid_friend")
    assert service.pending_count() == 0
    assert len(fake_client.sent) == 1
    assert fake_client.sent[0]["item_list"][0]["text_item"]["text"] == "补发我"


async def test_parked_long_message_retries_only_unconfirmed_chunks(
    service, fake_client, monkeypatch, tmp_path
) -> None:
    service.settings.weixin_pending_send_enabled = True
    service.settings.weixin_max_text_chars = 50
    contact = "wxid_friend"
    service.state.context_tokens[contact] = "old-token"
    path = tmp_path / "photo.jpg"
    path.write_bytes(b"photo")
    chunks = ["甲" * 50, "乙" * 50, "丙" * 50]
    attempts = []
    send_message = fake_client.send_message

    async def send_chunk(*, item_list, context_token, **kwargs):
        chunk = item_list[0].get("text_item", {}).get("text")
        attempts.append(chunk)
        if chunk == chunks[1] and context_token == "old-token":
            raise WeixinApiError("prepare failed", errcode=-2)
        return await send_message(item_list=item_list, context_token=context_token, **kwargs)

    monkeypatch.setattr(fake_client, "send_message", send_chunk)
    with pytest.raises(WeixinPending):
        await service.send(
            WeixinOutboundMessage(
                target_user_id=contact, text="".join(chunks),
                media_paths=[path], media_types=["photo"],
            )
        )
    await service._flush_pending(contact)
    assert service.pending_count() == 1

    service.state.context_tokens[contact] = "fresh-token"
    await service._flush_pending(contact)

    assert attempts == [chunks[0], chunks[1], chunks[1], chunks[1], chunks[2], None]
    assert service.pending_count() == 0
    assert service.status().outbound_total == 1
    assert [item["item_list"][0]["type"] for item in fake_client.sent] == [1, 1, 1, 2]


async def test_pending_message_expires_after_ttl(service, fake_client) -> None:
    service.settings.weixin_pending_send_enabled = True
    service.settings.weixin_pending_send_ttl_seconds = 1
    with pytest.raises(WeixinPending):
        await service.send(WeixinOutboundMessage(target_user_id="wxid_friend", text="过期"))
    service._pending["wxid_friend"][0].created_at -= 10
    service.state.context_tokens["wxid_friend"] = "ctx-1"

    await service._flush_pending("wxid_friend")

    assert service.pending_count() == 0
    assert fake_client.sent == []


async def test_pending_queue_drops_oldest_when_full(service, fake_client) -> None:
    service.settings.weixin_pending_send_enabled = True
    service.settings.weixin_pending_send_max_per_contact = 1

    for text in ("first", "second"):
        with pytest.raises(WeixinPending):
            await service.send(
                WeixinOutboundMessage(target_user_id="wxid_friend", text=text)
            )

    queue = service._pending["wxid_friend"]
    assert len(queue) == 1
    assert queue[0].outbound.text == "second"


@pytest.mark.parametrize("limit", [1, 5])
async def test_flush_preserves_new_message_enqueued_while_sending(service, monkeypatch, limit):
    service.settings.weixin_pending_send_enabled = True
    service.settings.weixin_pending_send_max_per_contact = limit
    contact = "wxid_friend"
    old = WeixinOutboundMessage(target_user_id=contact, text="first")
    new = WeixinOutboundMessage(target_user_id=contact, text="second")
    with pytest.raises(WeixinPending):
        await service.send(old)

    sending = asyncio.Event()
    release = asyncio.Event()

    async def send_now(message):
        if message.outbound is new:
            raise WeixinMissingToken("temporary")
        sending.set()
        await release.wait()

    monkeypatch.setattr(service, "_send_now", send_now)
    flush = asyncio.create_task(service._flush_pending(contact))
    try:
        await asyncio.wait_for(sending.wait(), timeout=1)
        with pytest.raises(WeixinPending):
            await service.send(new)
    finally:
        release.set()
        await asyncio.wait_for(flush, timeout=1)

    assert service.pending_count() == 1
    assert service._pending[contact][0].outbound is new
