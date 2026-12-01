"""刚发出的 Telegram 消息登记表（防回环）。

用户账号发送消息后，Telethon 的 ``events.NewMessage()`` 也会收到自己发出的那条消息。
如果目标会话恰好也被某条规则监听，消息会被再次投递，形成无限循环。这里在发送成功后
登记 ``(chat_id, message_id)``，监听侧在解析前查表跳过。
"""

from __future__ import annotations

import time
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from itertools import count

DEFAULT_TTL_SECONDS = 900.0
DEFAULT_MAX_ENTRIES = 2000
# 发送前登记正文的窗口：只覆盖「更新比 send 返回值先到」这个极短竞态。
DEFAULT_OUTGOING_TTL_SECONDS = 30.0


class SentMessageRegistry:
    def __init__(
        self,
        *,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        max_entries: int = DEFAULT_MAX_ENTRIES,
        outgoing_ttl_seconds: float = DEFAULT_OUTGOING_TTL_SECONDS,
    ) -> None:
        self._ttl_seconds = ttl_seconds
        self._max_entries = max(1, max_entries)
        self._outgoing_ttl_seconds = outgoing_ttl_seconds
        self._entries: OrderedDict[tuple[str, str], float] = OrderedDict()
        self._outgoing: OrderedDict[tuple[str, int, str, int], float] = OrderedDict()
        self._outgoing_ids = count()

    @staticmethod
    def _key(chat_id: object, message_id: object) -> tuple[str, str] | None:
        if chat_id is None or message_id is None:
            return None
        chat = str(chat_id).strip()
        message = str(message_id).strip()
        if not chat or not message:
            return None
        return chat, message

    def remember(self, chat_id: object, message_id: object) -> None:
        key = self._key(chat_id, message_id)
        if key is None:
            return
        now = time.monotonic()
        self._prune(now)
        self._entries[key] = now
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)

    def is_recent(self, chat_id: object, message_id: object) -> bool:
        key = self._key(chat_id, message_id)
        if key is None:
            return False
        seen_at = self._entries.get(key)
        if seen_at is None:
            return False
        if time.monotonic() - seen_at > self._ttl_seconds:
            self._entries.pop(key, None)
            return False
        return True

    def _prune(self, now: float) -> None:
        while self._entries:
            oldest_key, seen_at = next(iter(self._entries.items()))
            if now - seen_at <= self._ttl_seconds and len(self._entries) < self._max_entries:
                return
            self._entries.pop(oldest_key, None)

    def clear(self) -> None:
        self._entries.clear()
        self._outgoing.clear()

    # -------------------------------------------------- 发送前的正文登记

    @contextmanager
    def track_outgoing(
        self, account_id: str, chat_id: int, text: str | None
    ) -> Iterator[None]:
        """在未知消息 ID 时，仅匹配同一账号和会话中的提前到达的回执。"""
        now = time.monotonic()
        self._prune_outgoing(now)
        # 提前到达的更新可能省略分段时保留的边界空白。
        key = (account_id, chat_id, (text or "").strip(), next(self._outgoing_ids))
        self._outgoing[key] = now
        while len(self._outgoing) > self._max_entries:
            self._outgoing.popitem(last=False)
        try:
            yield
        finally:
            self._outgoing.pop(key, None)

    def consume_outgoing(self, account_id: str, chat_id: int | None, text: str | None) -> bool:
        """命中则删除该条登记，保证一条登记最多只吞掉一条消息。"""
        self._prune_outgoing(time.monotonic())
        scope = (account_id, chat_id, (text or "").strip())
        key = next((key for key in self._outgoing if key[:3] == scope), None)
        if key is None:
            return False
        del self._outgoing[key]
        return True

    def _prune_outgoing(self, now: float) -> None:
        while self._outgoing:
            oldest_key, seen_at = next(iter(self._outgoing.items()))
            if now - seen_at <= self._outgoing_ttl_seconds:
                return
            self._outgoing.pop(oldest_key, None)
