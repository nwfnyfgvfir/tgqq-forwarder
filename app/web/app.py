from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, Header, Query, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from app.backup import FullBackupService
from app.config import Settings
from app.platforms import SOURCE_PLATFORMS, TARGET_PLATFORMS, TELEGRAM_TARGET_TYPES, Platform
from app.qq_official.client import QQTargetInfo
from app.rss.errors import RssError
from app.rss.service import RssService
from app.rss.worker import RssWorker
from app.rules.keywords import detect_keyword_matches, keywords_from_text_include_regex
from app.rules.models import TelegramForwardMessage, TelegramLink
from app.rules.service import ForwardRuleService
from app.storage.models import ForwardStatus, QQTargetType
from app.telegram_user.accounts import TelegramAccountManager
from app.web.auth import MiniAppAuthError, MiniAppSession, validate_init_data
from app.web.backup_routes import create_backup_router
from app.web.errors import api_error, auth_http_exception
from app.web.rss_routes import create_rss_router, rss_error_response
from app.web.schemas import (
    DialogResponse,
    ForwardLogResponse,
    MeResponse,
    MiniAppUserResponse,
    OptionsResponse,
    PauseRequest,
    PauseResponse,
    QQTargetResponse,
    RuleCreateRequest,
    RuleCreateResponse,
    RuleDuplicateRequest,
    RuleEnabledRequest,
    RulePreviewRequest,
    RulePreviewResponse,
    RuleResponse,
    RuleUpdateRequest,
    StatusResponse,
    TelegramAccountStatusResponse,
    WeixinContactResponse,
    WeixinLoginResponse,
    WeixinStatusResponse,
)
from app.weixin.models import WeixinError
from app.weixin.service import WeixinService

STATIC_DIR = Path(__file__).with_name("static")
TEMPLATE_VARIABLES = [
    "message_id",
    "chat_id",
    "chat_title",
    "chat_type",
    "source_title",
    "source_title_md",
    "account_id",
    "account_user_id",
    "account_username",
    "sender_id",
    "sender_username",
    "sender_name",
    "sender_name_md",
    "sender_is_bot",
    "text",
    "media_type",
    "media_note",
    "links_note",
    "plain_links_note",
    "keywords_note",
    "footer_note",
    "raw_url",
]
MEDIA_TYPES = ["text", "photo", "video", "voice", "audio", "document", "animation", "sticker"]
# Starlette 1.x renamed UNPROCESSABLE_ENTITY -> UNPROCESSABLE_CONTENT.
HTTP_422 = getattr(status, "HTTP_422_UNPROCESSABLE_CONTENT", None)
if HTTP_422 is None:
    HTTP_422 = status.HTTP_422_UNPROCESSABLE_ENTITY
NO_CACHE_HEADERS = {
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
}


class NoCacheStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope) -> Response:
        response = await super().get_response(path, scope)
        response.headers.update(NO_CACHE_HEADERS)
        return response


def _read_build_version(path: Path) -> str | None:
    try:
        version = path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        return None
    return version if re.fullmatch(r"v[0-9][\w.+-]{0,126}", version) else None


def create_mini_app(
    *,
    settings: Settings,
    service: ForwardRuleService,
    account_manager_getter: Callable[[], TelegramAccountManager | None],
    qq_status_getter: Callable[[], str],
    qq_targets_getter: Callable[[], list[QQTargetInfo]],
    queue_status_getter: Callable[[], dict[str, object]],
    rss_service: RssService | None = None,
    rss_worker: RssWorker | None = None,
    weixin_service: WeixinService | None = None,
    restart_callback: Callable | None = None,
) -> FastAPI:
    app = FastAPI(title="TGQQ Forwarder Mini App", docs_url=None, redoc_url=None)
    build_version = _read_build_version(Path(__file__).with_name("BUILD_VERSION"))
    if settings.mini_app_allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.mini_app_allowed_origins,
            allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
            allow_headers=["X-Telegram-Init-Data", "Content-Type"],
        )

    async def require_admin_session(
        init_data: str | None = Header(default=None, alias="X-Telegram-Init-Data"),
    ) -> MiniAppSession:
        try:
            return validate_init_data(init_data or "", settings)
        except MiniAppAuthError as exc:
            raise auth_http_exception(exc) from exc

    rss_service = rss_service or RssService(service.db, settings)
    app.include_router(
        create_backup_router(
            FullBackupService(settings),
            require_admin_session,
            restart_callback,
        )
    )
    app.add_exception_handler(RssError, rss_error_response)
    app.include_router(
        create_rss_router(
            rss_service,
            rss_worker,
            require_admin_session,
            service,
            account_manager_getter,
        )
    )

    @app.get("/healthz")
    async def healthz() -> dict[str, bool]:
        return {"ok": True}

    @app.get("/api/me", response_model=MeResponse)
    async def me(session: MiniAppSession = Depends(require_admin_session)) -> MeResponse:
        return MeResponse(
            user=MiniAppUserResponse(
                id=session.user.id,
                first_name=session.user.first_name,
                last_name=session.user.last_name,
                username=session.user.username,
                display_name=session.user.display_name,
            ),
            auth_date=session.auth_date,
        )

    @app.get("/api/status", response_model=StatusResponse)
    async def app_status(
        session: MiniAppSession = Depends(require_admin_session),
    ) -> StatusResponse:
        _ = session
        manager = account_manager_getter()
        account_statuses = manager.list_status() if manager else []
        total_rules, enabled_rules, total_logs = await service.counts()
        queue_status = queue_status_getter()
        return StatusResponse(
            build_version=build_version,
            telegram_connected=bool(manager and manager.is_any_connected()),
            telegram_accounts=[
                TelegramAccountStatusResponse.from_status(item) for item in account_statuses
            ],
            qq_status=qq_status_getter(),
            qq_enabled=settings.qq_enabled,
            telegram_enabled=settings.telegram_enabled,
            weixin=(
                WeixinStatusResponse.from_status(weixin_service.status())
                if weixin_service is not None
                else None
            ),
            forwarding_paused=await service.is_paused(),
            total_rules=total_rules,
            enabled_rules=enabled_rules,
            total_logs=total_logs,
            queue_size=int(queue_status.get("queue_size", 0) or 0),
            queue_max_size=int(
                queue_status.get(
                    "queue_max_size",
                    settings.forward_queue_size,
                )
                or settings.forward_queue_size
            ),
            queue_dropped_total=int(queue_status.get("queue_dropped_total", 0) or 0),
            forward_consumer_alive=bool(queue_status.get("forward_consumer_alive", True)),
            forward_consumer_restarts=int(queue_status.get("forward_consumer_restarts", 0) or 0),
            mini_app_enabled=settings.mini_app_enabled,
            mini_app_public_url=settings.mini_app_public_url,
            telegram_dedupe_cross_account=settings.telegram_dedupe_cross_account,
        )

    @app.patch("/api/settings/paused", response_model=PauseResponse)
    async def set_paused(
        payload: PauseRequest,
        session: MiniAppSession = Depends(require_admin_session),
    ) -> PauseResponse:
        _ = session
        await service.set_paused(payload.paused)
        return PauseResponse(paused=payload.paused)

    @app.get("/api/dialogs", response_model=list[DialogResponse])
    async def dialogs(
        session: MiniAppSession = Depends(require_admin_session),
        account: str | None = None,
        query: str | None = None,
        limit: Annotated[int, Query(ge=1, le=200)] = 80,
    ) -> list[DialogResponse]:
        _ = session
        manager = account_manager_getter()
        if manager is None:
            raise api_error(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "telegram_listener_not_ready",
                "Telegram 用户监听器尚未就绪",
            )
        account_id = account.strip() if account else None
        if account_id == "":
            account_id = None
        try:
            items = await manager.list_dialogs(account_id=account_id, limit=limit, query=query)
        except KeyError as exc:
            raise api_error(
                status.HTTP_404_NOT_FOUND,
                "telegram_account_not_found",
                str(exc),
            ) from exc
        resolved_account = account_id
        if resolved_account is None:
            listener = manager.get()
            resolved_account = listener.account_id if listener else None
        return [
            DialogResponse(
                id=item.id,
                name=item.name,
                type=item.type,
                account_id=resolved_account,
            )
            for item in items
        ]

    @app.get("/api/qq-targets", response_model=list[QQTargetResponse])
    async def qq_targets(
        session: MiniAppSession = Depends(require_admin_session),
    ) -> list[QQTargetResponse]:
        _ = session
        return [QQTargetResponse.from_target(target) for target in qq_targets_getter()]

    def _require_weixin() -> WeixinService:
        if weixin_service is None or not weixin_service.enabled:
            raise api_error(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "weixin_disabled",
                "微信通道未启用，请设置 WEIXIN_ENABLED=true 并重启",
            )
        return weixin_service

    @app.get("/api/weixin/status", response_model=WeixinStatusResponse)
    async def weixin_status(
        session: MiniAppSession = Depends(require_admin_session),
    ) -> WeixinStatusResponse:
        _ = session
        return WeixinStatusResponse.from_status(_require_weixin().status())

    @app.get("/api/weixin/contacts", response_model=list[WeixinContactResponse])
    async def weixin_contacts(
        session: MiniAppSession = Depends(require_admin_session),
    ) -> list[WeixinContactResponse]:
        _ = session
        return [
            WeixinContactResponse.from_contact(contact)
            for contact in _require_weixin().list_contacts()
        ]

    @app.post("/api/weixin/login", response_model=WeixinLoginResponse)
    async def weixin_login(
        session: MiniAppSession = Depends(require_admin_session),
        force: bool = False,
    ) -> WeixinLoginResponse:
        _ = session
        service_ = _require_weixin()
        try:
            login = await service_.begin_login(force=force)
        except WeixinError as exc:
            raise api_error(
                status.HTTP_502_BAD_GATEWAY,
                "weixin_login_failed",
                str(exc),
            ) from exc
        return WeixinLoginResponse.from_login(login)

    @app.get("/api/weixin/login", response_model=WeixinLoginResponse)
    async def weixin_login_status(
        session: MiniAppSession = Depends(require_admin_session),
    ) -> WeixinLoginResponse:
        _ = session
        # 轮询由后台长轮询循环负责，这里只读快照，避免重复 hold 同一个二维码。
        return WeixinLoginResponse.from_login(_require_weixin().login_status())

    @app.post("/api/weixin/logout")
    async def weixin_logout(
        session: MiniAppSession = Depends(require_admin_session),
    ) -> dict[str, bool]:
        _ = session
        await _require_weixin().logout()
        return {"logged_out": True}

    @app.get("/api/rules", response_model=list[RuleResponse])
    async def rules(
        session: MiniAppSession = Depends(require_admin_session),
        enabled_only: bool = False,
        limit: Annotated[int | None, Query(ge=1, le=500)] = None,
    ) -> list[RuleResponse]:
        _ = session
        rows = await service.list_rules(enabled_only=enabled_only, limit=limit)
        grouped = await service.targets_by_rule(rows)
        return [RuleResponse.from_rule(row, grouped.get(int(row.id or 0))) for row in rows]

    @app.post("/api/rules", response_model=RuleCreateResponse, status_code=status.HTTP_201_CREATED)
    async def create_rule(
        payload: RuleCreateRequest,
        session: MiniAppSession = Depends(require_admin_session),
    ) -> RuleCreateResponse:
        _ = session
        _validate_source_account(payload.source_account_id, payload.source_platform)
        result = await service.create_or_merge_rule(payload.to_rule(), payload.to_targets())
        return RuleCreateResponse(
            rule=RuleResponse.from_rule(
                result.rule, await service.target_rows(int(result.rule.id or 0))
            ),
            created=result.created,
            updated=result.updated,
            keywords=result.keywords,
            removed_duplicate_count=result.removed_duplicate_count,
        )

    @app.post("/api/rules/preview", response_model=RulePreviewResponse)
    async def preview_rule(
        payload: RulePreviewRequest,
        session: MiniAppSession = Depends(require_admin_session),
    ) -> RulePreviewResponse:
        _ = session
        rule = payload.rule.to_rule()
        warnings: list[str] = []
        if not rule.enabled:
            rule.enabled = True
            warnings.append("规则当前设置为禁用；预览按启用状态计算匹配结果。")
        try:
            _compile_rule_regexes(rule.text_include_regex, rule.text_exclude_regex)
        except re.error as exc:
            warnings.append(f"正则表达式无效：{exc}")
        message_fields = payload.message.model_fields_set
        preview_account_id = (
            rule.source_account_id
            if "account_id" not in message_fields and rule.source_account_id is not None
            else payload.message.account_id
        )
        preview_chat_id = (
            rule.source_chat_id
            if "chat_id" not in message_fields and rule.source_chat_id is not None
            else payload.message.chat_id
        )
        preview_chat_type = (
            rule.source_chat_type
            if "chat_type" not in message_fields and rule.source_chat_type
            else payload.message.chat_type
        )
        preview_sender_id = (
            rule.source_sender_id
            if "sender_id" not in message_fields and rule.source_sender_id is not None
            else payload.message.sender_id
        )
        preview_sender_is_bot = (
            rule.source_sender_is_bot
            if "sender_is_bot" not in message_fields and rule.source_sender_is_bot is not None
            else payload.message.sender_is_bot
        )
        preview_platform = (
            payload.message.source_platform
            if "source_platform" in message_fields
            else (rule.source_platform or payload.message.source_platform)
        )
        message = TelegramForwardMessage(
            message_id=1,
            chat_id=preview_chat_id,
            chat_title=payload.message.chat_title,
            chat_type=preview_chat_type,
            sender_id=preview_sender_id,
            sender_username=payload.message.sender_username,
            sender_display_name=payload.message.sender_display_name,
            sender_is_bot=preview_sender_is_bot,
            text=payload.message.text,
            media_type=payload.message.media_type,
            media_path=None,
            date=None,
            account_id=preview_account_id,
            source_platform=preview_platform,
            links=[
                TelegramLink(
                    text=str(item.get("text") or item.get("url") or ""),
                    url=str(item.get("url") or ""),
                    source=str(item.get("source") or "manual"),
                )
                for item in payload.message.links
                if item.get("url")
            ],
        )
        matches = service.matcher.matches(rule, message)
        rendered = service.formatter.format(rule, message)
        detected_keywords = detect_keyword_matches(
            payload.message.text,
            keywords_from_text_include_regex(rule.text_include_regex),
        )
        return RulePreviewResponse(
            matches=matches,
            rendered_text=rendered,
            detected_keywords=detected_keywords,
            warnings=warnings,
        )

    @app.get("/api/rules/{rule_id}", response_model=RuleResponse)
    async def get_rule(
        rule_id: int,
        session: MiniAppSession = Depends(require_admin_session),
    ) -> RuleResponse:
        _ = session
        rule = await service.get_rule(rule_id)
        if rule is None:
            raise api_error(status.HTTP_404_NOT_FOUND, "rule_not_found", "规则不存在")
        return RuleResponse.from_rule(rule, await service.target_rows(rule_id))

    @app.patch("/api/rules/{rule_id}", response_model=RuleResponse)
    async def update_rule(
        rule_id: int,
        payload: RuleUpdateRequest,
        session: MiniAppSession = Depends(require_admin_session),
    ) -> RuleResponse:
        _ = session
        _validate_source_account(payload.source_account_id, payload.source_platform)
        rule = await service.update_rule(rule_id, payload.to_rule_values(), payload.to_targets())
        if rule is None:
            raise api_error(status.HTTP_404_NOT_FOUND, "rule_not_found", "规则不存在")
        return RuleResponse.from_rule(rule, await service.target_rows(rule_id))

    @app.post("/api/rules/{rule_id}/duplicate", response_model=RuleResponse)
    async def duplicate_rule(
        rule_id: int,
        payload: RuleDuplicateRequest,
        session: MiniAppSession = Depends(require_admin_session),
    ) -> RuleResponse:
        _ = session
        rule = await service.duplicate_rule(rule_id, name=payload.name, enabled=payload.enabled)
        if rule is None:
            raise api_error(status.HTTP_404_NOT_FOUND, "rule_not_found", "规则不存在")
        return RuleResponse.from_rule(rule, await service.target_rows(int(rule.id or 0)))

    @app.patch("/api/rules/{rule_id}/enabled", response_model=RuleResponse)
    async def set_rule_enabled(
        rule_id: int,
        payload: RuleEnabledRequest,
        session: MiniAppSession = Depends(require_admin_session),
    ) -> RuleResponse:
        _ = session
        changed = await service.set_rule_enabled(rule_id, payload.enabled)
        if not changed:
            raise api_error(status.HTTP_404_NOT_FOUND, "rule_not_found", "规则不存在")
        rule = await service.get_rule(rule_id)
        if rule is None:
            raise api_error(status.HTTP_404_NOT_FOUND, "rule_not_found", "规则不存在")
        return RuleResponse.from_rule(rule, await service.target_rows(rule_id))

    @app.delete("/api/rules/{rule_id}")
    async def delete_rule(
        rule_id: int,
        session: MiniAppSession = Depends(require_admin_session),
    ) -> dict[str, bool]:
        _ = session
        deleted = await service.delete_rule(rule_id)
        if not deleted:
            raise api_error(status.HTTP_404_NOT_FOUND, "rule_not_found", "规则不存在")
        return {"deleted": True}

    @app.get("/api/logs", response_model=list[ForwardLogResponse])
    async def logs(
        session: MiniAppSession = Depends(require_admin_session),
        status_filter: str | None = Query(default=None, alias="status"),
        limit: Annotated[int, Query(ge=1, le=100)] = 50,
    ) -> list[ForwardLogResponse]:
        _ = session
        if status_filter == "":
            status_filter = None
        valid_statuses = {item.value for item in ForwardStatus}
        if status_filter is not None and status_filter not in valid_statuses:
            raise api_error(
                HTTP_422,
                "invalid_status",
                "日志状态无效",
            )
        rows = await service.recent_logs(limit=limit, status=status_filter)
        return [ForwardLogResponse.from_log(row) for row in rows]

    @app.get("/api/options", response_model=OptionsResponse)
    async def options(
        session: MiniAppSession = Depends(require_admin_session),
    ) -> OptionsResponse:
        _ = session
        weixin_status_snapshot = (
            WeixinStatusResponse.from_status(weixin_service.status())
            if weixin_service is not None
            else None
        )
        return OptionsResponse(
            qq_target_types=[item.value for item in QQTargetType] + ["friend"],
            chat_types=["private", "group", "channel", "unknown"],
            media_types=MEDIA_TYPES,
            template_variables=TEMPLATE_VARIABLES,
            telegram_account_ids=[account.id for account in settings.telegram_accounts],
            source_platforms=list(SOURCE_PLATFORMS),
            target_platforms=list(TARGET_PLATFORMS),
            telegram_target_types=list(TELEGRAM_TARGET_TYPES),
            telegram_bot_configured=bool(
                settings.telegram_send_bot_token
                or settings.rss_bot_token
                or settings.tg_admin_bot_token
            ),
            weixin_enabled=bool(weixin_service and weixin_service.enabled),
            weixin_account_id=settings.weixin_account_id if weixin_service else None,
            weixin_logged_in=bool(weixin_status_snapshot and weixin_status_snapshot.logged_in),
            weixin_contacts=[
                WeixinContactResponse.from_contact(contact)
                for contact in (weixin_service.list_contacts() if weixin_service else [])
            ],
        )

    def _validate_source_account(account_id: str | None, platform: str | None = None) -> None:
        if account_id is None:
            return
        known = set()
        if platform in (None, Platform.TELEGRAM.value):
            known |= {account.id for account in settings.telegram_accounts}
        if platform in (None, Platform.WEIXIN.value) and settings.weixin_enabled:
            known.add(settings.weixin_account_id)
        if account_id not in known:
            raise api_error(
                HTTP_422,
                "invalid_source_account_id",
                f"未知来源账号：{account_id}",
            )

    if STATIC_DIR.exists():
        app.mount("/static", NoCacheStaticFiles(directory=STATIC_DIR), name="static")

        @app.get("/", include_in_schema=False)
        async def index() -> FileResponse:
            return FileResponse(STATIC_DIR / "index.html", headers=NO_CACHE_HEADERS)

    return app


def _compile_rule_regexes(include_regex: str | None, exclude_regex: str | None) -> None:
    if include_regex:
        re.compile(include_regex)
    if exclude_regex:
        re.compile(exclude_regex)
