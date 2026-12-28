from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

from telethon import TelegramClient, events

from app.config import Settings, TelegramAccountConfig
from app.rules.models import TelegramForwardMessage
from app.telegram_outbound.registry import SentMessageRegistry
from app.telegram_user.album_buffer import TelegramAlbumBuffer
from app.telegram_user.dialog_cache import DialogCache
from app.telegram_user.event_parser import parse_event
from app.telegram_user.media_downloader import TelegramMediaDownloader

logger = logging.getLogger(__name__)

MessageCallback = Callable[[TelegramForwardMessage], Awaitable[None]]
TelegramSourceCheck = Callable[[str, int | None], Awaitable[bool]]


class TelegramLoginRequired(RuntimeError):
    """The connection works, but the configured session still needs authorization."""


class TelegramUserListener:
    def __init__(
        self,
        settings: Settings,
        on_message: MessageCallback,
        *,
        account: TelegramAccountConfig | None = None,
        sent_registry: SentMessageRegistry | None = None,
        source_may_match: TelegramSourceCheck | None = None,
    ) -> None:
        self.settings = settings
        self.on_message = on_message
        self.sent_registry = sent_registry
        self.source_may_match = source_may_match
        self.account = account or settings.enabled_telegram_accounts()[0]
        api_id = self.account.resolved_api_id(settings.telegram_api_id)
        api_hash = self.account.resolved_api_hash(settings.telegram_api_hash)
        self.client = TelegramClient(
            str(self.account.session_path),
            api_id,
            api_hash,
        )
        self.downloader = TelegramMediaDownloader(
            settings.media_dir,
            enabled=settings.telegram_download_media,
            max_media_mb=settings.telegram_max_media_mb,
            download_link_preview_media=settings.telegram_forward_link_preview_media,
            account_id=self.account.id,
        )
        self.album_buffer = TelegramAlbumBuffer(
            settings.telegram_album_buffer_seconds,
            on_message,
        )
        self.dialogs = DialogCache(self.client)
        self._started = False
        self._receiving_tasks: set[asyncio.Task] = set()
        self.account_user_id: int | None = None
        self.account_username: str | None = None
        self.is_authorized = False

    @property
    def account_id(self) -> str:
        return self.account.id

    @property
    def is_connected(self) -> bool:
        return bool(self.client.is_connected())

    async def start(self, *, receive: bool = True) -> None:
        await self.client.connect()
        if not await self.client.is_user_authorized():
            raise TelegramLoginRequired(
                f"Telegram user session for account '{self.account.id}' is not authorized. "
                f"Run: python -m app.telegram_user.login --account {self.account.id}"
            )

        me = await self.client.get_me()
        if me is None:
            raise TelegramLoginRequired(f"Telegram account '{self.account.id}' needs login")
        self.is_authorized = True
        self.account_user_id = getattr(me, "id", None)
        self.account_username = getattr(me, "username", None)
        if receive:
            self.start_receiving()

    def start_receiving(self) -> None:
        if self._started:
            return
        self.client.add_event_handler(self._handle_new_message, events.NewMessage())
        self._started = True
        logger.info(
            "Telegram user listener started account=%s as %s (%s)",
            self.account.id,
            self.account_username,
            self.account_user_id,
        )

    async def stop_receiving(self, *, deadline: float | None = None) -> None:
        if self._started:
            self._started = False
            self.client.remove_event_handler(self._handle_new_message)
            self.album_buffer.cancel_timers()
        if self._receiving_tasks:
            loop = asyncio.get_running_loop()
            if deadline is None:
                deadline = loop.time() + self.settings.forward_drain_timeout_seconds
            _, unfinished = await asyncio.wait(
                self._receiving_tasks, timeout=max(0.0, deadline - loop.time())
            )
            if unfinished:
                self._receiving_tasks.difference_update(unfinished)
                for task in unfinished:
                    task.cancel()
                logger.warning(
                    "Telegram inbound shutdown deadline reached account=%s unfinished=%s",
                    self.account.id,
                    len(unfinished),
                )
        await self.album_buffer.flush_all()

    async def stop(self) -> None:
        await self.stop_receiving()
        await self.client.disconnect()
        self.is_authorized = False
        logger.info("Telegram user listener stopped account=%s", self.account.id)

    async def wait_disconnected(self) -> None:
        await self.client.disconnected

    async def _handle_new_message(self, event: events.NewMessage.Event) -> None:
        if not self._started:
            return
        task = asyncio.current_task()
        assert task is not None
        self._receiving_tasks.add(task)
        try:
            # 自己刚发出的转发消息不能再被当成来源消息，否则「TG → TG」会自激成环。
            if self.sent_registry is not None:
                message_id = getattr(event.message, "id", None)
                if self.sent_registry.is_recent(event.chat_id, message_id) or (
                    getattr(event, "outgoing", False)
                    and self.sent_registry.consume_outgoing(
                        self.account.id, event.chat_id, event.raw_text
                    )
                ):
                    logger.debug(
                        "Skip self-sent Telegram message account=%s chat=%s message=%s",
                        self.account.id,
                        event.chat_id,
                        message_id,
                    )
                    return
            if await self._skip_unmatched_media_source(event):
                return
            media_path = await self.downloader.download(event)
            message = await parse_event(
                event,
                media_path=media_path,
                include_link_preview_media=self.settings.telegram_forward_link_preview_media,
            )
            message.account_id = self.account.id
            message.account_user_id = self.account_user_id
            message.account_username = self.account_username
            if task in self._receiving_tasks:
                await self.album_buffer.handle(message, defer_flush=not self._started)
        except Exception:
            logger.exception(
                "Failed to handle Telegram message account=%s",
                self.account.id,
            )
        finally:
            self._receiving_tasks.discard(task)

    async def _skip_unmatched_media_source(self, event: events.NewMessage.Event) -> bool:
        if self.source_may_match is None or not self.downloader.accepts(event):
            return False
        try:
            return not await self.source_may_match(self.account_id, event.chat_id)
        except Exception:
            logger.warning(
                "Could not check Telegram media source account=%s chat=%s",
                self.account_id,
                event.chat_id,
                exc_info=True,
            )
            return False
