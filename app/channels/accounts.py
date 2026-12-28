from __future__ import annotations

import asyncio
import json

from app.config import WEIXIN_CONFIG_FILENAME, Settings, check_new_account_id
from app.qq_official.config import QQ_CONFIG_FILENAME, QQBotConfig
from app.qq_official.sender import QQOfficialSender
from app.telegram_user.client import MessageCallback
from app.weixin.service import WeixinService


class ChannelAccounts:
    """Additional channels owned by the running application, keyed by stable account name."""

    def __init__(
        self,
        settings: Settings,
        on_message: MessageCallback,
        *,
        qq_factory=QQOfficialSender,
        weixin_factory=WeixinService,
    ) -> None:
        self.settings = settings
        self.root = settings.data_dir / "channel-accounts"
        self.qq: dict[str, QQOfficialSender] = {}
        self.weixin: dict[str, WeixinService] = {}
        self._qq_factory = qq_factory
        self._weixin_factory = weixin_factory
        self._on_message = on_message
        for path in sorted((self.root / "qq").glob(f"*/{QQ_CONFIG_FILENAME}")):
            config = QQBotConfig.load(path.parent)
            if config:
                name = path.parent.name
                self.qq[name] = self._make_qq(name, config)
        for path in sorted((self.root / "weixin").glob(f"*/{WEIXIN_CONFIG_FILENAME}")):
            enabled = json.loads(path.read_text(encoding="utf-8"))["enabled"]
            if not isinstance(enabled, bool):
                raise ValueError("Invalid Weixin switch")
            name = path.parent.name
            self.weixin[name] = self._make_weixin(name, enabled)

    def qq_callback(self, name: str) -> MessageCallback:
        async def receive(message):
            message.account_id = name
            await self._on_message(message)

        return receive

    def _make_qq(self, name: str, config: QQBotConfig) -> QQOfficialSender:
        check_new_account_id(name, ["default", *self.qq])
        settings = self.settings.model_copy(
            update={
                "data_dir": self.root / "qq" / name,
                "media_dir": self.settings.media_dir / "qq-bots" / name,
                **config.model_dump(),
            }
        )
        return self._qq_factory(settings, self.qq_callback(name))

    def _make_weixin(self, name: str, enabled: bool) -> WeixinService:
        check_new_account_id(name, [self.settings.weixin_account_id, *self.weixin])
        settings = self.settings.model_copy(
            update={
                "data_dir": self.root / "weixin" / name,
                "weixin_account_id": name,
                "weixin_enabled": enabled,
            }
        )
        return self._weixin_factory(settings, self._on_message)

    async def add_qq(self, name: str, config: QQBotConfig) -> None:
        sender = self._make_qq(name, config)
        await asyncio.to_thread(config.save, sender.settings.data_dir)
        self.qq[name] = sender
        if config.qq_enabled:
            await sender.start()

    async def add_weixin(self, name: str) -> WeixinService:
        service = self._make_weixin(name, False)
        await service.set_enabled(True)
        self.weixin[name] = service
        return service

    def enabled_except(self, *, qq: str | None = None) -> bool:
        return any(s.settings.qq_enabled for k, s in self.qq.items() if k != qq) or any(
            s.enabled for s in self.weixin.values()
        )

    def can_disable_weixin(self, account: str) -> bool:
        if account != self.settings.weixin_account_id and self.settings.weixin_enabled:
            return True
        if any(s.enabled for k, s in self.weixin.items() if k != account):
            return True
        for bot in self.qq.values():
            if bot.settings.qq_enabled:
                saved = QQBotConfig.load(bot.settings.data_dir)
                if not saved or saved.qq_enabled:
                    return True
        return False

    async def start(self) -> None:
        for sender in self.qq.values():
            if sender.settings.qq_enabled and sender.settings.qq_configured:
                await sender.start()
        for service in self.weixin.values():
            await service.start()

    async def stop(self) -> None:
        for service in self.weixin.values():
            await service.stop()
        for sender in self.qq.values():
            await sender.stop()
