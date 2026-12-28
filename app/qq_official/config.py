from __future__ import annotations

from pathlib import Path

from pydantic import BaseModel, Field

from app.storage.private_json import write_private_json

QQ_CONFIG_FILENAME = ".qq-bot.json"


class QQBotOptions(BaseModel, extra="forbid", strict=True, from_attributes=True):
    qq_enabled: bool
    qq_bot_appid: str
    qq_enable_group_c2c: bool
    qq_enable_guild_direct_message: bool
    qq_use_markdown: bool
    qq_allow_send_without_cached_msg_id: bool
    qq_download_media: bool


class QQBotConfig(QQBotOptions):
    qq_bot_secret: str = Field(repr=False)

    def save(self, data_dir: Path) -> None:
        write_private_json(data_dir / QQ_CONFIG_FILENAME, self.model_dump())

    @classmethod
    def load(cls, data_dir: Path) -> QQBotConfig | None:
        path = data_dir / QQ_CONFIG_FILENAME
        if not path.exists():
            return None
        try:
            return cls.model_validate_json(path.read_bytes())
        except (OSError, ValueError):
            raise RuntimeError("无法读取 QQ 机器人配置，请检查数据目录中的 .qq-bot.json") from None
