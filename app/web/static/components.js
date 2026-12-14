import { renderModeToggle } from './themes.js?v=20261214-tide';

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function short(value, size = 18) {
  const text = String(value ?? '');
  if (text.length <= size) return text;
  return `${text.slice(0, Math.max(4, size - 7))}…${text.slice(-4)}`;
}

export function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function statusPill(label, state = 'neutral') {
  return `<span class="pill pill-${state}"><i></i>${escapeHtml(label)}</span>`;
}

export function platformLabel(value) {
  if (value === 'weixin') return '微信';
  if (value === 'telegram') return 'TG';
  if (value === 'qq') return 'QQ';
  return '任意';
}

// Keep platform names and status labels consistent between overview and diagnostics.
export function channelStatuses(status) {
  const accounts = status?.telegram_accounts || [];
  const connected = accounts.filter((item) => item.connected).length;
  const telegramLabel = accounts.length
    ? `${connected}/${accounts.length} 在线`
    : status?.telegram_connected ? '在线' : '离线';
  const qqLabel = {
    running: '运行中',
    'not-started': '未启动',
    stopped: '已停止',
  }[status?.qq_status] || '连接异常';
  const weixin = status?.weixin;
  const weixinLabel = !weixin?.logged_in ? '未登录' : weixin.connected ? '已连接' : '连接中';
  function channel(name, enabled, label, healthy, hint) {
    if (!status) return { name, label: '状态未知', tone: 'neutral', hint: '' };
    if (!enabled) return { name, label: '未启用', tone: 'neutral', hint: '查看配置' };
    return { name, label, tone: healthy ? 'good' : 'warning', hint };
  }
  return {
    telegram: channel('Telegram', status?.telegram_enabled !== false, telegramLabel,
      accounts.length ? connected === accounts.length : status?.telegram_connected, '监听账号'),
    qq: channel('QQ 机器人', status?.qq_enabled, qqLabel, status?.qq_status === 'running', 'WebSocket'),
    weixin: channel('个人微信', weixin?.enabled, weixinLabel, weixin?.connected, `${weixin?.contacts ?? 0} 位联系人`),
  };
}

export function pageHeader(kicker, title, body, actionHtml = '') {
  return `
    <header class="page-header">
      <div>
        ${kicker ? `<p class="kicker">${escapeHtml(kicker)}</p>` : ''}
        <h1>${escapeHtml(title)}</h1>
        ${body ? `<p>${escapeHtml(body)}</p>` : ''}
      </div>
      ${actionHtml ? `<div class="header-actions">${actionHtml}</div>` : ''}
    </header>
  `;
}

export function emptyState(title, body, actionHtml = '') {
  return `
    <section class="empty-state">
      <div class="radar-dot"></div>
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(body)}</p>
      ${actionHtml}
    </section>
  `;
}

const navIcons = {
  dashboard: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  rules: 'M4 5h10m0 0-3-3m3 3-3 3 M20 19H10m0 0 3-3m-3 3 3 3 M4 5v10a4 4 0 0 0 4 4 M20 19V9a4 4 0 0 0-4-4',
  subscriptions: 'M4 4a16 16 0 0 1 16 16 M4 10a10 10 0 0 1 10 10 M5.5 17a1.5 1.5 0 1 1 0 3 1.5 1.5 0 1 1 0-3',
  logs: 'M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h4',
  system: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zm6 10h4v4h-4z',
};

export function navItem(id, label, icon, active) {
  return `<button type="button" class="nav-item ${active ? 'active' : ''}" data-route="${id}"${active ? ' aria-current="page"' : ''}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icon}"/></svg>${escapeHtml(label)}
  </button>`;
}

export function renderShell(inner, state) {
  const nav = [
    ['dashboard', '总览'],
    ['rules', '规则'],
    ['subscriptions', '订阅'],
    ['logs', '日志'],
    ['system', '系统'],
  ]
    .map(([id, label]) => navItem(id, label, navIcons[id], state.route === id))
    .join('');
  const name = state.me?.user?.display_name || '管理员';
  return `
    <div class="app-frame" data-page="${escapeHtml(state.route)}">
      <aside class="side-rail">
        <div class="brand">
          <b>TGQQ</b>
          <span>Forwarder</span>
        </div>
        <nav aria-label="主导航">${nav}</nav>
        ${state.route === 'system' ? '' : renderModeToggle()}
        <footer>
          <span>操作者</span>
          <strong>${escapeHtml(name)}</strong>
        </footer>
      </aside>
      <main class="workspace">
        ${state.error ? errorBanner(state.error) : ''}
        ${inner}
      </main>
    </div>
  `;
}

export function errorBanner(error) {
  const message = error?.message || String(error || '未知错误');
  const code = error?.code ? ` · ${error.code}` : '';
  return `<div class="error-banner" role="alert">请求失败${escapeHtml(code)}：${escapeHtml(message)}</div>`;
}

export function updateNotice(node, notice) {
  const text = notice?.text || '';
  if (node.textContent !== text) node.textContent = text;
  node.classList.toggle('action-error', Boolean(notice?.error));
}

export function ruleTargetsOf(rule) {
  if (Array.isArray(rule?.targets) && rule.targets.length) return rule.targets;
  return [{
    platform: rule?.target_platform || 'qq',
    target_type: rule?.qq_target_type || 'group',
    target_id: rule?.qq_target_id || '',
    guild_id: rule?.qq_guild_id || '',
    channel_id: rule?.qq_channel_id || '',
    enabled: true,
  }];
}

export function ruleCard(rule) {
  const targets = ruleTargetsOf(rule);
  const first = targets[0];
  const route = `${platformLabel(rule.source_platform)} ${rule.source_chat_id ?? '*'} → ${platformLabel(first.platform)} ${short(first.target_id)}`;
  const match = rule.match_mode === 'all' ? '全部消息' : rule.match_mode === 'regex'
    ? `正则 · ${rule.text_include_regex || '—'}` : `关键词 · ${(rule.keywords || []).join('、') || '—'}`;
  const name = escapeHtml(rule.name);
  const id = escapeHtml(rule.id);
  return `
    <article class="rule-card entry" data-rule-id="${id}">
      <button type="button" class="entry-main" data-action="edit" data-id="${id}" aria-label="编辑规则：${name}">
        <span class="entry-title"><strong>${name}</strong>${statusPill(rule.enabled ? '启用' : '停用', rule.enabled ? 'good' : 'muted')}</span>
        <span class="entry-route"><span>${escapeHtml(route)}</span>${targets.length > 1 ? `<b>+${targets.length - 1}</b>` : ''}</span>
        <span class="entry-note">${escapeHtml(match)}</span>
      </button>
      <details class="entry-more">
        <summary aria-label="${name} 的详情与操作" data-id="${id}">⋯</summary>
        <div class="entry-info">
          <small>#${id} · P${escapeHtml(rule.priority)} · ${targets.length} 个目标</small>
          <div class="rule-route">
            <code>${platformLabel(rule.source_platform)} · ${escapeHtml(rule.source_account_id ?? '*')} · ${escapeHtml(rule.source_chat_id ?? '*')}</code>
            <span>→</span>
            ${targets.map((item) => `<code>${platformLabel(item.platform)} ${escapeHtml(item.target_type)}:${escapeHtml(item.target_id)}${item.enabled === false ? '（停用）' : ''}</code>`).join('')}
          </div>
          <div class="muted">${escapeHtml(match)}</div>
          <div class="card-actions">
            <button type="button" data-action="duplicate" data-id="${id}">复制</button>
            <button type="button" data-action="toggle" data-id="${id}" data-enabled="${!rule.enabled}">${rule.enabled ? '停用' : '启用'}</button>
            <button type="button" class="danger" data-action="delete" data-id="${id}">删除</button>
          </div>
        </div>
      </details>
      <p class="action-notice" data-rule-notice role="status"></p>
    </article>
  `;
}
