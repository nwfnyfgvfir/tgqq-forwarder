export const platformGlyph = {
  telegram: '<path fill="currentColor" d="M2 11C6 9 19 3 21 3c1 0 1.3.6 1 2L19 20c-.2 1.2-1 1.3-1.9.8l-7-5.4c-.9-.65-.6-1 .2-1.6l7-6c.6-.6.2-.7-.4-.5l-9.4 6.1c-.65.4-1.2.3-1.9.1L2 12.2c-.7-.2-.7-.8 0-1.2"/>',
  qq: '<path fill="currentColor" d="M12 2c-5 0-6.5 4-6.5 8.2-.3.5-.5 1.1-.4 1.6C3.9 13.2 2.7 16.1 3 17c.2.9 1.6.4 2.5-1.1.2 1.4 1 2.6 2 3.2-1.6.4-2.1 1-1.8 1.7.4.8 4 1 6.3.3 2.1.9 5.9.5 6.3-.3.3-.7-.2-1.3-1.8-1.7 1-.6 1.8-1.8 2-3.2.9 1.5 2.3 2 2.5 1.1.3-.9-.9-3.8-2.1-5.2.1-.6-.1-1.1-.4-1.6C18.5 6 17 2 12 2Z"/>',
  weixin: '<path fill="currentColor" d="M5 13.5C-1 10 1 3 9 3c4 0 7 2 7.5 5-5 0-9 3-8.5 7L4 16ZM11 19c-5-6 5-13 10-7 2 3 1.5 5.5-1.5 7l.5 2-2.5-1c-2 .7-5 .5-6.5-1"/><g fill="var(--platform-color)"><circle cx="6.5" cy="7.5" r="1"/><circle cx="11" cy="7.5" r="1"/><circle cx="13.5" cy="13.5" r=".8"/><circle cx="18" cy="13.5" r=".8"/></g>',
};

export function platformIcon(platform) {
  return `<svg class="platform-icon platform-${platform}" viewBox="0 0 24 24" aria-hidden="true">${platformGlyph[platform]}</svg>`;
}

const actionPaths = {
  tune: 'M3 7h4m5 0h9M3 17h9m5 0h4M7 4h5v6H7zM12 14h5v6h-5z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6',
  refresh: 'M21 5v6h-6M3 19v-6h6M4 9a8.6 8.6 0 0 1 14-3l3 5M20 15a8.6 8.6 0 0 1-14 3l-3-5',
  close: 'M6 6l12 12M6 18 18 6',
  add: 'M5 12h14M12 5v14',
  addAccount: 'M15 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1M12.5 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM19 8v6m-3-3h6',
  login: 'M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M3 12h12M10 7l5 5-5 5',
  edit: 'M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1 1-5ZM14 6l4 4',
  qr: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM21 14v3M14 21h3m4-1v1',
  logout: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M9 12h12M16 7l5 5-5 5',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4v16l13-8Z',
};

export function actionIcon(name) {
  return `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${actionPaths[name]}"/></svg>`;
}

export function iconButton(name, label, attrs) {
  const text = escapeHtml(label);
  return `<button type="button" class="icon-button icon-${name}" aria-label="${text}" title="${text}" ${attrs}>${actionIcon(name)}</button>`;
}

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
  const accounts = (status?.telegram_accounts || []).filter((item) => item.enabled !== false);
  const pending = accounts.filter((item) => item.login_required).length;
  const connected = accounts.filter((item) => item.connected).length;
  const telegramLabel = accounts.length
    ? `${connected}/${accounts.length} ${accounts.some((item) => item.waiting_for_others) ? '已授权' : '在线'}`
    : status?.telegram_connected ? '在线' : '离线';
  const qqMissing = status?.qq_config && (!status.qq_config.qq_bot_appid || !status.qq_secret_configured);
  const qqLabel = qqMissing ? '待配置' : {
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
  const qqAccounts = status?.qq_accounts;
  const wxAccounts = status?.weixin_accounts;
  function group(name, items, enabled, online) {
    const active = items.filter(enabled);
    const ready = active.filter(online);
    return channel(name, active.length, `${ready.length}/${items.length} 在线`,
      ready.length === active.length, `已启用 ${active.length} 个`);
  }
  return {
    telegram: channel('Telegram', status?.telegram_enabled !== false, telegramLabel,
      accounts.length ? connected === accounts.length : status?.telegram_connected,
      pending ? `${pending} 个账号待登录` : '监听账号'),
    qq: qqAccounts?.length > 1
      ? group('QQ 机器人', qqAccounts, item => item.config.qq_enabled, item => item.status === 'running')
      : channel('QQ 机器人', status?.qq_enabled, qqLabel, !qqMissing && status?.qq_status === 'running',
      qqMissing ? '配置机器人' : 'WebSocket'),
    weixin: wxAccounts?.length > 1
      ? group('个人微信', wxAccounts, item => item.enabled, item => item.connected)
      : channel('个人微信', weixin?.enabled, weixinLabel, weixin?.connected, `${weixin?.contacts ?? 0} 位联系人`),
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
      <svg class="empty-flight" viewBox="0 0 124 64" fill="none" aria-hidden="true">
        <path d="M6 47C22 31 54 40 41 49S27 40 56 35" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 4" stroke-linecap="round" opacity=".7"/>
        <path d="M49 26 94 8 78 50 68 36 59 41 60 31Z" fill="currentColor" opacity=".16"/>
        <path d="M49 26 94 8 78 50 66 34 94 8 60 31Z" fill="currentColor" opacity=".44"/>
        <path d="M49 26 94 8 78 50 66 34 94 8 60 31Z M60 31l-1 10 9-5" stroke="currentColor" stroke-linejoin="round" stroke-width="1.5"/>
        <path d="M35 13v8m-4-4h8m64 12v6m-3-3h6M88 55h4m-2-2v4" stroke="currentColor" stroke-linecap="round" stroke-width="1.7"/>
        <circle cx="110" cy="17" r="1.6" fill="currentColor"/><circle cx="49" cy="9" r="1.2" fill="currentColor"/>
      </svg>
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
    ${active ? '<i class="nav-slider" aria-hidden="true"></i>' : ''}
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
    .map(([id, label]) => navItem(id, label, navIcons[id], (state.route === 'studio' ? 'rules' : state.route) === id))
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
            ${targets.map((item) => `<code>${platformLabel(item.platform)}${item.account_id ? ` · ${escapeHtml(item.account_id)}` : ''} ${escapeHtml(item.target_type)}:${escapeHtml(item.target_id)}${item.enabled === false ? '（停用）' : ''}</code>`).join('')}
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
