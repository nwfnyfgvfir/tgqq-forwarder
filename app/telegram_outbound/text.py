from __future__ import annotations

from collections.abc import Iterator

from telegram.constants import MessageLimit


def utf16_units(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def split_message_text(text: str) -> Iterator[str]:
    """按 Telegram 单条正文长度分段，优先在换行和空格处分段。"""
    encoded = text.encode("utf-16-le")
    limit = MessageLimit.MAX_TEXT_LENGTH * 2
    if len(encoded) <= limit:
        yield text
        return

    offset = 0
    while offset < len(encoded):
        end = offset + limit
        # 跨边界的代理对留到下一段，从完整 Unicode 码点开始解码。
        chunk = encoded[offset:end].decode("utf-16-le", errors="ignore")
        if end < len(encoded):
            midpoint = len(chunk) // 2
            boundary = chunk.rfind("\n", midpoint)
            if boundary == -1:
                boundary = chunk.rfind(" ", midpoint)
            if boundary != -1:
                chunk = chunk[: boundary + 1]
        offset += utf16_units(chunk) * 2
        if chunk.strip():
            yield chunk
