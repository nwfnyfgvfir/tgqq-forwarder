from __future__ import annotations

import asyncio
import base64
import logging
import random
import time
from pathlib import Path
from typing import Any

import aiofiles
import botpy
import botpy.errors
import httpx
from botpy.http import Route
from botpy.types import message as qq_message
from botpy.types.message import MarkdownPayload, Media
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

from app.config import Settings
from app.qq_official.client import (
    ForwarderQQClient,
    MessageCallback,
    QQTargetInfo,
    ensure_group_message_create_parser,
)
from app.qq_official.config import QQBotConfig
from app.qq_official.markdown_media import (
    IMAGE_SUFFIXES,
    MarkdownImageUploader,
    MarkdownMediaUnavailable,
    QQMarkdownRoute,
)
from app.qq_official.media import QQAttachmentDownloader
from app.qq_official.models import QQOutboundMessage
from app.storage.models import QQTargetType

logger = logging.getLogger(__name__)

IMAGE_FILE_TYPE = 1
VIDEO_FILE_TYPE = 2
VOICE_FILE_TYPE = 3
FILE_FILE_TYPE = 4

# access_token 名义有效期 2 小时，提前这么久主动刷新，避免「最后一分钟」失效。
TOKEN_REFRESH_MARGIN_SECONDS = 60.0

# QQ 平台审核类错误：内容违规、敏感词等属于永久失败，重试与降级都没有意义，
# 只会让队列白白等上几十秒（指数退避 2/4/8/16s）。
QQ_AUDIT_ERROR_HINTS = ("违规", "审核", "敏感", "内容不合法")


def is_qq_audit_error(error: Exception) -> bool:
    """QQ 平台审核类错误（内容违规/敏感词），重发原文不会成功。"""
    return isinstance(error, botpy.errors.ServerError) and any(
        hint in str(error) for hint in QQ_AUDIT_ERROR_HINTS
    )


def _is_retryable_qq_error(error: Exception) -> bool:
    if is_qq_audit_error(error):
        return False
    return isinstance(
        error,
        (
            botpy.errors.ServerError,
            botpy.errors.SequenceNumberError,
            OSError,
            asyncio.TimeoutError,
        ),
    )


def _patch_qq_botpy_formdata() -> None:
    try:
        from botpy.http import _FormData  # type: ignore

        if not hasattr(_FormData, "_is_processed"):
            _FormData._is_processed = False
    except Exception:
        logger.debug("Skip qq-botpy FormData compatibility patch", exc_info=True)


_patch_qq_botpy_formdata()
ensure_group_message_create_parser()


_qq_retry = retry(
    retry=retry_if_exception(_is_retryable_qq_error),
    stop=stop_after_attempt(5),
    wait=wait_exponential(multiplier=2, min=2, max=30),
    reraise=True,
)


class QQOfficialSender:
    def __init__(
        self,
        settings: Settings,
        on_message: MessageCallback | None = None,
    ) -> None:
        self.settings = settings
        self._on_message = on_message
        self._channel_change = asyncio.Lock()
        self._active_sends = 0
        self._init_client()

    def _init_client(self) -> None:
        settings = self.settings
        intents = botpy.Intents(
            public_messages=settings.qq_enable_group_c2c,
            public_guild_messages=True,
            direct_message=settings.qq_enable_guild_direct_message,
        )
        # 入站附件落盘：QQ CDN 链接有时效，收到消息就要立刻下载。
        self.media = QQAttachmentDownloader(
            settings.media_dir,
            enabled=settings.qq_download_media,
            max_media_mb=settings.qq_max_media_mb,
            timeout_seconds=settings.qq_media_timeout_seconds,
        )
        self.client = ForwarderQQClient(
            intents=intents,
            bot_log=False,
            timeout=20,
            on_message=self._on_message,
            attachment_downloader=self.media,
        )
        self._task: asyncio.Task | None = None
        self._started = asyncio.Event()
        self._token_lock = asyncio.Lock()
        # botpy 只在本地记录的过期时间到达时才换 token，服务端提前判废或本机时钟偏快时
        # 就会持续返回「AccessToken无效或过期」。这里在 HTTP 层统一兜底刷新。
        self._http = self.client.api._http
        self._http_request = self._http.request
        self._http.request = self._request_with_token_retry  # type: ignore[method-assign]
        self.markdown_images = MarkdownImageUploader(
            self._http.request, timeout=settings.qq_media_timeout_seconds
        )
        self._markdown_media_lock = asyncio.Lock()

    async def _request_with_token_retry(self, route, *args: Any, **kwargs: Any) -> Any:
        await self._refresh_token_if_expiring()
        try:
            return await self._http_request(route, *args, **kwargs)
        except botpy.errors.AuthenticationFailedError as error:
            logger.warning("QQ access_token 失效（%s），刷新后重试一次", error)
            if not await self._refresh_access_token(force=True):
                raise
            return await self._http_request(route, *args, **kwargs)

    async def _refresh_token_if_expiring(self) -> None:
        token = getattr(self._http, "_token", None)
        if token is None or not getattr(token, "access_token", None):
            return
        if float(getattr(token, "expires_in", 0) or 0) - time.time() > (
            TOKEN_REFRESH_MARGIN_SECONDS
        ):
            return
        await self._refresh_access_token()

    async def _refresh_access_token(self, *, force: bool = False) -> bool:
        """换一个新的 access_token；并发请求只真正刷新一次。"""
        token = getattr(self._http, "_token", None)
        if token is None:
            return False
        before = getattr(token, "access_token", None)
        async with self._token_lock:
            if getattr(token, "access_token", None) != before:
                return True
            if not force and float(getattr(token, "expires_in", 0) or 0) - time.time() > (
                TOKEN_REFRESH_MARGIN_SECONDS
            ):
                return False
            await token.update_access_token()
            logger.info("QQ access_token 已刷新")
            return True

    def list_cached_targets(self) -> list[QQTargetInfo]:
        return self.client.list_cached_targets() if self.settings.qq_enabled else []

    @property
    def status(self) -> str:
        if self._task is None:
            return "not-started"
        if self._task.cancelled():
            return "stopped"
        if self._task.done():
            if self._task.exception():
                return "failed"
            return "stopped"
        return "running"

    async def start(self) -> None:
        if self.client.is_closed():
            self._init_client()
        if self._task is not None:
            return
        self._task = asyncio.create_task(self._run(), name="qq-official-websocket")
        await asyncio.sleep(0)

    async def _run(self) -> None:
        logger.info("Starting QQ Official Bot WebSocket client")
        self._started.set()
        await self.client.start(
            appid=self.settings.qq_bot_appid,
            secret=self.settings.qq_bot_secret,
        )

    async def stop(self) -> None:
        if self._task is not None:
            try:
                await self.client.close()
            except Exception:
                logger.exception("Failed to close QQ client cleanly")
            if not self._task.done():
                self._task.cancel()
                try:
                    await self._task
                except asyncio.CancelledError:
                    pass
            logger.info("QQ Official Bot WebSocket client stopped")
        await self.media.aclose()
        await self.markdown_images.aclose()

    async def set_enabled(self, enabled: bool) -> bool:
        """Persist only the intended switch change and restart just the QQ client."""
        async with self._channel_change:
            if enabled == self.settings.qq_enabled:
                return True
            if self._active_sends:
                return False
            config = QQBotConfig.model_validate(self.settings)
            config.qq_enabled = enabled
            await asyncio.to_thread(config.save, self.settings.data_dir)
            self.settings.qq_enabled = enabled
            if enabled:
                await self.start()
            else:
                await self.stop()
            return True

    async def send(self, outbound: QQOutboundMessage) -> Any:
        async with self._channel_change:
            if not self.settings.qq_enabled:
                raise RuntimeError("QQ 机器人未启用")
            self._active_sends += 1
        try:
            return await self._send(outbound)
        finally:
            self._active_sends -= 1

    async def _send(self, outbound: QQOutboundMessage) -> Any:
        target_type = QQTargetType(str(outbound.target_type))
        text = self._truncate_text(outbound.text)
        media_paths = outbound.media_paths or ([outbound.media_path] if outbound.media_path else [])
        try:
            if media_paths:
                if (
                    self.settings.qq_use_markdown
                    and target_type in {QQTargetType.GROUP, QQTargetType.C2C}
                    and outbound.text.strip()
                    and all(path.suffix.lower() in IMAGE_SUFFIXES for path in media_paths)
                ):
                    # Keep upload/send/release together if QQ deduplicates identical images.
                    async with self._markdown_media_lock:
                        combined = await self._send_markdown_images(
                            outbound, target_type, text, media_paths
                        )
                    if combined is not None:
                        return combined
                return await self._send_media_sequence(outbound, target_type, text, media_paths)
            return await self._send_text(outbound, target_type, text)
        except botpy.errors.ServerError as error:
            if is_qq_audit_error(error):
                # 审核不通过是内容问题，重发同样会失败；把原因说清楚，别再让人猜。
                raise botpy.errors.ServerError(
                    f"QQ 平台审核未通过（{str(error).strip()}）：属于永久失败，已停止重试；"
                    "需要修改消息内容或去掉敏感词/链接后手动重发"
                ) from error
            raise

    async def _send_markdown_images(
        self,
        outbound: QQOutboundMessage,
        target_type: QQTargetType,
        text: str,
        media_paths: list[Path],
    ) -> list[Any] | None:
        images = []
        try:
            for path in media_paths:
                images.append(await self.markdown_images.upload(path))
            combined = "\n\n".join([*(image.markdown() for image in images), text])
            if len(combined) > 3900:
                raise MarkdownMediaUnavailable("combined Markdown exceeds message length limit")
            payload = self._group_proactive_payload(combined)
            if target_type == QQTargetType.GROUP:
                result = await self._post_group_message(
                    outbound.target_id, payload, allow_plain_text_fallback=False
                )
            else:
                result = await self._post_c2c_message(
                    outbound.target_id, **payload, allow_plain_text_fallback=False
                )
            return [result]
        except botpy.errors.ServerError as error:
            if is_qq_audit_error(error):
                raise
            logger.warning(
                "QQ Markdown image sending unavailable; sending media and text separately"
            )
        except (MarkdownMediaUnavailable, httpx.HTTPError, OSError, ValueError):
            logger.warning(
                "QQ Markdown image upload unavailable; sending media and text separately"
            )
        finally:
            for image in images:
                await self.markdown_images.release(image.image_id)
        return None

    async def _send_media_sequence(
        self,
        outbound: QQOutboundMessage,
        target_type: QQTargetType,
        text: str,
        media_paths: list[Path],
    ) -> list[Any]:
        results: list[Any] = []
        total = len(media_paths)
        separate_markdown = self.settings.qq_use_markdown and target_type in {
            QQTargetType.GROUP,
            QQTargetType.C2C,
        }
        if total > 1 and outbound.text.strip():
            results.append(await self._send_text(outbound, target_type, text))
        # Group/C2C rich media uses msg_type=7: its content is plain text, not Markdown.
        # Keep the formatted body in its own msg_type=2 message, including for one image.
        media_text = (
            self._truncate_text((outbound.media_caption or "").strip() or "媒体")
            if total > 1 or separate_markdown
            else text
        )
        for index, media_path in enumerate(media_paths, start=1):
            media_type = None
            if index <= len(outbound.media_types):
                media_type = outbound.media_types[index - 1]
            file_name = outbound.media_filename_at(index - 1)
            item = QQOutboundMessage(
                target_type=outbound.target_type,
                target_id=outbound.target_id,
                text=media_text,
                media_path=media_path,
                media_type=media_type,
                media_filenames=[file_name or ""],
                media_caption=outbound.media_caption,
                guild_id=outbound.guild_id,
                channel_id=outbound.channel_id,
            )
            results.append(await self._send_media(item, target_type, media_text))
        if total == 1 and separate_markdown and outbound.text.strip():
            # A media audit failure must stop the sequence before sending the source body.
            results.append(await self._send_text(outbound, target_type, text))
        return results

    async def _send_text(
        self,
        outbound: QQOutboundMessage,
        target_type: QQTargetType,
        text: str,
    ) -> Any:
        if target_type == QQTargetType.GROUP:
            payload = self._group_proactive_payload(text)
            return await self._post_group_message(outbound.target_id, payload)

        if target_type == QQTargetType.C2C:
            payload = self._v2_payload(outbound.target_id, text, include_msg_id=False)
            return await self._post_c2c_message(outbound.target_id, **payload)

        if target_type == QQTargetType.CHANNEL:
            payload = self._guild_payload(outbound.target_id, text)
            return await self._post_channel_message(outbound.target_id, payload)

        if target_type == QQTargetType.DMS:
            guild_id = outbound.guild_id or outbound.target_id
            payload = self._guild_payload(guild_id, text)
            return await self._post_dms_message(guild_id, payload)

        raise ValueError(f"Unsupported QQ target type: {target_type}")

    async def _send_media(
        self,
        outbound: QQOutboundMessage,
        target_type: QQTargetType,
        text: str,
    ) -> Any:
        media_path = outbound.media_path
        if media_path is None:
            return await self._send_text(outbound, target_type, text)
        media_type = self._qq_media_type(outbound.media_type, media_path)

        if target_type == QQTargetType.GROUP:
            payload = self._group_proactive_payload(text)
            try:
                media = await self._upload_group_or_c2c_media(
                    media_path,
                    media_type,
                    group_openid=outbound.target_id,
                    file_name=outbound.media_filename_at(0),
                )
            except botpy.errors.ServerError as error:
                if is_qq_audit_error(error):
                    raise
                # QQ 的文件类型（file_type=4）在部分场景不开放；退化成带文件名的文本。
                logger.warning(
                    "QQ group media upload rejected; fall back to text path=%s", media_path
                )
                return await self._send_text(
                    outbound,
                    target_type,
                    self._media_fallback_text(text, outbound, media_path),
                )
            payload.update({"media": media, "msg_type": 7, "content": text})
            payload.pop("markdown", None)
            return await self._post_group_message(outbound.target_id, payload)

        if target_type == QQTargetType.C2C:
            payload = self._v2_payload(outbound.target_id, text, include_msg_id=False)
            try:
                media = await self._upload_group_or_c2c_media(
                    media_path,
                    media_type,
                    openid=outbound.target_id,
                    file_name=outbound.media_filename_at(0),
                )
            except botpy.errors.ServerError as error:
                if is_qq_audit_error(error):
                    raise
                logger.warning(
                    "QQ c2c media upload rejected; fall back to text path=%s", media_path
                )
                return await self._send_text(
                    outbound,
                    target_type,
                    self._media_fallback_text(text, outbound, media_path),
                )
            payload.update({"media": media, "msg_type": 7, "content": text})
            payload.pop("markdown", None)
            return await self._post_c2c_message(outbound.target_id, **payload)

        if target_type == QQTargetType.CHANNEL:
            payload = self._guild_payload(outbound.target_id, text)
            if media_type == IMAGE_FILE_TYPE:
                payload["file_image"] = str(media_path)
            else:
                payload["content"] = self._media_fallback_text(text, outbound, media_path)
            return await self._post_channel_message(outbound.target_id, payload)

        if target_type == QQTargetType.DMS:
            guild_id = outbound.guild_id or outbound.target_id
            payload = self._guild_payload(guild_id, text)
            if media_type == IMAGE_FILE_TYPE:
                payload["file_image"] = str(media_path)
            else:
                payload["content"] = self._media_fallback_text(text, outbound, media_path)
            return await self._post_dms_message(guild_id, payload)

        raise ValueError(f"Unsupported QQ target type: {target_type}")

    def _group_proactive_payload(self, text: str) -> dict[str, Any]:
        """Build a proactive QQ group payload without msg_id (Telegram -> QQ forwarding)."""
        return self._v2_payload("", text, include_msg_id=False)

    def _v2_payload(self, session_id: str, text: str, *, include_msg_id: bool) -> dict[str, Any]:
        payload: dict[str, Any]
        if self.settings.qq_use_markdown:
            payload = {"markdown": MarkdownPayload(content=text), "msg_type": 2}
        else:
            payload = {"content": text, "msg_type": 0}
        payload["msg_seq"] = random.randint(1, 10000)

        if include_msg_id:
            msg_id = self.client.get_last_message_id(session_id)
            if msg_id:
                payload["msg_id"] = msg_id
            elif not self.settings.qq_allow_send_without_cached_msg_id:
                raise RuntimeError(
                    "No cached QQ msg_id for this target. Send one message to the bot first "
                    "or set QQ_ALLOW_SEND_WITHOUT_CACHED_MSG_ID=true."
                )
        return payload

    def _guild_payload(self, session_id: str, text: str) -> dict[str, Any]:
        payload: dict[str, Any]
        if self.settings.qq_use_markdown:
            payload = {"markdown": MarkdownPayload(content=text)}
        else:
            payload = {"content": text}
        msg_id = self.client.get_last_message_id(session_id)
        if msg_id:
            payload["msg_id"] = msg_id
        elif not self.settings.qq_allow_send_without_cached_msg_id:
            raise RuntimeError(
                "No cached QQ msg_id for this target. Send one message to the bot first "
                "or set QQ_ALLOW_SEND_WITHOUT_CACHED_MSG_ID=true."
            )
        return payload

    @_qq_retry
    async def _post_group_message(
        self,
        group_openid: str,
        payload: dict[str, Any],
        *,
        allow_plain_text_fallback: bool = True,
    ) -> Any:
        try:
            return await self._post_group_message_once(
                group_openid, payload, allow_plain_text_fallback=allow_plain_text_fallback
            )
        except botpy.errors.ServerError as err:
            if payload.get("msg_id") and self._should_retry_group_without_msg_id(err):
                fallback = payload.copy()
                fallback.pop("msg_id", None)
                logger.warning(
                    "QQ group send failed with cached msg_id (%s); retrying proactive send",
                    err,
                )
                return await self._post_group_message_once(
                    group_openid, fallback, allow_plain_text_fallback=allow_plain_text_fallback
                )
            raise

    async def _post_group_message_once(
        self,
        group_openid: str,
        payload: dict[str, Any],
        *,
        allow_plain_text_fallback: bool = True,
    ) -> Any:
        try:
            if not allow_plain_text_fallback:
                # BotPy uses a legacy host; material references use the current official API.
                return await self._http.request(
                    QQMarkdownRoute(
                        "POST", "/v2/groups/{group_openid}/messages", group_openid=group_openid
                    ),
                    json=payload,
                )
            return await self.client.api.post_group_message(group_openid=group_openid, **payload)
        except botpy.errors.ServerError as err:
            if not self._is_markdown_not_allowed(err, payload):
                raise
            if not allow_plain_text_fallback:
                raise MarkdownMediaUnavailable("QQ native Markdown is unavailable") from err
            return await self.client.api.post_group_message(
                group_openid=group_openid,
                **self._plain_text_fallback_payload(payload),
            )

    @staticmethod
    def _should_retry_group_without_msg_id(err: Exception) -> bool:
        message = str(err)
        return "资源不存在" in message or "已注销" in message

    @_qq_retry
    async def _post_channel_message(self, channel_id: str, payload: dict[str, Any]) -> Any:
        try:
            return await self.client.api.post_message(channel_id=channel_id, **payload)
        except botpy.errors.ServerError as err:
            if not self._is_markdown_not_allowed(err, payload):
                raise
            return await self.client.api.post_message(
                channel_id=channel_id,
                **self._plain_text_fallback_payload(payload),
            )

    @_qq_retry
    async def _post_dms_message(self, guild_id: str, payload: dict[str, Any]) -> Any:
        try:
            return await self.client.api.post_dms(guild_id=guild_id, **payload)
        except botpy.errors.ServerError as err:
            if not self._is_markdown_not_allowed(err, payload):
                raise
            return await self.client.api.post_dms(
                guild_id=guild_id,
                **self._plain_text_fallback_payload(payload),
            )

    @staticmethod
    def _is_markdown_not_allowed(err: Exception, payload: dict[str, Any]) -> bool:
        return bool(payload.get("markdown") and "不允许发送原生 markdown" in str(err))

    @staticmethod
    def _plain_text_fallback_payload(payload: dict[str, Any]) -> dict[str, Any]:
        fallback = payload.copy()
        markdown = fallback.pop("markdown", None)
        content = (
            markdown.get("content")
            if isinstance(markdown, dict)
            else getattr(markdown, "content", None)
        )
        fallback["content"] = content or fallback.get("content", "")
        if "msg_type" in fallback:
            fallback["msg_type"] = 0
        return fallback

    @_qq_retry
    async def _post_c2c_message(
        self,
        openid: str,
        msg_type: int = 0,
        content: str | None = None,
        media: qq_message.Media | None = None,
        msg_id: str | None = None,
        msg_seq: int | None = 1,
        markdown: qq_message.MarkdownPayload | None = None,
        *,
        allow_plain_text_fallback: bool = True,
        **kwargs: Any,
    ) -> qq_message.Message | dict[str, Any] | None:
        payload = {
            "msg_type": msg_type,
            "content": content,
            "media": media,
            "msg_id": msg_id,
            "msg_seq": msg_seq,
            "markdown": markdown,
            **kwargs,
        }
        payload = {key: value for key, value in payload.items() if value is not None}
        route_class = Route if allow_plain_text_fallback else QQMarkdownRoute
        route = route_class("POST", "/v2/users/{openid}/messages", openid=openid)
        try:
            result = await self.client.api._http.request(route, json=payload)
        except botpy.errors.ServerError as err:
            if not self._is_markdown_not_allowed(err, payload):
                raise
            if not allow_plain_text_fallback:
                raise MarkdownMediaUnavailable("QQ native Markdown is unavailable") from err
            result = await self.client.api._http.request(
                route,
                json=self._plain_text_fallback_payload(payload),
            )
        if isinstance(result, dict):
            return qq_message.Message(**result)
        return result

    @_qq_retry
    async def _upload_group_or_c2c_media(
        self,
        media_path: Path,
        file_type: int,
        *,
        openid: str | None = None,
        group_openid: str | None = None,
        file_name: str | None = None,
    ) -> Media:
        async with aiofiles.open(media_path, "rb") as file:
            file_data = base64.b64encode(await file.read()).decode("utf-8")

        payload: dict[str, Any] = {
            "file_type": file_type,
            "file_data": file_data,
            "srv_send_msg": False,
            # QQ 上传接口必须带 file_name，否则文件在客户端显示为「未命名」，
            # 也没有扩展名可供 QQ 判断格式。
            "file_name": self._upload_file_name(file_name, media_path),
        }
        if openid:
            payload["openid"] = openid
            route = Route("POST", "/v2/users/{openid}/files", openid=openid)
        elif group_openid:
            payload["group_openid"] = group_openid
            route = Route("POST", "/v2/groups/{group_openid}/files", group_openid=group_openid)
        else:
            raise ValueError("Either openid or group_openid is required")

        result = await self.client.api._http.request(route, json=payload)
        if not isinstance(result, dict):
            raise RuntimeError(f"Unexpected QQ media upload response: {result!r}")
        return Media(
            file_uuid=result["file_uuid"],
            file_info=result["file_info"],
            ttl=result.get("ttl", 0),
        )

    @staticmethod
    def _upload_file_name(file_name: str | None, media_path: Path) -> str:
        """QQ 侧展示用的文件名：去路径、补扩展名、限长。"""
        name = (file_name or "").strip().replace("\\", "/").rsplit("/", 1)[-1].strip()
        if not name:
            name = media_path.name
        if not Path(name).suffix and media_path.suffix:
            name = f"{name}{media_path.suffix}"
        return name[:120]

    @staticmethod
    def _media_fallback_text(text: str, outbound: QQOutboundMessage, media_path: Path) -> str:
        """QQ 频道/频道私信不能直接上传文件，至少把原始文件名写进正文。"""
        name = outbound.media_filename_at(0) or media_path.name
        label = f"[文件] {name}" if name else "[媒体文件]"
        return f"{text}\n{label}".strip()

    @staticmethod
    def _qq_media_type(media_type: str | None, media_path: Path) -> int:
        suffix = media_path.suffix.lower()
        # QQ 只认 png/jpg 图片、mp4 视频、silk 语音；其它格式（webp/gif/mov/mp3…）
        # 一律按「文件」发，带上 file_name 后 QQ 能正确显示文件名与格式。
        if suffix in {".jpg", ".jpeg", ".png"}:
            return IMAGE_FILE_TYPE
        if suffix == ".mp4":
            return VIDEO_FILE_TYPE
        if suffix == ".silk":
            return VOICE_FILE_TYPE
        if not suffix:
            # 没有扩展名时只能按来源声明的媒体类型兜底。
            if media_type == "photo":
                return IMAGE_FILE_TYPE
            if media_type == "video":
                return VIDEO_FILE_TYPE
            if media_type == "voice":
                return VOICE_FILE_TYPE
        return FILE_FILE_TYPE

    @staticmethod
    def _truncate_text(text: str) -> str:
        text = text.strip()
        if not text:
            return "[empty message]"
        if len(text) <= 3900:
            return text
        return text[:3890] + "\n...[truncated]"
