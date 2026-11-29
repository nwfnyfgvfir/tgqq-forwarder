from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from app.config import Settings
from app.rss.service import RssService
from app.storage.models import utc_now
from app.storage.repositories import LogRepository

logger = logging.getLogger(__name__)


class HistoryCleanupWorker:
    def __init__(self, settings: Settings, rss_service: RssService) -> None:
        self.settings = settings
        self.rss_service = rss_service
        self.logs = LogRepository()
        self._task: asyncio.Task | None = None

    async def start(self) -> None:
        if self._task is None and (
            self.settings.forward_log_retention_days or self.settings.rss_history_retention_days
        ):
            self._task = asyncio.create_task(self._run(), name="history-cleanup")

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None

    async def _run(self) -> None:
        while True:
            try:
                await self.cleanup_once()
            except Exception:
                logger.exception("History cleanup failed")
            await asyncio.sleep(86400)

    async def cleanup_once(self) -> None:
        now = utc_now()
        if days := self.settings.forward_log_retention_days:
            cutoff = now - timedelta(days=days)
            removed = 0
            while True:
                async with self.rss_service.db.session() as session:
                    count = await self.logs.prune_before(session, cutoff, limit=500)
                removed += count
                if count < 500:
                    break
            if removed:
                logger.info("Removed %s expired forward logs", removed)
        if days := self.settings.rss_history_retention_days:
            archived = await self.rss_service.archive_history(now - timedelta(days=days))
            if archived:
                logger.info("Pruned %s RSS history rows and kept their dedup keys", archived)
