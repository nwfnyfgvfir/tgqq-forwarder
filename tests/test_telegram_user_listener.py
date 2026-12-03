from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from app.config import Settings, TelegramAccountConfig
from app.rules.service import ForwardRuleService
from app.storage.db import Database
from app.storage.models import ForwardRule
from app.telegram_user.client import TelegramUserListener


@pytest.fixture
async def receiving_listener(tmp_path, monkeypatch):
    client = SimpleNamespace(
        connect=AsyncMock(),
        disconnect=AsyncMock(),
        is_user_authorized=AsyncMock(return_value=True),
        add_event_handler=Mock(),
        remove_event_handler=Mock(),
        get_me=AsyncMock(return_value=SimpleNamespace(id=42, username="test")),
    )
    monkeypatch.setattr("app.telegram_user.client.TelegramClient", Mock(return_value=client))
    callback = AsyncMock()
    listener = TelegramUserListener(
        Settings(_env_file=None, media_dir=tmp_path / "media", telegram_album_buffer_seconds=60),
        callback,
        account=TelegramAccountConfig(id="test", session_path=tmp_path / "telethon.session"),
    )
    await listener.start()
    try:
        yield listener, client, callback
    finally:
        await listener.stop()


def media_event(message_id, download_media, *, grouped_id=None):
    return SimpleNamespace(
        message=SimpleNamespace(
            id=message_id, media=object(), photo=object(), grouped_id=grouped_id,
            get_entities_text=lambda: [], download_media=download_media,
        ),
        chat_id=-100123,
        sender_id=99,
        raw_text=f"图片 {message_id}",
        is_channel=True,
        is_private=False,
        is_group=False,
        get_chat=AsyncMock(return_value=None),
        get_sender=AsyncMock(return_value=None),
    )


async def test_listener_prefilters_media_by_source_and_preserves_matching_album(
    receiving_listener, tmp_path
) -> None:
    listener, _, callback = receiving_listener
    db = Database(f"sqlite+aiosqlite:///{tmp_path / 'rules.db'}")
    await db.init()
    rules = ForwardRuleService(db)
    listener.source_may_match = rules.telegram_source_may_match
    download = AsyncMock(side_effect=[str(tmp_path / "one.png"), str(tmp_path / "two.png")])

    def make_rule(**fields):
        return ForwardRule(name="album", qq_target_id="group", message_template="{text}", **fields)

    try:
        await rules.create_rule(make_rule(source_platform="weixin", source_chat_id=-100123))
        await rules.create_rule(make_rule(source_account_id="different", source_chat_id=-100123))
        await rules.create_rule(make_rule(source_chat_id=-100123, enabled=False))
        await rules.create_rule(make_rule(source_chat_id=-100456))
        await listener._handle_new_message(media_event(1, download))
        download.assert_not_awaited()
        callback.assert_not_awaited()

        matching_rule = await rules.create_rule(
            make_rule(source_chat_id="-100123", text_include_regex="图片 3")
        )
        await listener._handle_new_message(media_event(2, download, grouped_id=20))
        await listener._handle_new_message(media_event(3, download, grouped_id=20))
        await listener.album_buffer.flush_all()

        assert download.await_count == 2
        callback.assert_awaited_once()
        album = callback.await_args.args[0]
        assert album.media_paths == [tmp_path / "one.png", tmp_path / "two.png"]
        assert [rule.id for rule in await rules.matching_rules(album)] == [matching_rule.id]
    finally:
        await db.dispose()


async def test_stop_waits_for_inbound_download_before_flushing_album(
    receiving_listener, tmp_path
) -> None:
    listener, client, callback = receiving_listener
    in_download = asyncio.Event()
    release = asyncio.Event()
    handler_removed = asyncio.Event()
    client.remove_event_handler.side_effect = lambda _: handler_removed.set()

    async def second_download(**kwargs):
        in_download.set()
        await release.wait()
        return str(tmp_path / "second.png")

    await listener._handle_new_message(
        media_event(1, AsyncMock(return_value=str(tmp_path / "first.png")), grouped_id=99)
    )
    inbound = asyncio.create_task(
        listener._handle_new_message(media_event(2, second_download, grouped_id=99))
    )
    await asyncio.wait_for(in_download.wait(), timeout=1)
    stopping = asyncio.create_task(listener.stop_receiving())
    try:
        await asyncio.wait_for(handler_removed.wait(), timeout=1)
        assert not stopping.done()
        assert not listener.album_buffer._tasks
        callback.assert_not_awaited()
        new_download = AsyncMock()
        await listener._handle_new_message(media_event(3, new_download))
        new_download.assert_not_awaited()
    finally:
        release.set()
        await asyncio.wait_for(asyncio.gather(inbound, stopping), timeout=1)

    callback.assert_awaited_once()
    album = callback.await_args.args[0]
    assert album.message_id == 1
    assert album.media_paths == [tmp_path / "first.png", tmp_path / "second.png"]
    client.disconnect.assert_not_awaited()


async def test_stop_deadline_bounds_inbound_wait(receiving_listener, tmp_path) -> None:
    listener, _, callback = receiving_listener
    in_download = asyncio.Event()
    cancelled = asyncio.Event()
    release = asyncio.Event()

    async def slow_download(**kwargs):
        in_download.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            await release.wait()
        return str(tmp_path / "late.png")

    inbound = asyncio.create_task(listener._handle_new_message(media_event(1, slow_download)))
    try:
        await asyncio.wait_for(in_download.wait(), timeout=1)
        deadline = asyncio.get_running_loop().time()
        await asyncio.wait_for(listener.stop_receiving(deadline=deadline), timeout=1)
        await asyncio.wait_for(cancelled.wait(), timeout=1)
    finally:
        release.set()
        await asyncio.wait_for(inbound, timeout=1)

    callback.assert_not_awaited()
