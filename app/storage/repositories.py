from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.storage.models import (
    AppSetting,
    ForwardLog,
    ForwardRule,
    ForwardStatus,
    ForwardTarget,
)


def _now() -> datetime:
    return datetime.now(UTC)


class RuleRepository:
    async def list_rules(
        self,
        session: AsyncSession,
        *,
        enabled_only: bool = False,
        limit: int | None = None,
    ) -> list[ForwardRule]:
        stmt = select(ForwardRule).order_by(ForwardRule.priority.desc(), ForwardRule.id.asc())
        if enabled_only:
            stmt = stmt.where(ForwardRule.enabled.is_(True))
        if limit is not None:
            stmt = stmt.limit(limit)
        result = await session.execute(stmt)
        return list(result.scalars().all())

    async def get_rule(self, session: AsyncSession, rule_id: int) -> ForwardRule | None:
        return await session.get(ForwardRule, rule_id)

    async def create_rule(self, session: AsyncSession, rule: ForwardRule) -> ForwardRule:
        rule.created_at = _now()
        rule.updated_at = _now()
        session.add(rule)
        await session.flush()
        await session.refresh(rule)
        return rule

    async def delete_rule(self, session: AsyncSession, rule_id: int) -> bool:
        await session.execute(delete(ForwardTarget).where(ForwardTarget.rule_id == rule_id))
        result = await session.execute(delete(ForwardRule).where(ForwardRule.id == rule_id))
        return bool(result.rowcount)

    async def list_targets(
        self,
        session: AsyncSession,
        rule_ids: list[int] | None = None,
    ) -> list[ForwardTarget]:
        stmt = select(ForwardTarget).order_by(
            ForwardTarget.rule_id.asc(),
            ForwardTarget.position.asc(),
            ForwardTarget.id.asc(),
        )
        if rule_ids is not None:
            if not rule_ids:
                return []
            stmt = stmt.where(ForwardTarget.rule_id.in_(rule_ids))
        result = await session.execute(stmt)
        return list(result.scalars().all())

    async def replace_targets(
        self,
        session: AsyncSession,
        rule_id: int,
        targets: list[ForwardTarget],
    ) -> list[ForwardTarget]:
        """整表替换某条规则的目标；顺序由列表下标决定。"""
        await session.execute(delete(ForwardTarget).where(ForwardTarget.rule_id == rule_id))
        rows: list[ForwardTarget] = []
        for position, target in enumerate(targets):
            row = ForwardTarget(
                rule_id=rule_id,
                position=position,
                enabled=target.enabled,
                platform=target.platform,
                target_type=target.target_type,
                target_id=target.target_id,
                guild_id=target.guild_id,
                channel_id=target.channel_id,
                account_id=target.account_id,
            )
            session.add(row)
            rows.append(row)
        # 排队任务使用规则版本校验，目标的变更必须在同一事务内更新版本。
        rule = await self.get_rule(session, rule_id)
        if rule is not None:
            rule.updated_at = _now()
        await session.flush()
        if rule is not None:
            await session.refresh(rule, ["updated_at"])
        return rows

    async def update_rule(
        self,
        session: AsyncSession,
        rule_id: int,
        values: dict[str, object],
    ) -> ForwardRule | None:
        rule = await self.get_rule(session, rule_id)
        if rule is None:
            return None
        changes = {
            key: value
            for key, value in values.items()
            if key in ForwardRule.model_fields
            and key not in {"id", "created_at", "updated_at"}
            and getattr(rule, key) != value
        }
        if not changes:
            return rule
        for key, value in changes.items():
            setattr(rule, key, value)
        rule.updated_at = _now()
        session.add(rule)
        await session.flush()
        await session.refresh(rule)
        return rule

    async def set_enabled(self, session: AsyncSession, rule_id: int, enabled: bool) -> bool:
        rule = await self.get_rule(session, rule_id)
        if rule is None:
            return False
        if rule.enabled != enabled:
            rule.enabled = enabled
            rule.updated_at = _now()
        return True

    async def count_rules(self, session: AsyncSession, *, enabled_only: bool = False) -> int:
        stmt = select(func.count()).select_from(ForwardRule)
        if enabled_only:
            stmt = stmt.where(ForwardRule.enabled.is_(True))
        result = await session.execute(stmt)
        return int(result.scalar_one())


class LogRepository:
    async def add_log(self, session: AsyncSession, log: ForwardLog) -> ForwardLog:
        session.add(log)
        await session.flush()
        await session.refresh(log)
        return log

    async def finish_pending_log(
        self, session: AsyncSession, log: ForwardLog, status: ForwardStatus, reason: str | None
    ) -> None:
        await session.execute(
            update(ForwardLog)
            .where(
                ForwardLog.id == log.id,
                ForwardLog.created_at == log.created_at,
                ForwardLog.status == ForwardStatus.PENDING.value,
            )
            .values(status=status.value, error_message=reason)
        )

    async def recent_logs(
        self,
        session: AsyncSession,
        *,
        limit: int = 20,
        status: ForwardStatus | str | None = None,
    ) -> list[ForwardLog]:
        stmt = select(ForwardLog).order_by(ForwardLog.created_at.desc()).limit(limit)
        if status is not None:
            stmt = stmt.where(ForwardLog.status == str(status))
        result = await session.execute(stmt)
        return list(result.scalars().all())

    async def count_logs(self, session: AsyncSession) -> int:
        result = await session.execute(select(func.count()).select_from(ForwardLog))
        return int(result.scalar_one())

    async def prune_before(self, session: AsyncSession, cutoff: datetime, *, limit: int) -> int:
        ids = (
            select(ForwardLog.id)
            .where(ForwardLog.created_at < cutoff)
            .order_by(ForwardLog.created_at, ForwardLog.id)
            .limit(limit)
        )
        result = await session.execute(
            delete(ForwardLog).where(ForwardLog.id.in_(ids)).execution_options(
                synchronize_session=False
            )
        )
        return result.rowcount


class SettingRepository:
    async def get(self, session: AsyncSession, key: str, default: str | None = None) -> str | None:
        setting = await session.get(AppSetting, key)
        if setting is None:
            return default
        return setting.value

    async def set(self, session: AsyncSession, key: str, value: str) -> None:
        setting = await session.get(AppSetting, key)
        if setting is None:
            setting = AppSetting(key=key, value=value)
        else:
            setting.value = value
            setting.updated_at = _now()
        session.add(setting)

    async def get_bool(self, session: AsyncSession, key: str, default: bool = False) -> bool:
        return bool(await session.scalar(select(self.bool_expression(key, default))))

    @staticmethod
    def bool_expression(key: str, default: bool = False):
        value = select(AppSetting.value).where(AppSetting.key == key).scalar_subquery()
        return func.coalesce(func.lower(value).in_(("1", "true", "yes", "on")), default)

    async def set_bool(self, session: AsyncSession, key: str, value: bool) -> None:
        await self.set(session, key, "true" if value else "false")
