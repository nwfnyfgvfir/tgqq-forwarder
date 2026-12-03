from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.config import Settings
from app.rules.models import TelegramForwardMessage
from app.rules.service import ForwardRuleService
from app.storage.db import Database
from app.storage.models import ForwardRule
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


@pytest.mark.parametrize(
    ("enabled", "platform", "shared_accounts"),
    [
        (True, "telegram", ["main"]),
        (False, "telegram", ["main", "news"]),
        (True, "weixin", ["main", "news"]),
        (True, "qq", ["main", "news"]),
    ],
)
async def test_cross_account_dedupe_is_per_matching_telegram_rule(
    tmp_path, enabled, platform, shared_accounts
) -> None:
    db = Database(f"sqlite+aiosqlite:///{tmp_path / 'forward.db'}")
    await db.init()
    service = ForwardRuleService(db)
    try:
        shared = await service.create_rule(
            ForwardRule(name="shared", qq_target_id="group", message_template="{text}")
        )
        private = await service.create_rule(
            ForwardRule(
                name="news only", source_account_id="news", source_chat_id=-100123,
                qq_target_id="group", message_template="{text}",
            )
        )
        queue = ForwardQueue(
            Settings(_env_file=None, telegram_dedupe_cross_account=enabled),
            service,
            qq_sender=SimpleNamespace(send=AsyncMock()),
        )
        await queue._process_message(make_message(account_id="main", source_platform=platform))
        await queue._process_message(make_message(account_id="news", source_platform=platform))

        logs = await service.recent_logs()
        assert sorted(log.tg_account_id for log in logs if log.rule_id == shared.id) == (
            shared_accounts
        )
        assert [log.tg_account_id for log in logs if log.rule_id == private.id] == ["news"]
    finally:
        await db.dispose()
