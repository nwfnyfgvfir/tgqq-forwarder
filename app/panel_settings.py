"""Admin-editable runtime settings. Deployment, identity and account state stay separate."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import TYPE_CHECKING

from pydantic import ValidationError

if TYPE_CHECKING:
    from app.config import Settings

PANEL_FILENAME = ".panel-settings.json"

# Each section is an explicit allowlist. Never derive editable fields from Settings.model_dump().
SECTIONS = {
    "Telegram 监听与发送": {
        "telegram_enabled": "启用 Telegram 监听",
        "telegram_api_id": "API ID",
        "telegram_api_hash": "API Hash",
        "telegram_require_all_accounts": "等待所有账号授权再监听",
        "telegram_dedupe_cross_account": "跨账号去重",
        "telegram_reconnect_enabled": "断线自动重连",
        "telegram_reconnect_delay_seconds": "重连间隔（秒）",
        "telegram_download_media": "下载媒体",
        "telegram_forward_link_preview_media": "转发链接预览媒体",
        "telegram_max_media_mb": "单个媒体上限（MB）",
        "telegram_album_buffer_seconds": "相册合并等待（秒）",
        "telegram_send_bot_token": "独立发送 Bot Token",
        "telegram_send_timeout_seconds": "发送超时（秒）",
    },
    "RSS 抓取与发布": {
        "rss_enabled": "启用 RSS 自动抓取与发布",
        "rss_bot_token": "独立发布 Bot Token",
        "rss_poll_seconds": "轮询间隔（秒）",
        "rss_request_timeout_seconds": "请求超时（秒）",
        "rss_max_feed_bytes": "订阅源大小上限（字节）",
        "rss_max_entries_per_feed": "每源最多读取条数",
        "rss_send_interval_seconds": "发布间隔（秒）",
        "rss_max_send_attempts": "最多发送次数",
        "rss_allowed_private_hosts": "允许访问的内网主机（逗号分隔）",
    },
    "RSS 翻译": {
        "rss_translate_enabled": "启用自动翻译",
        "rss_translate_target": "目标语言代码",
        "rss_translate_api_url": "翻译接口地址",
        "rss_translate_api_key": "翻译 API Key",
        "rss_translate_model": "翻译模型",
        "rss_translate_timeout_seconds": "翻译超时（秒）",
        "rss_translate_detection_timeout_seconds": "语言检测超时（秒）",
        "rss_translate_max_chars": "翻译字符上限",
        "rss_translate_max_concurrency": "同时翻译任务数",
        "rss_translate_max_attempts": "最多翻译次数",
        "rss_translate_retry_backoff_seconds": "重试初始等待（秒）",
    },
    "QQ 媒体与内容审核": {
        "qq_send_timeout_seconds": "发送超时（秒）",
        "qq_max_media_mb": "附件大小上限（MB）",
        "qq_media_timeout_seconds": "附件下载超时（秒）",
        "qq_ai_moderation_enabled": "启用 AI 内容审核",
        "qq_ai_moderation_confirm_blocked": "二次确认拦截结果",
        "qq_ai_moderation_api_url": "审核接口地址",
        "qq_ai_moderation_api_key": "审核 API Key",
        "qq_ai_moderation_model": "审核模型",
        "qq_ai_moderation_timeout_seconds": "审核超时（秒）",
        "qq_ai_moderation_max_chars": "审核字符上限",
        "qq_ai_moderation_max_media_mb": "审核媒体上限（MB）",
        "qq_ai_moderation_image_max_side": "图像最长边（像素）",
        "qq_ai_moderation_video_frame_interval_seconds": "抽帧间隔（秒）",
        "qq_ai_moderation_max_video_frames": "最多抽取帧数",
        "qq_ai_moderation_max_duration_seconds": "音视频时长上限（秒）",
        "qq_ai_moderation_transcribe_api_url": "语音转写接口地址",
        "qq_ai_moderation_transcribe_api_key": "转写 API Key",
        "qq_ai_moderation_transcribe_model": "转写模型",
    },
    "微信收发与重试": {
        "weixin_download_media": "下载微信媒体",
        "weixin_send_media": "发送微信媒体",
        "weixin_max_media_mb": "媒体大小上限（MB）",
        "weixin_max_text_chars": "每条消息字符上限",
        "weixin_send_min_interval_seconds": "最小发送间隔（秒）",
        "weixin_send_retry_delays_seconds": "重试间隔（秒，逗号分隔）",
        "weixin_pending_send_enabled": "凭据过期时挂起补发",
        "weixin_pending_send_ttl_seconds": "挂起保留时间（秒）",
        "weixin_pending_send_max_per_contact": "每位联系人挂起上限",
        "weixin_pending_send_retry_seconds": "检查补发间隔（秒）",
        "weixin_send_timeout_seconds": "发送超时（秒）",
        "weixin_long_poll_timeout_seconds": "长轮询超时（秒）",
        "weixin_api_timeout_seconds": "接口超时（秒）",
        "weixin_qr_poll_interval_seconds": "扫码状态轮询间隔（秒）",
        "weixin_qr_max_refresh": "二维码最多刷新次数",
        "weixin_bot_type": "扫码 Bot 类型",
    },
    "转发队列与存储": {
        "forward_queue_size": "转发队列容量",
        "forward_concurrency": "并发转发任务数",
        "forward_drain_timeout_seconds": "停机等待发送（秒）",
        "media_cleanup_interval_seconds": "媒体清理间隔（秒）",
        "media_retention_seconds": "媒体保留时间（秒）",
        "forward_log_retention_days": "转发日志保留天数（0 为永久）",
        "rss_history_retention_days": "RSS 历史保留天数（0 为永久）",
        "backup_max_archive_mb": "备份上传上限（MB）",
        "backup_max_unpacked_mb": "解压大小上限（MB）",
        "backup_max_files": "备份文件数上限",
        "log_level": "日志等级",
        "default_message_template": "管理 Bot 新建规则默认模板",
    },
    "管理 Bot 连接": {
        "tg_admin_bot_connect_timeout": "连接超时（秒）",
        "tg_admin_bot_request_timeout": "请求超时（秒）",
        "tg_admin_bot_pool_timeout": "连接池等待（秒）",
        "tg_admin_bot_poll_timeout": "轮询超时（秒）",
        "tg_admin_bot_poll_read_timeout": "轮询读取超时（秒）",
    },
}

LABELS = {key: label for section in SECTIONS.values() for key, label in section.items()}
PRIVATE = {key for key in LABELS if key.endswith(("_token", "_api_key", "_api_hash", "_api_url"))}
LEVELS = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
LISTS = {"rss_allowed_private_hosts", "weixin_send_retry_delays_seconds"}
ALLOW_ZERO = {
    "telegram_api_id",
    "forward_queue_size",
    "forward_drain_timeout_seconds",
    "weixin_qr_max_refresh",
    "weixin_send_min_interval_seconds",
    "rss_translate_retry_backoff_seconds",
    "forward_log_retention_days",
    "rss_history_retention_days",
    "media_retention_seconds",
    "telegram_album_buffer_seconds",
}


def read_panel(data_dir: Path) -> dict:
    path = data_dir / PANEL_FILENAME
    if not path.is_file():
        return {}
    try:
        values = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(values, dict) or values.keys() - LABELS.keys():
            raise ValueError
        return values
    except (ValueError, OSError):
        raise RuntimeError("无法读取运行配置，请检查数据目录中的 .panel-settings.json") from None


def describe(settings: Settings) -> list[dict]:
    def field(name: str, label: str) -> dict:
        value = getattr(settings, name)
        if name in PRIVATE:
            return {"name": name, "label": label, "type": "password", "configured": bool(value)}
        if name in LISTS:
            value = ", ".join(map(str, value))
        if name == "log_level":
            return {
                "name": name,
                "label": label,
                "type": "select",
                "value": value,
                "options": LEVELS,
            }
        kind = {bool: "checkbox", int: "integer", float: "number"}.get(type(value), "text")
        if name == "default_message_template":
            kind = "textarea"
        return {
            "name": name,
            "label": label,
            "type": kind,
            "value": value if value is not None else "",
        }

    return [
        {"title": title, "fields": [field(key, label) for key, label in items.items()]}
        for title, items in SECTIONS.items()
    ]


def validate_changes(settings: Settings, changes: dict) -> dict:
    """Use the same field validators as startup without returning rejected inputs."""
    if not isinstance(changes, dict) or not changes or changes.keys() - LABELS.keys():
        raise ValueError("请选择可修改的配置项。")
    values = {
        key: getattr(settings, key)
        for key in type(settings).model_fields
        if key != "telegram_accounts"
    }
    for key, value in changes.items():
        base = values[key]
        try:
            if isinstance(base, bool):
                if not isinstance(value, bool):
                    raise ValueError
            elif isinstance(base, (int, float)):
                if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                    raise ValueError
                if value == 0 and key not in ALLOW_ZERO:
                    raise ValueError
            elif not isinstance(value, str) or len(value) > 16384:
                raise ValueError
            if key == "log_level" and value not in LEVELS:
                raise ValueError
            if key == "weixin_bot_type" and not value.strip():
                raise ValueError
            values[key] = value
        except (ValueError, OverflowError):
            raise ValueError(f"请检查「{LABELS[key]}」的取值。") from None
    try:
        candidate = type(settings)(_env_file=None, **values)
    except ValidationError as exc:
        field = exc.errors(include_input=False)[0]["loc"]
        label = LABELS.get(field[0], "运行配置") if field else "运行配置"
        raise ValueError(f"请检查「{label}」的格式或范围。") from None
    except (ValueError, TypeError):
        raise ValueError("请检查运行配置的格式。") from None
    if candidate.telegram_enabled and not (
        candidate.telegram_api_id and candidate.telegram_api_hash.strip()
    ):
        raise ValueError("启用 Telegram 监听需要填写 API ID 和 API Hash。")
    # Changing an endpoint must not forward a previously stored key to a new host.
    for prefix in ("rss_translate", "qq_ai_moderation", "qq_ai_moderation_transcribe"):
        url, secret = f"{prefix}_api_url", f"{prefix}_api_key"
        if url in changes and getattr(candidate, url) != getattr(settings, url):
            if getattr(settings, secret) and secret not in changes:
                raise ValueError(f"更换接口时请重新填写或清除「{LABELS[secret]}」。")
    if "weixin_send_retry_delays_seconds" in changes:
        delays = candidate.weixin_send_retry_delays_seconds
        if any(not math.isfinite(delay) or delay < 0 for delay in delays):
            raise ValueError("微信重试间隔需要填写非负秒数。")
    return {key: getattr(candidate, key) for key in changes}
