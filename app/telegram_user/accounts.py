from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass

from app.config import WEB_TELEGRAM_FILENAME, Settings, TelegramAccountConfig, check_new_account_id
from app.rules.models import TelegramForwardMessage
from app.storage.private_json import write_private_json
from app.telegram_outbound.registry import SentMessageRegistry
from app.telegram_user.client import (
    MessageCallback,
    TelegramLoginRequired,
    TelegramSourceCheck,
    TelegramUserListener,
)
from app.telegram_user.dialog_cache import TelegramDialogInfo
from app.telegram_user.web_login import LoginError, LoginResult, TelegramWebLogin

logger = logging.getLogger(__name__)

_ACCOUNT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


@dataclass(slots=True)
class TelegramAccountStatus:
    id: str
    enabled: bool
    connected: bool
    authorized: bool
    user_id: int | None
    username: str | None
    phone: str | None
    session_path: str
    last_error: str | None = None
    login_required: bool = False
    waiting_for_others: bool = False


class TelegramAccountManager:
    """Owns one Telethon listener per configured Telegram user account."""

    def __init__(
        self,
        settings: Settings,
        on_message: MessageCallback,
        *,
        reconnect_enabled: bool | None = None,
        reconnect_delay_seconds: float | None = None,
        sent_registry: SentMessageRegistry | None = None,
        source_may_match: TelegramSourceCheck | None = None,
    ) -> None:
        self.settings = settings
        self.on_message = on_message
        self.sent_registry = sent_registry
        self.source_may_match = source_may_match
        self.reconnect_enabled = (
            settings.telegram_reconnect_enabled if reconnect_enabled is None else reconnect_enabled
        )
        self.reconnect_delay_seconds = (
            settings.telegram_reconnect_delay_seconds
            if reconnect_delay_seconds is None
            else reconnect_delay_seconds
        )
        self._listeners: dict[str, TelegramUserListener] = {}
        self._logins: dict[str, TelegramWebLogin] = {}
        self._waiting_for_all = False
        self._listeners_changed = asyncio.Event()
        self._watch_tasks: dict[str, asyncio.Task] = {}
        self._last_errors: dict[str, str | None] = {}
        self._stopping = asyncio.Event()
        self._started = False

    @property
    def account_ids(self) -> list[str]:
        return [account.id for account in self.settings.telegram_accounts if account.enabled]

    @property
    def listeners(self) -> list[TelegramUserListener]:
        return list(self._listeners.values())

    def get(self, account_id: str | None = None) -> TelegramUserListener | None:
        if self._waiting_for_all:
            return None
        if account_id:
            return self._listeners.get(account_id)
        if len(self._listeners) == 1:
            return next(iter(self._listeners.values()))
        for candidate in ("default", "main"):
            if candidate in self._listeners:
                return self._listeners[candidate]
        return next(iter(self._listeners.values()), None)

    def is_any_connected(self) -> bool:
        return not self._waiting_for_all and any(
            listener.is_connected for listener in self._listeners.values()
        )

    def list_status(self) -> list[TelegramAccountStatus]:
        statuses: list[TelegramAccountStatus] = []
        for account in self.settings.telegram_accounts:
            listener = self._listeners.get(account.id)
            statuses.append(
                TelegramAccountStatus(
                    id=account.id,
                    enabled=account.enabled,
                    connected=bool(listener and listener.is_connected),
                    authorized=bool(listener and listener.is_authorized),
                    user_id=listener.account_user_id if listener else None,
                    username=listener.account_username if listener else None,
                    phone=account.phone,
                    session_path=str(account.session_path),
                    last_error=self._last_errors.get(account.id),
                    login_required=account.id in self._logins,
                    waiting_for_others=bool(listener and self._waiting_for_all),
                )
            )
        return statuses

    async def start(self) -> None:
        if self._started:
            return
        self._stopping.clear()
        accounts = [account for account in self.settings.telegram_accounts if account.enabled]
        if not accounts:
            if self.settings.mini_app_enabled:
                self._started = True
                return
            raise RuntimeError("No enabled Telegram accounts configured")

        self._waiting_for_all = bool(
            self.settings.mini_app_enabled and self.settings.telegram_require_all_accounts
        )
        errors: list[str] = []
        for account in accounts:
            try:
                await self._start_account(account, start_watch=True)
            except Exception as exc:
                self._last_errors[account.id] = str(exc)
                errors.append(f"{account.id}: {exc}")
                logger.exception("Failed to start Telegram account %s", account.id)
                if self.settings.telegram_require_all_accounts:
                    await self.stop()
                    raise RuntimeError(
                        "Failed to start required Telegram accounts: " + "; ".join(errors)
                    ) from exc

        if not self._listeners and not self._logins:
            raise RuntimeError(
                "No Telegram accounts started successfully: " + ("; ".join(errors) or "unknown")
            )
        self._resume_if_ready()
        if errors:
            logger.warning(
                "Started with partial Telegram accounts. Failures: %s",
                "; ".join(errors),
            )
        self._started = True
        logger.info(
            "Telegram account manager started with %s account(s): %s",
            len(self._listeners),
            ", ".join(sorted(self._listeners)),
        )

    async def stop_receiving(self, *, deadline: float | None = None) -> None:
        self._stopping.set()
        self._listeners_changed.set()
        for login in list(self._logins.values()):
            await login.close()
        self._logins.clear()
        if deadline is None:
            loop = asyncio.get_running_loop()
            deadline = loop.time() + self.settings.forward_drain_timeout_seconds
        watch_tasks = list(self._watch_tasks.values())
        for task in watch_tasks:
            task.cancel()
        for task in watch_tasks:
            try:
                await task
            except asyncio.CancelledError:
                pass
        self._watch_tasks.clear()

        listeners = list(self._listeners.items())
        results = await asyncio.gather(
            *(listener.stop_receiving(deadline=deadline) for _, listener in listeners),
            return_exceptions=True,
        )
        for (account_id, _), result in zip(listeners, results, strict=True):
            if isinstance(result, BaseException):
                logger.error(
                    "Failed to stop receiving for Telegram account %s", account_id, exc_info=result
                )

    async def stop(self) -> None:
        await self.stop_receiving()
        for account_id, listener in list(self._listeners.items()):
            try:
                await listener.stop()
            except Exception:
                logger.exception("Failed to stop Telegram account %s", account_id)
        self._listeners.clear()
        self._started = False
        logger.info("Telegram account manager stopped")

    async def wait_any_disconnected(self) -> None:
        """Block until any started account disconnects while reconnect is disabled."""
        while not self._stopping.is_set():
            self._listeners_changed.clear()
            changed = asyncio.create_task(self._listeners_changed.wait())
            wait_tasks = [
                asyncio.create_task(listener.wait_disconnected(), name=f"tg-disc-{account_id}")
                for account_id, listener in self._listeners.items()
            ]
            try:
                done, _ = await asyncio.wait(
                    [changed, *wait_tasks], return_when=asyncio.FIRST_COMPLETED
                )
            finally:
                for task in [changed, *wait_tasks]:
                    task.cancel()
                await asyncio.gather(changed, *wait_tasks, return_exceptions=True)
            if done == {changed}:
                continue
            for task in done:
                try:
                    task.result()
                except Exception:
                    logger.debug("disconnect wait task failed", exc_info=True)
            if self._stopping.is_set():
                return
            if not self.reconnect_enabled:
                return
            await asyncio.sleep(self.reconnect_delay_seconds)

    async def list_dialogs(
        self,
        *,
        account_id: str | None = None,
        limit: int = 50,
        query: str | None = None,
    ) -> list[TelegramDialogInfo]:
        listener = self._resolve_listener(account_id)
        if listener is None:
            return []
        return await listener.dialogs.list_dialogs(limit=limit, query=query)

    def _resolve_listener(self, account_id: str | None) -> TelegramUserListener | None:
        if account_id:
            listener = self._listeners.get(account_id)
            if listener is None:
                raise KeyError(f"Telegram account not found or not started: {account_id}")
            return listener
        return self.get()

    def _new_listener(self, account: TelegramAccountConfig) -> TelegramUserListener:
        return TelegramUserListener(
            self.settings,
            self._wrap_on_message(account.id),
            account=account,
            sent_registry=self.sent_registry,
            source_may_match=self.source_may_match,
        )

    async def _start_account(
        self,
        account: TelegramAccountConfig,
        *,
        start_watch: bool,
    ) -> None:
        validate_account_id(account.id)
        listener = self._new_listener(account)
        try:
            await listener.start(receive=not self._waiting_for_all)
        except TelegramLoginRequired:
            await listener.stop()
            if not self.settings.mini_app_enabled:
                raise
            self._last_errors[account.id] = None
            self._logins[account.id] = TelegramWebLogin(
                account, lambda: self._new_listener(account), self._activate_login
            )
            logger.info("Waiting for Telegram login in Mini App account=%s", account.id)
            return
        except BaseException:
            await listener.stop()
            raise
        self._register(listener, start_watch=start_watch)

    def _register(self, listener: TelegramUserListener, *, start_watch: bool) -> None:
        account_id = listener.account_id
        self._listeners[account_id] = listener
        self._listeners_changed.set()
        self._last_errors[account_id] = None
        if start_watch and self.reconnect_enabled and account_id not in self._watch_tasks:
            self._watch_tasks[account_id] = asyncio.create_task(
                self._watch_account(account_id), name=f"tg-watch-{account_id}"
            )

    def _resume_if_ready(self) -> None:
        if self._waiting_for_all and len(self._listeners) == len(self.account_ids):
            self._waiting_for_all = False
            for listener in self._listeners.values():
                listener.start_receiving()

    def _activate_login(self, listener: TelegramUserListener) -> None:
        if self._stopping.is_set():
            raise RuntimeError("Telegram account manager is stopping")
        if not self._waiting_for_all:
            listener.start_receiving()
        self._register(listener, start_watch=True)
        del self._logins[listener.account_id]
        self._resume_if_ready()

    def _prepare_new_login(self, name: str) -> TelegramWebLogin:
        try:
            check_new_account_id(name, self._logins)
            account = self.settings.new_telegram_account(name)
        except ValueError as exc:
            raise LoginError("invalid_account", str(exc), 422) from None
        try:
            account.session_path.parent.mkdir(parents=True, exist_ok=True)
        except OSError:
            raise LoginError("session_failed", "请检查会话目录权限。", 500) from None

        def activate(listener: TelegramUserListener) -> None:
            # A cancelled authorization must never block existing listeners on restart.
            if self._stopping.is_set():
                raise RuntimeError("Telegram account manager is stopping")
            path = self.settings.data_dir / WEB_TELEGRAM_FILENAME
            ids = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
            write_private_json(path, [*ids, name])
            self.settings.telegram_accounts.append(account)
            self._activate_login(listener)

        login = TelegramWebLogin(
            account, lambda: self._new_listener(account), activate, new_account=True
        )
        self._logins[name] = login
        return login

    async def login(
        self,
        account_id: str,
        owner: int,
        action: str,
        value: str,
        attempt_id: str | None,
        *,
        create: bool = False,
    ) -> LoginResult:
        if not self._started or self._stopping.is_set() or not self.settings.mini_app_enabled:
            raise LoginError("login_unavailable", "暂时无法登录，请稍后重试。", 503)
        login = self._logins.get(account_id)
        if create and action == "send":
            if self.settings.get_telegram_account(account_id):
                raise LoginError("account_exists", "该账号已存在，请从列表继续登录。", 409)
            if login is None:
                login = self._prepare_new_login(account_id)
        elif not login and account_id not in self.account_ids:
            raise LoginError("account_unavailable", "该账号不存在或未启用。", 404)
        if not login:
            raise LoginError("login_unavailable", "该账号已登录或正在重连。", 409)
        result = await login.submit(owner, action, value, attempt_id)
        if result.step == "cancelled" and account_id not in self.account_ids:
            self._logins.pop(account_id, None)
        return result

    def _wrap_on_message(self, account_id: str) -> MessageCallback:
        async def _callback(message: TelegramForwardMessage) -> None:
            if not message.account_id:
                message.account_id = account_id
            await self.on_message(message)

        return _callback

    async def _watch_account(self, account_id: str) -> None:
        try:
            while not self._stopping.is_set():
                listener = self._listeners.get(account_id)
                if listener is None:
                    account = self.settings.get_telegram_account(account_id)
                    if account is None or not account.enabled:
                        return
                    try:
                        await self._start_account(account, start_watch=False)
                        if account_id in self._logins:
                            return
                        self._resume_if_ready()
                        logger.info("Telegram account %s reconnected", account_id)
                        continue
                    except Exception as exc:
                        self._last_errors[account_id] = str(exc)
                        logger.exception("Failed to reconnect Telegram account %s", account_id)
                        await asyncio.sleep(self.reconnect_delay_seconds)
                        continue

                try:
                    await listener.wait_disconnected()
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("Telegram account %s disconnect wait failed", account_id)

                if self._stopping.is_set() or not self.reconnect_enabled:
                    return

                logger.warning(
                    "Telegram account %s disconnected; reconnecting in %.1fs",
                    account_id,
                    self.reconnect_delay_seconds,
                )
                old = self._listeners.pop(account_id, None)
                if old is not None:
                    try:
                        await old.stop()
                    except Exception:
                        logger.exception(
                            "Failed to cleanup disconnected Telegram account %s",
                            account_id,
                        )
                await asyncio.sleep(self.reconnect_delay_seconds)
        finally:
            self._watch_tasks.pop(account_id, None)


def validate_account_id(account_id: str) -> str:
    value = account_id.strip()
    if not _ACCOUNT_ID_RE.fullmatch(value):
        raise ValueError(
            f"Telegram account id must match [A-Za-z0-9][A-Za-z0-9_-]{{0,63}}, got: {account_id!r}"
        )
    return value


def resolve_account_ids(
    accounts: Sequence[TelegramAccountConfig],
    selected: str | None,
) -> list[str]:
    if selected in (None, "", "all"):
        return [account.id for account in accounts]
    account_id = validate_account_id(selected)
    ids = {account.id for account in accounts}
    if account_id not in ids:
        raise KeyError(f"Unknown Telegram account id: {account_id}")
    return [account_id]
