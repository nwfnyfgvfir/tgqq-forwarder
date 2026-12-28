from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from starlette.background import BackgroundTask

from app.channels.accounts import ChannelAccounts
from app.config import Settings
from app.panel_settings import PANEL_FILENAME, describe, read_panel, validate_changes
from app.storage.private_json import write_private_json
from app.web.errors import api_error


def create_settings_router(
    settings: Settings,
    require_admin_session,
    restart_callback: Callable | None,
    config_lock: asyncio.Lock,
    channels: ChannelAccounts | None,
) -> APIRouter:
    router = APIRouter(prefix="/api/system/settings", dependencies=[Depends(require_admin_session)])
    headers = {"Cache-Control": "no-store"}
    restarting = False

    @router.get("")
    async def get_settings():
        return JSONResponse(
            {"sections": describe(settings), "automatic_restart": restart_callback is not None},
            headers=headers,
        )

    @router.patch("")
    async def update_settings(request: Request):
        nonlocal restarting
        # Body validation must not include submitted tokens in FastAPI error responses.
        try:
            changes = await request.json()
        except (ValueError, UnicodeError):
            raise api_error(422, "invalid_settings", "请检查运行配置的格式。") from None
        async with config_lock:
            if restarting:
                raise api_error(409, "settings_busy", "配置正在生效，请稍后重试。")
            try:
                updated = validate_changes(settings, changes)
            except ValueError as exc:
                raise api_error(422, "invalid_settings", str(exc)) from None
            if "telegram_api_id" in updated or "telegram_api_hash" in updated:
                updated.setdefault("telegram_enabled", settings.telegram_enabled)
            if not (
                updated.get("telegram_enabled", settings.telegram_enabled)
                or settings.qq_enabled
                or settings.weixin_enabled
                or (channels and channels.enabled_except())
            ):
                raise api_error(422, "last_channel", "请保留至少一个启用的消息通道。")
            try:
                values = read_panel(settings.data_dir)
                values.update(updated)
                await asyncio.to_thread(
                    write_private_json, settings.data_dir / PANEL_FILENAME, values
                )
            except (RuntimeError, OSError):
                raise api_error(500, "settings_save_failed", "保存失败，请检查数据目录。") from None
            restarting = restart_callback is not None
        return JSONResponse(
            {"saved": True, "automatic_restart": restarting},
            status_code=202,
            headers=headers,
            background=BackgroundTask(restart_callback) if restart_callback else None,
        )

    return router
