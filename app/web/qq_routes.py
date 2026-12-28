from __future__ import annotations

import asyncio
import re
from collections.abc import Callable

from botpy.robot import Token
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from starlette.background import BackgroundTask

from app.channels.accounts import ChannelAccounts
from app.config import Settings
from app.qq_official.config import QQBotConfig
from app.qq_official.sender import QQOfficialSender
from app.web.errors import api_error
from app.web.schemas import ChannelEnabledRequest


def create_qq_router(
    settings: Settings,
    require_admin_session,
    restart_callback: Callable | None,
    config_lock: asyncio.Lock,
    sender: QQOfficialSender | None,
    channels: ChannelAccounts | None,
) -> APIRouter:
    router = APIRouter(prefix="/api/qq", dependencies=[Depends(require_admin_session)])
    restarting = False

    def resolve(account: str) -> QQOfficialSender | None:
        if account == "default":
            return sender
        if channels and account in channels.qq:
            return channels.qq[account]
        raise api_error(404, "unknown_qq", "找不到该 QQ 机器人。")

    def can_disable(account: str) -> bool:
        return (
            settings.telegram_enabled
            or settings.weixin_enabled
            or (account != "default" and settings.qq_enabled)
            or bool(channels and channels.enabled_except(qq=account))
        )

    def check_appid(config: QQBotConfig, account: str | None = None) -> None:
        ids = {"default": settings.qq_bot_appid}
        if channels:
            ids.update({k: s.settings.qq_bot_appid for k, s in channels.qq.items()})
        if config.qq_bot_appid and any(
            config.qq_bot_appid == v and k != account for k, v in ids.items()
        ):
            raise api_error(409, "duplicate_qq", "该 AppID 已配置，请直接编辑已有机器人。")

    async def read_config(request: Request, current: Settings | None) -> QQBotConfig:
        # Default request validation would repeat rejected secrets in the response.
        try:
            config = QQBotConfig.model_validate_json(await request.body())
        except ValueError:
            raise api_error(422, "invalid_qq_config", "请检查 QQ 机器人配置格式。") from None
        config.qq_bot_appid = config.qq_bot_appid.strip()
        config.qq_bot_secret = config.qq_bot_secret.strip()
        if config.qq_bot_appid and not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", config.qq_bot_appid):
            raise api_error(422, "invalid_appid", "请检查 AppID，不能包含空格或特殊符号。")
        if (
            current is not None
            and not config.qq_bot_secret
            and config.qq_bot_appid == current.qq_bot_appid
        ):
            config.qq_bot_secret = current.qq_bot_secret
        if config.qq_enabled or config.qq_bot_secret:
            if not config.qq_bot_appid or not config.qq_bot_secret:
                raise api_error(422, "missing_credentials", "请填写匹配的 AppID 和 AppSecret。")
        if len(config.qq_bot_secret) > 512 or any(c.isspace() for c in config.qq_bot_secret):
            raise api_error(422, "invalid_secret", "请检查 AppSecret 的长度和空格。")
        return config

    @router.post("/check")
    async def check(request: Request, account: str = "default", create: bool = False):
        current = (
            None if create else (settings if account == "default" else resolve(account).settings)
        )
        config = await read_config(request, current)
        if not config.qq_bot_appid or not config.qq_bot_secret:
            raise api_error(422, "missing_credentials", "请填写 AppID 和 AppSecret。")
        try:
            await Token(config.qq_bot_appid, config.qq_bot_secret).check_token()
        except RuntimeError:
            raise api_error(400, "qq_auth_failed", "QQ 拒绝了凭据，请核对 AppID 和密钥。") from None
        except Exception:
            raise api_error(502, "qq_unavailable", "暂时无法验证，请检查 QQ 网络连接。") from None
        return {"verified": True}

    @router.post("/accounts", status_code=201)
    async def add(request: Request, account: str):
        config = await read_config(request, None)
        if not config.qq_bot_appid or not config.qq_bot_secret:
            raise api_error(422, "missing_credentials", "请填写 AppID 和 AppSecret。")
        if channels is None:
            raise api_error(503, "qq_unavailable", "当前服务未加载账号管理。")
        async with config_lock:
            if restarting:
                raise api_error(409, "qq_saving", "配置正在生效，请稍后重试。")
            check_appid(config)
            try:
                await channels.add_qq(account, config)
            except ValueError as exc:
                raise api_error(422, "invalid_account", str(exc)) from None
            except OSError:
                raise api_error(500, "qq_save_failed", "保存失败，请检查数据目录权限。") from None
        return {"saved": True, "automatic_restart": False}

    @router.patch("/enabled")
    async def set_enabled(
        payload: ChannelEnabledRequest, account: str = "default"
    ) -> dict[str, bool]:
        selected = resolve(account)
        if selected is None:
            raise api_error(503, "qq_unavailable", "当前服务未加载 QQ 机器人。")
        current = settings if account == "default" else selected.settings
        async with config_lock:
            if restarting:
                raise api_error(409, "qq_saving", "配置正在生效，请稍后重试。")
            if payload.enabled and not current.qq_configured:
                raise api_error(422, "missing_credentials", "请先配置 AppID 和 AppSecret。")
            if not payload.enabled and not can_disable(account):
                raise api_error(422, "last_channel", "请保留至少一个启用的消息通道。")
            try:
                applied = await selected.set_enabled(payload.enabled)
            except OSError:
                raise api_error(500, "qq_save_failed", "保存失败，请检查数据目录权限。") from None
            if not applied:
                raise api_error(409, "qq_busy", "QQ 正在发送消息，请在发送完成后再停用。")
            return {"enabled": current.qq_enabled}

    @router.post("/config", status_code=202)
    async def save(request: Request, account: str = "default"):
        nonlocal restarting
        current = settings if account == "default" else resolve(account).settings
        config = await read_config(request, current)
        if config_lock.locked() or restarting:
            raise api_error(409, "qq_saving", "配置正在生效，请稍后重试。")
        async with config_lock:
            check_appid(config, account)
            if not config.qq_enabled and not can_disable(account):
                raise api_error(422, "last_channel", "请保留至少一个启用的消息通道。")
            try:
                await asyncio.to_thread(config.save, current.data_dir)
            except OSError:
                raise api_error(500, "qq_save_failed", "保存失败，请检查数据目录权限。") from None
            restarting = restart_callback is not None
        return JSONResponse(
            status_code=202,
            content={"saved": True, "automatic_restart": restarting},
            headers={"Cache-Control": "no-store"},
            background=BackgroundTask(restart_callback) if restart_callback else None,
        )

    return router
