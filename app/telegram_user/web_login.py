from __future__ import annotations

import asyncio
import logging
import math
import re
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Literal

from telethon import errors

from app.config import TelegramAccountConfig
from app.telegram_user.client import TelegramUserListener

logger = logging.getLogger(__name__)

LOGIN_SECONDS = 300
RESEND_SECONDS = 60


class LoginError(Exception):
    def __init__(self, code: str, message: str, status: int = 400) -> None:
        self.code = code
        self.status = status
        super().__init__(message)


@dataclass(slots=True)
class LoginResult:
    step: Literal["code", "password", "authorized", "cancelled"]
    attempt_id: str | None = None
    resend_after: int = 0


@dataclass(slots=True, repr=False)
class _Attempt:
    owner: int
    listener: TelegramUserListener
    phone: str
    code_hash: str
    id: str = field(default_factory=lambda: secrets.token_urlsafe(24))
    step: Literal["code", "password"] = "code"
    deadline: float = field(default_factory=lambda: time.monotonic() + LOGIN_SECONDS)


class TelegramWebLogin:
    """Own a single short-lived authorization flow for an inactive account."""

    def __init__(
        self,
        account: TelegramAccountConfig,
        create_listener: Callable[[], TelegramUserListener],
        activate: Callable[[TelegramUserListener], None],
        *,
        new_account: bool = False,
    ) -> None:
        self.account = account
        self._create_listener = create_listener
        self._activate = activate
        self._new_account = new_account
        self._attempt: _Attempt | None = None
        self._expiry: asyncio.Task | None = None
        self._next_send = 0.0
        self._lock = asyncio.Lock()

    async def close(self) -> None:
        async with self._lock:
            await self._clear()

    async def _expire(self, attempt: _Attempt) -> None:
        await asyncio.sleep(max(0, attempt.deadline - time.monotonic()))
        async with self._lock:
            if self._attempt is attempt:
                await self._clear()

    async def _clear(self) -> None:
        if self._expiry and self._expiry is not asyncio.current_task():
            self._expiry.cancel()
        self._expiry = None
        attempt, self._attempt = self._attempt, None
        if attempt:
            await attempt.listener.stop()

    async def submit(
        self, owner: int, action: str, value: str, attempt_id: str | None
    ) -> LoginResult:
        if self._lock.locked():
            raise LoginError("login_busy", "该账号正在处理登录请求，请稍候。", 409)
        async with self._lock:
            try:
                async with asyncio.timeout(35):
                    if self._attempt and time.monotonic() >= self._attempt.deadline:
                        await self._clear()
                    if action == "send":
                        return await self._send(owner, value)
                    attempt = self._attempt
                    if not attempt or attempt.owner != owner or attempt.id != attempt_id:
                        raise LoginError("login_expired", "本次登录已失效，请重新登录。", 409)
                    if action == "cancel":
                        await self._clear()
                        return LoginResult("cancelled")
                    if action == "resend" and attempt.step == "code":
                        return await self._request_code(owner, attempt.listener, attempt.phone)
                    if action != attempt.step:
                        raise LoginError("login_step", "请按当前登录步骤操作。", 409)
                    return await self._verify(attempt, value)
            except LoginError:
                raise
            except errors.PhoneCodeInvalidError:
                raise LoginError("invalid_code", "验证码不正确，请重新输入。") from None
            except errors.PasswordHashInvalidError:
                raise LoginError("invalid_password", "两步验证密码不正确，请重试。") from None
            except (errors.PhoneCodeExpiredError, errors.PhoneCodeHashEmptyError):
                await self._clear()
                raise LoginError("login_expired", "验证码已过期，请重新获取。", 409) from None
            except errors.PhoneNumberInvalidError:
                raise LoginError("invalid_phone", "请检查手机号和国家或地区代码。") from None
            except errors.FloodWaitError as exc:
                self._next_send = max(self._next_send, time.monotonic() + exc.seconds)
                raise LoginError("login_limit", f"请在 {exc.seconds} 秒后重试。", 429) from None
            except Exception as exc:
                # Telegram exceptions can include request data. Never echo or log it.
                logger.warning(
                    "Login failed account=%s type=%s", self.account.id, type(exc).__name__
                )
                await self._clear()
                raise LoginError(
                    "login_failed", "无法完成登录，请检查 Telegram 连接和账号配置后重试。", 502
                ) from None

    async def _send(self, owner: int, value: str) -> LoginResult:
        if self._attempt and self._attempt.owner != owner:
            raise LoginError("login_busy", "另一位管理员正在登录此账号，请稍后重试。", 409)
        phone = re.sub(r"[\s()-]", "", self.account.phone or value)
        if not re.fullmatch(r"\+?[1-9][0-9]{5,14}", phone):
            raise LoginError("invalid_phone", "请填写含国家或地区代码的完整手机号。")
        if self._attempt and phone == self._attempt.phone:
            # The admin may have closed the Mini App to read the Telegram code.
            return LoginResult(self._attempt.step, self._attempt.id, self._remaining())
        self._check_limit()
        await self._clear()
        listener = self._create_listener()
        client = listener.client
        try:
            await client.connect()
            if await client.is_user_authorized():
                # A cancelled sign-up can leave an unauthorised SQLite file. Never attach
                # a pre-existing, authorised session when adding a new account.
                if self._new_account:
                    raise LoginError("session_exists", "该名称已有登录会话，请换一个名称。", 409)
                return await self._finish(listener)
            return await self._request_code(owner, listener, phone)
        except BaseException:
            await listener.stop()
            raise

    def _remaining(self) -> int:
        return max(0, math.ceil(self._next_send - time.monotonic()))

    def _check_limit(self) -> None:
        if wait := self._remaining():
            raise LoginError("login_limit", f"请在 {wait} 秒后重新获取验证码。", 429)

    async def _request_code(
        self, owner: int, listener: TelegramUserListener, phone: str
    ) -> LoginResult:
        self._check_limit()
        self._next_send = time.monotonic() + RESEND_SECONDS
        sent = await listener.client.send_code_request(phone)
        if self._expiry:
            self._expiry.cancel()
        attempt = _Attempt(owner, listener, phone, sent.phone_code_hash)
        self._attempt = attempt
        self._expiry = asyncio.create_task(self._expire(attempt))
        return LoginResult("code", attempt.id, self._remaining())

    async def _verify(self, attempt: _Attempt, value: str) -> LoginResult:
        client = attempt.listener.client
        if attempt.step == "code":
            if not re.fullmatch("[0-9]{4,8}", value):
                raise LoginError("invalid_code", "请输入收到的数字验证码。")
            try:
                await client.sign_in(
                    phone=attempt.phone, code=value, phone_code_hash=attempt.code_hash
                )
            except errors.SessionPasswordNeededError:
                attempt.step = "password"
                return LoginResult("password", attempt.id)
        else:
            if not value:
                raise LoginError("invalid_password", "请输入两步验证密码。")
            await client.sign_in(password=value)
        return await self._finish(attempt.listener)

    async def _finish(self, listener: TelegramUserListener) -> LoginResult:
        # Hand off the same client and SQLite session to the normal reconnect loop.
        await listener.start(receive=False)
        self._activate(listener)
        self._attempt = None
        await self._clear()
        return LoginResult("authorized")
