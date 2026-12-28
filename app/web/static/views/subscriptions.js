import { api } from '../api.js?v=20261214-tide';
import { emptyState, escapeHtml, formatDate, ruleTargetsOf, statusPill } from '../components.js?v=20261214-tide';
import { refreshRules, refreshSubscriptions, state } from '../state.js?v=20261214-tide';

const DEFAULT_TEMPLATE = '━━━━━━━━━━━━━━\n📡 {subscription_name}\n🕒 {published_at}\n\n# {title}\n\n{summary}\n\n┈┈┈┈┈┈┈┈┈┈┈┈┈┈\n🌐 译文\n{translation}\n\n🔗 {link}';
const ui = {
  draft: null,
  original: null,
  editId: null,
  editorLoading: false,
  editorSeq: 0,
  advanced: false,
  preview: null,
  previewStale: false,
  formError: '',
  formBusy: '',
  dialogs: [],
  searchSeq: 0,
  filters: { query: '', status: 'all', searching: false },
  history: null,
  listY: 0,
  channelPick: null,
  listenerHints: new Map(),
  noticeError: false,
  ruleSeq: 0,
  historySeq: 0,
  busy: new Map(),
  notices: new Map(),
  notice: '',
};

function activeView(view) {
  return view.isConnected ? view : document.querySelector('#subscriptions-view');
}

function errorText(error) {
  return error?.message || '请求失败，请重试';
}

function safeLink(url, label = url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `<a href="${escapeHtml(parsed.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label || url)}</a>`;
    }
  } catch { /* 无效链接只显示文本。 */ }
  return escapeHtml(label || url || '无链接');
}

function option(value, label, selected) {
  return `<option value="${escapeHtml(value)}" ${String(selected ?? '') === String(value) ? 'selected' : ''}>${escapeHtml(label)}</option>`;
}

const paths={refresh:'M21 5v6h-6M3 19v-6h6M4 9a8.6 8.6 0 0 1 14-3l3 5M20 15a8.6 8.6 0 0 1-14 3l-3-5',plus:'M5 12h14M12 5v14',search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6',feed:'M5 5a14 14 0 0 1 14 14M5 11a8 8 0 0 1 8 8M7 18a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',code:'m8 6-6 6 6 6m8-12 6 6-6 6M14 4 10 20',cloud:'M7 18h11a4 4 0 0 0 .2-8 7 7 0 0 0-13.5 1.5A3.3 3.3 0 0 0 7 18Z',book:'M12 6C9.5 3 5 4 2 5v14q5-2 10 0 5-2 10 0V5q-6-2-10 1Zm0 0v13',cube:'m12 2 9 5v10l-9 5-9-5V7Zm0 20V12L3 7m9 5 9-5',spark:'m12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6Z',info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.5',plane:'M21 3 3 10l7 3 3 7 8-17ZM10 13 21 3',edit:'m4 16 12-12q1.5-1.5 3 0l1 1q1.5 1.5 0 3L8 20l-5 1ZM14 6l4 4',more:'M5 12h.01M12 12h.01M19 12h.01',back:'m10 5-7 7 7 7M3 12h17',close:'M6 6l12 12M6 18 18 6',pause:'M8 5v14m8-14v14',play:'m7 4 12 8-12 8Z',trash:'M3 6h18m-15 0 1 15h10l1-15m-9 0V3h6v3m-5 4v7m4-7v7',filter:'M3 5h18l-7 8v6l-4 2v-8Z',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2'};
const icon=k=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${k==="more"?4:1.85}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`;
Object.assign(paths,{tick:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6',error:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 8v5m0 3h.01',down:'m6 9 6 6 6-6',right:'m9 5 7 7-7 7',stop:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM10 9v6m4-6v6',skip:'M5 12h14'});

function warnings(current) {
  const status = current.rssStatus;
  const notices = [];
  if (current.rssStatusError) notices.push(`RSS 状态读取失败：${errorText(current.rssStatusError)}。${status ? '以下为上次读取的状态。' : '发布状态暂不可确认。'}`);
  if (status) {
    if (!status.enabled) notices.push('RSS 功能已关闭：自动抓取与发布不会运行；仍可管理订阅和预览，检查与重试不可用。');
    if (!status.publisher_configured) notices.push('发布 Bot 未配置：可保存订阅、预览和检查抓取，但不会发布到 Telegram。');
    if (status.publishing_paused) notices.push('自动发布已暂停。手动试发仍会尝试将最新条目发送到目标频道。');
    if (!status.worker_running) notices.push('RSS 工作器未运行：已提交的检查与重试需等待工作器恢复。');
    if (!status.telegram_ready) notices.push('Telegram 监听尚未就绪：RSS 发布到频道后，TG → QQ 转发需等待监听账号连接。');
    if (status.last_worker_error) notices.push(`工作器错误：${status.last_worker_error}`);
  }

  if (current.rssSubscriptionsError) notices.push(`订阅读取失败：${errorText(current.rssSubscriptionsError)}。${current.rssSubscriptions.length?'保留上次列表。':'请刷新重试。'}`);
  return notices.length ? `<ul class="rss-warnings">${notices.map(t=>`<li>${escapeHtml(t)}</li>`).join('')}</ul>` : '';

}

const filters = [['all','全部'],['failed','失败'],['pending','待发'],['off','停用']];
const historyStates = {
  pending: ['warn','待发送'], sending: ['warn','发送中'], sent: ['ok','已发送'],
  failed: ['bad','失败'], skipped: ['skip','已跳过'],
};

function command(action, label, glyph = '', classes = 'sub-btn', attrs = '') {
  const text = escapeHtml(label);
  return `<button type="button" data-rss-action="${action}" class="${classes}" aria-label="${text}" title="${text}" ${attrs}>${glyph ? icon(glyph) : ''}${classes.includes('sub-mini') ? '' : text}</button>`;
}

function tinyStatus(tone, label) {
  const glyph = { bad:'error', warn:'clock', ok:'tick', off:'stop', skip:'skip' }[tone];
  return `<span class="sub-stat" data-tone="${tone}">${icon(glyph)}${escapeHtml(label)}</span>`;
}

function statusText(current) {
  const status = current.rssStatus;
  if (!status || current.rssStatusError) return tinyStatus('warn', current.rssLoading ? '读取中' : '状态未知');
  const ready = status.enabled && status.publisher_configured && status.worker_running && !status.publishing_paused && !status.last_worker_error;
  return tinyStatus(ready ? 'ok' : 'warn', ready ? '发布可用' : '需留意');
}

function sourceTone(sub) {
  if (!sub.enabled) return 'off';
  if (sub.failed_count || sub.last_error || sub.failure_count) return 'bad';
  return sub.pending_count || !sub.initialized ? 'warn' : 'ok';
}

function sourceStatus(sub) {
  const tone = sourceTone(sub);
  const label = !sub.enabled ? '已停用' : sub.failed_count ? `${sub.failed_count} 条失败`
    : tone === 'bad' ? '检查异常' : sub.pending_count ? `${sub.pending_count} 条待发`
    : !sub.initialized ? '待建基线' : `已发 ${sub.sent_count ?? 0} 条`;
  return tinyStatus(tone,label);
}

function matchesStatus(sub, key) {
  if (key === 'failed') return Boolean(sub.failed_count || sub.last_error || sub.failure_count);
  if (key === 'pending') return Boolean(sub.pending_count);
  if (key === 'off') return !sub.enabled;
  return true;
}

function worklist(current) {
  const query = ui.filters.query.trim().toLowerCase();
  const records = current.rssSubscriptions.filter(sub => [sub.name,sub.feed_title,sub.feed_url,sub.tg_chat_id].join(' ').toLowerCase().includes(query));
  const rank = { bad:0, warn:1, ok:2, off:3 };
  const visible = records.filter(sub => matchesStatus(sub,ui.filters.status))
    .sort((a,b) => rank[sourceTone(a)] - rank[sourceTone(b)]);
  const tabs = filters.map(([key,label]) => {
    const n = records.filter(sub => matchesStatus(sub,key)).length;
    return `<button type="button" data-rss-action="filter" data-filter="${key}" aria-pressed="${key === ui.filters.status}">${label}<b class="${key === 'failed' && n ? 'sub-bad' : ''}">${n}</b></button>`;
  }).join('');
  const totals = !query && ui.filters.status === 'all'
    ? `${visible.length} 个订阅源 · 已启用 ${visible.filter(sub=>sub.enabled).length} 个`
    : `显示 ${visible.length} / ${current.rssSubscriptions.length} 个订阅源`;
  return { visible, tabs, totals };
}

function hostname(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

function intervalLabel(seconds) {
  return seconds && seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds ?? '-'} 秒`;
}

function isChannel(id) {
  return /^-[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
}

// A shared channel is only a candidate, never a binding: the remaining rule
// predicates, listener and enabled state still apply at delivery time.
function sameChannel(rule, chat) {
  return isChannel(chat) && String(rule.source_chat_id) === String(chat)
    && (!rule.source_platform || rule.source_platform === 'telegram')
    && (!rule.source_chat_type || rule.source_chat_type === 'channel')
    && ruleTargetsOf(rule).some(target => target.platform === 'qq');
}

function candidateRules(sub) {
  return state.rules.filter(rule => sameChannel(rule, sub.tg_chat_id));
}

function rowIcon(sub) {
  const color = ['var(--link)','var(--warning)','var(--good)'][Number(sub.id) % 3] || 'var(--link)';
  return `<span class="sub-icon" style="--icon:${color}">${icon('feed')}</span>`;
}

function card(sub, current) {
  const id = String(sub.id), open = ui.history?.id === id;
  const expanded = `aria-expanded="${open}"`;
  const canQueue = current.rssStatus?.enabled !== false && sub.enabled;
  const retry = canQueue && sub.failed_count > 0;
  const act = !sub.enabled ? command('toggle','启用','','sub-link') :
    retry ? command('retry',`重试 ${sub.failed_count} 条`,'','sub-link sub-bad') :
    canQueue ? command('check','立即检查','','sub-link') : '';
  const notice = ui.notices.get(id);
  const error = sub.last_error || (sub.failed_count ? '有消息发送失败' : sub.failure_count ? '上次检查异常' : '');
  return `<article class="sub-row" data-rss-id="${escapeHtml(id)}" data-tone="${sourceTone(sub)}" ${open ? 'data-open' : ''} aria-busy="${ui.busy.has(id)}">
    <button type="button" class="sub-main" data-rss-action="history" ${expanded} aria-label="${escapeHtml(sub.name)}，${open?'收起':'查看'}详情和历史">
      <span class="sub-label">${rowIcon(sub)}<strong>${escapeHtml(sub.name)}<small class="sub-wide">${escapeHtml(hostname(sub.feed_url))}</small></strong></span>
      <span class="sub-target sub-cut">${escapeHtml(sub.tg_chat_id)}</span>
      <span class="sub-time">${sub.last_checked_at ? escapeHtml(formatDate(sub.last_checked_at)) : '未检查'}<small class="sub-wide">${sub.enabled ? `每 ${escapeHtml(intervalLabel(sub.interval_seconds))}` : '暂停检查'}</small></span>
      ${sourceStatus(sub)}<span class="sub-arrow">${icon('right')}</span>
    </button>
    <div class="sub-commands sub-wide">${act}${command('edit','编辑订阅','edit','sub-btn sub-mini')}${command('history',open?'收起历史':'查看历史','down','sub-btn sub-mini',expanded)}</div>
    ${error && sub.enabled ? `<div class="sub-hint"><span class="sub-cut">${escapeHtml(error)}</span>${retry ? command('retry',`重试 ${sub.failed_count} 条`,'refresh') : ''}</div>` : ''}
    <p data-rss-notice role="status" class="${notice?.error ? 'rss-error-text' : 'muted'}">${escapeHtml(ui.busy.get(id) || notice?.text)}</p>
    ${open ? detail(sub,canQueue,retry) : ''}
  </article>`;
}

function detail(sub,canQueue,retry) {
  const n = candidateRules(sub).length;
  const link = !isChannel(sub.tg_chat_id) ? '改用数字 ID' : n ? `同频道 QQ 规则 ${n}` : '配置 QQ 转发';
  const check = canQueue ? command('check','立即检查','refresh','sub-btn' + (retry ? '' : ' sub-narrow')) : '';
  return `<div class="sub-expanded">
    <div class="sub-nav sub-narrow">${command('close-history','订阅列表','back','sub-link')}${command('more','更多操作','more','sub-btn sub-mini')}</div>
    <div class="sub-pane">
      <div class="sub-side">
        <div class="sub-heading sub-narrow">${rowIcon(sub)}<div><h2>${escapeHtml(sub.name)}</h2><small>${escapeHtml(hostname(sub.feed_url))}</small></div></div>
        <div class="sub-title sub-wide"><h3>发布设置</h3>${command('more','更多操作','more','sub-link')}</div>
        <div class="sub-move">${icon('plane')}<span class="sub-cut">${escapeHtml(sub.tg_chat_id)}</span>${command('rule',link,'','sub-link')}</div>
        <div class="sub-extra"><span>${sub.enabled ? `每 ${escapeHtml(intervalLabel(sub.interval_seconds))}检查` : '已停用'}</span><span>·</span><span>${sub.initialized ? `上次检查：${escapeHtml(formatDate(sub.last_checked_at))}` : '等待首次建立基线'}</span></div>
        <div class="sub-stats"><span>已发<b>${Number(sub.sent_count ?? 0)}</b></span><span>待发<b>${Number(sub.pending_count ?? 0)}</b></span><span>失败<b class="${sub.failed_count?'sub-bad':''}">${Number(sub.failed_count ?? 0)}</b></span></div>
        ${sub.failed_count || sub.last_error ? `<div class="sub-note"><span>${escapeHtml(sub.last_error || '有消息发送失败')}</span>${retry ? command('retry',`重试 ${sub.failed_count} 条`,'','sub-btn sub-retry sub-narrow') : ''}</div>` : ''}
        <div class="sub-option">${command('edit','编辑订阅','edit','sub-btn sub-narrow')}${sub.enabled ? check : command('toggle','启用订阅','play','sub-btn sub-narrow')}</div>
        <details class="sub-extra-table" data-disclosure="source"><summary>订阅地址与过滤条件</summary>
          <small>#${escapeHtml(sub.id)} · ${escapeHtml(sub.feed_title || sub.name)}</small>
          <small>${safeLink(sub.feed_url)}</small><small>目标：${escapeHtml(sub.tg_chat_id)}</small>
          <small>${sub.initialized ? '基线已建立' : '等待建立基线'} · 连续失败 ${Number(sub.failure_count ?? 0)} 次</small>
          <small>最近成功 ${escapeHtml(formatDate(sub.last_success_at))} · 下次检查 ${escapeHtml(formatDate(sub.next_check_at))}</small>
          <small>包含：${escapeHtml(sub.include_keywords?.join('、') || '全部')} · 排除：${escapeHtml(sub.exclude_keywords?.join('、') || '无')}</small>
        </details>
      </div>
      <div class="sub-history">
        <div class="sub-title"><h3>条目历史</h3>${command('refresh-history','刷新历史','refresh','sub-link sub-mini')}</div>
        <div id="rss-history-slot">${historyHtml()}</div>
      </div>
    </div>
  </div>`;
}

function historyHtml() {
  const history = ui.history;
  if (!history) return '';
  const entries = history.entries.map(entry => {
    const [tone,label] = historyStates[entry.status] ?? ['skip',entry.status];
    return `<details data-disclosure="entry-${escapeHtml(entry.id)}">
      <summary>${tinyStatus(tone,label)}<span class="sub-cut">${escapeHtml(entry.title || '无标题')}</span><small class="sub-wide">${escapeHtml(formatDate(entry.published_at))}</small>${icon('down')}</summary>
      <div class="sub-record"><b>${escapeHtml(entry.title || '无标题')}</b>
        ${safeLink(entry.link)}
        <span>#${escapeHtml(entry.id)} · 发布 ${escapeHtml(formatDate(entry.published_at))} · 尝试 ${Number(entry.attempts ?? 0)} 次</span>
        <span>创建 ${escapeHtml(formatDate(entry.created_at))} · 发送 ${escapeHtml(formatDate(entry.sent_at))} · TG 消息 ${escapeHtml(entry.tg_message_id ?? '-')}</span>
        ${entry.skip_reason ? `<span>跳过原因：${escapeHtml(entry.skip_reason)}</span>` : ''}
        ${entry.last_error ? `<span class="rss-error-text">${escapeHtml(entry.last_error)}</span>` : ''}
      </div></details>`;
  }).join('');
  return `<small>最近 50 条 · 手动刷新</small>
    ${history.loading ? '<p role="status">正在读取条目…</p>' : ''}
    ${history.error ? `<p class="rss-error-text" role="alert">${escapeHtml(history.error)}</p>` : ''}
    ${entries || (!history.loading && !history.error ? '<p class="sub-empty">暂无条目</p>' : '')}`;
}


function listBody(visible, current) {
  if (visible.length) return visible.map(sub => card(sub,current)).join('');
  if (current.rssSubscriptions.length) return emptyState('没有符合条件的订阅', '试试其他关键词或订阅状态。', command('clear','清除筛选','','sub-link'));
  if (current.rssLoading) return '<p class="sub-empty" role="status">正在加载 RSS 订阅…</p>';
  if (current.rssSubscriptionsError) return '<p class="sub-empty">请刷新列表重试。</p>';
  return emptyState('还没有 RSS 订阅', '默认从下一篇新文章开始推送。', command('new','添加第一个订阅','','sub-link'));
}

function dropHistory() {
  ui.historySeq++;
  ui.history = null;
}

function subscriptionView(root) {
  return root.matches?.('#subscriptions-view') ? root : root.querySelector('#subscriptions-view');
}

function onMobile(view) {
  return view.clientWidth < 760;
}

function entry(view, id) {
  return Array.from(view.querySelectorAll('[data-rss-id]')).find(node => node.dataset.rssId === String(id));
}

// Never re-render the editor or query field while refreshing the worklist.
// Keep expanded history rows and keyboard focus even if a row changes rank.
function replaceDetails(slot, html) {
  const expanded = new Set(Array.from(slot.querySelectorAll('details[open][data-disclosure]'), n => n.dataset.disclosure));
  const summary = document.activeElement?.closest?.('[data-disclosure]')?.dataset.disclosure;
  slot.innerHTML = html;
  for (const item of slot.querySelectorAll('details[data-disclosure]')) {
    item.open = expanded.has(item.dataset.disclosure);
    if (summary && summary === item.dataset.disclosure) item.querySelector('summary').focus({preventScroll:true});
  }
}

function restoreRow(view, id, action = 'history') {
  const row = entry(view,id);
  const fallback = view.querySelector('.sub-filters [aria-pressed="true"]');
  const buttons = Array.from(row?.querySelectorAll('button') || []).filter(b => !b.disabled && b.getClientRects().length);
  const target = buttons.find(b => b.dataset.rssAction === action) || buttons[0] || fallback;
  target?.focus({ preventScroll:true });
}

function paintNotice(view, text = ui.notice, error = false) {
  ui.notice = text;
  ui.noticeError = error;
  if (!view) return;
  const node = view.querySelector('#rss-page-notice');
  node.classList.toggle('rss-error-text', error);
  node.textContent = text;
}

function replaceList(view, current) {
  const active = document.activeElement;
  const slot = view.querySelector('#rss-list-slot');
  const focus = slot.contains(active) ? active.closest('[data-rss-id]')?.dataset.rssId : null;
  const {visible, tabs, totals} = worklist(current);
  const lost = ui.history && !visible.some(sub => String(sub.id) === ui.history.id);
  if (lost) dropHistory();
  view.toggleAttribute('data-detail', Boolean(ui.history));
  const filtersNode = view.querySelector('.sub-filters');
  const filterFocus = filtersNode.contains(active);
  filtersNode.innerHTML = tabs;
  view.querySelector('#rss-total').textContent = totals;
  replaceDetails(slot, listBody(visible,current));
  if (filterFocus) filtersNode.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  if (focus && !active.closest('[data-disclosure]')) restoreRow(view,focus,active.dataset.rssAction);
  if (lost && !view.querySelector('dialog[open]')) {
    restoreRow(view,null);
    window.scrollTo(0,ui.listY);
  }
}

export function renderSubscriptions(current) {
  const {visible,tabs,totals} = worklist(current);
  if (ui.history && !visible.some(sub => String(sub.id) === ui.history.id)) dropHistory();
  return `<div id="subscriptions-view" class="subscriptions-view" ${ui.history ? 'data-detail' : ''}>
    <header class="sub-top">
      <div class="sub-actions"><h1>RSS 订阅</h1><button type="button" class="sub-link" data-rss-action="help" title="发布与 QQ 转发说明"><span id="rss-service">${statusText(current)}</span>${icon('info')}</button></div>
      <div class="sub-actions">${command('refresh','刷新列表','refresh','sub-btn sub-mini')}${command('new','新增订阅','plus','sub-btn sub-mini')}</div>
    </header>
    <p id="rss-page-notice" class="${ui.noticeError?'rss-error-text':'muted'}" role="status" tabindex="-1">${escapeHtml(ui.notice)}</p>
    <section class="sub-sources sub-surface" aria-label="订阅源列表">
      <div class="sub-tools" ${ui.filters.searching || ui.filters.query ? 'data-search' : ''}>
        <div class="sub-filters" role="group" aria-label="按状态筛选订阅源，数字为订阅源数量">${tabs}</div>
        ${command('find',ui.filters.searching?'关闭搜索':'搜索订阅',ui.filters.searching?'close':'search','sub-mini sub-find',`aria-expanded="${ui.filters.searching}" aria-controls="sub-searching"`)}
        <label class="sub-search" id="sub-searching">${icon('search')}<input type="search" id="sub-search" aria-label="搜索订阅名称、地址或目标频道" value="${escapeHtml(ui.filters.query)}" placeholder="搜索名称、地址或频道" autocomplete="off"></label>
      </div>
      <div class="sub-headrow"><span>订阅源</span><span>Telegram 频道</span><span>上次检查</span><span>发布状态</span><span>操作</span></div>
      <div id="rss-list-slot">${listBody(visible,current)}</div>
      <footer class="sub-foot"><span id="rss-total" aria-live="polite">${totals}</span><span>失败、待发优先</span></footer>
    </section>
    <dialog class="sub-dialog" id="rss-editor-slot" aria-label="订阅编辑器"></dialog>
    <dialog class="sub-dialog" id="rss-command-slot" aria-labelledby="rss-command-title"></dialog>
  </div>`;
}

export function canRefreshSubscriptions(root) {
  const view = subscriptionView(root);
  return Boolean(view && !ui.draft && !ui.editorLoading && !ui.history && !ui.busy.size
    && !view.querySelector('dialog[open]') && !view.contains(document.activeElement));
}

export function updateSubscriptions(root, current, patch = {}) {
  const view = subscriptionView(root);
  if (!view) return;
  view.querySelector('#rss-service').innerHTML = statusText(current);
  const details = view.querySelector('#rss-status');
  if (details) details.innerHTML = warnings(current);
  const refresh = view.querySelector('[data-rss-action="refresh"]');
  refresh.disabled = current.rssLoading;
  refresh.setAttribute('aria-label',current.rssLoading?'正在刷新':'刷新列表');
  if (ui.busy.size || ui.draft || ui.editorLoading || view.querySelector('dialog[open]')) return;
  if (patch.rssLoading === true && current.rssSubscriptions.length) return;
  replaceList(view,current);
}

function closeHistory(view) {
  const id = ui.history?.id;
  const y = ui.listY;
  dropHistory();
  replaceList(view,state);
  restoreRow(view,id);
  if (onMobile(view)) window.scrollTo(0,y);
}

export function reportSubscriptionRuleResult(saved, notice) {
  const text = notice?.text || `已保存规则「${saved.name}」。`;
  if (ui.history) ui.notices.set(ui.history.id, { text });
  else paintNotice(null,text);
}

function commands(view, heading, content) {
  const popup = view.querySelector('#rss-command-slot');
  popup.innerHTML = `<div class="sub-modal-head sub-between"><h2 id="rss-command-title">${escapeHtml(heading)}</h2>${command('dismiss','关闭','close','sub-btn sub-mini')}</div><div class="sub-modal-body">${content}</div>`;
  if (!popup.open) popup.showModal();
  popup.scrollTop = 0;
  popup.querySelector('button').focus({preventScroll:true});
}

function dismiss(view) {
  ui.ruleSeq++;
  const popup = view.querySelector('#rss-command-slot');
  if (popup.open) popup.close();
  popup.replaceChildren();
}

export function handleSubscriptionBack(root) {
  const view = subscriptionView(root);
  if (!view) return false;
  if (view.querySelector('#rss-command-slot').open) dismiss(view);
  else if (ui.draft || ui.editorLoading) {
    if (ui.formBusy) return true;
    const defaults = formDefaults(ui.original || {});
    const dirty = ui.draft && Object.keys(defaults).some(key => key !== 'listener_account' && defaults[key] !== ui.draft[key]);
    if (dirty) {
      commands(view,'放弃未保存的修改？',`<div class="sub-actions">${command('dismiss','继续编辑')}${command('discard','放弃修改','','sub-btn sub-bad')}</div>`);
    } else closeEditor(view);
  } else if (ui.history) closeHistory(view);
  else return false;
  return true;
}

function formDefaults(subscription = {}) {
  return {
    name: subscription.name ?? '',
    feed_url: subscription.feed_url ?? '',
    tg_chat_id: String(subscription.tg_chat_id ?? ''),
    enabled: subscription.enabled ?? true,
    interval_seconds: String(subscription.interval_seconds ?? 600),
    initial_policy: subscription.initial_policy ?? 'skip',
    initial_count: String(subscription.initial_count ?? 3),
    include_keywords: (subscription.include_keywords || []).join(', '),
    exclude_keywords: (subscription.exclude_keywords || []).join(', '),
    message_template: subscription.message_template ?? DEFAULT_TEMPLATE,
    max_summary_length: String(subscription.max_summary_length ?? 600),
    translate: subscription.translate ?? true,
    translation_detection: subscription.translation_detection ?? 'local',
    listener_account: '',
  };
}

function previewEntryHtml(entry) {
  const decisions = (entry.translation_decisions || []).map((decision) => {
    const field = decision.field === 'title' ? '标题' : '摘要';
    const source = { ai: 'AI 判断', local: '本地判断', fallback: '回退本地' }[decision.source] || '翻译判断';
    return `<p class="muted">${field} · ${source}：${decision.needs_translation ? '需要翻译' : '无需翻译'}${decision.reason ? ` · ${escapeHtml(decision.reason)}` : ''}</p>`;
  }).join('');
  return `<article class="rss-preview-entry">
    <div class="rss-entry-heading"><strong>${escapeHtml(entry.title || '无标题')}</strong>${statusPill(entry.matches ? '匹配' : '不匹配', entry.matches ? 'good' : 'muted')}</div>
    <p>${safeLink(entry.link)} · ${escapeHtml(formatDate(entry.published_at))}</p>
    ${entry.summary ? `<p class="rss-summary">${escapeHtml(entry.summary)}</p>` : ''}
    ${decisions}
    ${entry.translated_title || entry.translated_summary ? `<div class="rss-translation"><p class="muted">译文</p>${entry.translated_title ? `<p><strong>${escapeHtml(entry.translated_title)}</strong></p>` : ''}${entry.translated_summary ? `<p class="rss-summary">${escapeHtml(entry.translated_summary)}</p>` : ''}</div>` : ''}
    <pre>${escapeHtml(entry.rendered_text || '')}</pre>
  </article>`;
}

function previewHtml() {
  if (!ui.preview) return '<p class="muted">使用当前完整配置抓取并渲染预览，不保存订阅、不建立基线，也不发送消息。</p>';
  return `<p class="muted">${ui.previewStale ? '配置已变化，请重新预览。以下为上一次结果。' : '仅预览：没有保存或发送。'}</p>
    <h3>${escapeHtml(ui.preview.feed_title || '未命名订阅源')}</h3>
    ${(ui.preview.warnings || []).length ? `<ul class="rss-warnings">${ui.preview.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : ''}
    ${(ui.preview.entries || []).length ? ui.preview.entries.map(previewEntryHtml).join('') : '<p class="muted">该订阅源当前没有条目。</p>'}`;
}

function editor(current) {
  if (ui.editorLoading) return `<section class="panel sub-between" role="status">正在读取完整订阅配置… ${command('cancel','关闭编辑器','close','sub-btn sub-mini')}</section>`;
  if (!ui.draft) return '';
  const draft = ui.draft;
  return `<section class="rss-editor" aria-labelledby="rss-editor-title">
    <div class="sub-modal-head sub-between"><h2 id="rss-editor-title">${ui.editId === null ? '新建订阅' : `编辑订阅 #${escapeHtml(ui.editId)}`}</h2>${command('cancel','关闭编辑器','close','sub-btn sub-mini',ui.formBusy ? 'disabled' : '')}</div>
    <form id="rss-form" novalidate aria-busy="${Boolean(ui.formBusy)}">
      <fieldset class="sub-modal-body" ${ui.formBusy ? 'disabled' : ''}>
        <div class="grid-2">
          <label for="rss-name">订阅名称（必填）<input id="rss-name" name="name" required minlength="1" maxlength="120" value="${escapeHtml(draft.name)}" /></label>
          <label for="rss-feed-url">RSS 地址（必填）<input id="rss-feed-url" name="feed_url" type="url" required value="${escapeHtml(draft.feed_url)}" aria-describedby="rss-feed-help rss-feed-change" placeholder="输入 http(s) RSS 地址" /></label>
        </div>
        <p id="rss-feed-help" class="muted">仅支持 http / https。订阅源内容以文本展示，不执行 Feed HTML。</p>
        <p id="rss-feed-change" class="rss-warnings" hidden>修改 Feed URL 会重建基线，旧的未完成条目将跳过。</p>
        <div class="rss-target-block">
          <label for="rss-chat-id">Telegram 目标频道（必填）<input id="rss-chat-id" name="tg_chat_id" required value="${escapeHtml(draft.tg_chat_id)}" aria-describedby="rss-target-help rss-target-change" placeholder="输入 ID、@用户名或频道名称" /></label>
          <div class="rss-channel-picker">
            <label for="rss-listener-account">监听账号<select id="rss-listener-account" name="listener_account">${option('', '任意监听账号', draft.listener_account)}${(current.status?.telegram_accounts?.map(item => item.id) || current.options?.telegram_account_ids || []).map((account) => option(account, account, draft.listener_account)).join('')}</select></label>
            ${command('search','搜索频道','search','sub-btn sub-mini')}
          </div>
          <div id="rss-dialog-results" class="choice-list" role="status"></div>
          <p id="rss-target-help" class="muted"></p>
          <p id="rss-target-change" class="rss-warnings" hidden>修改目标后，待发送条目会走新目标；已发布条目不会重发。</p>
        </div>
        <label class="switch-line" for="rss-enabled"><input id="rss-enabled" name="enabled" type="checkbox" ${draft.enabled ? 'checked' : ''} /> 保存后启用订阅</label>
        <p id="rss-initial-help" class="muted"></p>
        <details id="rss-advanced" class="rss-disclosure" ${ui.advanced ? 'open' : ''}><summary>检查频率与首次发布</summary>
          <div class="grid-2"><label for="rss-interval">检查间隔（秒）<input id="rss-interval" name="interval_seconds" type="number" required min="60" max="86400" step="1" value="${escapeHtml(draft.interval_seconds)}" /></label><label for="rss-initial-policy">首次处理策略<select id="rss-initial-policy" name="initial_policy">${option('skip', '只建立基线（默认）', draft.initial_policy)}${option('latest', '发送最近 N 条', draft.initial_policy)}</select></label></div>
          <label id="rss-initial-count-label" for="rss-initial-count">首次发送数量（1–20 条）<input id="rss-initial-count" name="initial_count" type="number" required min="1" max="20" step="1" value="${escapeHtml(draft.initial_count)}" /></label>
        </details>
        <details class="rss-disclosure"><summary>关键词、翻译与消息模板</summary>
          <div class="grid-2"><label for="rss-include">包含关键词<textarea id="rss-include" name="include_keywords" rows="2">${escapeHtml(draft.include_keywords)}</textarea></label><label for="rss-exclude">排除关键词<textarea id="rss-exclude" name="exclude_keywords" rows="2">${escapeHtml(draft.exclude_keywords)}</textarea></label></div>
          <p class="muted">关键词用逗号、中文逗号、分号或换行分隔；包含列表留空则不过滤包含关键词。</p>
          <label for="rss-summary-length">摘要最大长度（字符）<input id="rss-summary-length" name="max_summary_length" type="number" required min="100" max="2000" step="1" value="${escapeHtml(draft.max_summary_length)}" /></label>
          <label class="switch-line" for="rss-translate"><input id="rss-translate" name="translate" type="checkbox" ${draft.translate ? 'checked' : ''} /> 翻译成中文（仅翻译有需要的内容；译文显示在原文下方）</label>
          <label for="rss-translation-detection">翻译判断<select id="rss-translation-detection" name="translation_detection" aria-describedby="rss-translation-detection-help">${option('local', '本地规则（不额外请求 AI）', draft.translation_detection)}${option('ai', 'AI 语义判断（推荐中英混排、技术内容）', draft.translation_detection)}</select></label>
          <p id="rss-translation-detection-help" class="muted">AI 会区分外语正文与产品名、代码、链接，按字段判断是否需要翻译；复用已有翻译接口和模型，可能增加少量调用。超时或异常自动回退本地规则。预览会显示判断结果和原因。</p>
          <label for="rss-template">消息模板<textarea id="rss-template" name="message_template" required rows="10">${escapeHtml(draft.message_template)}</textarea></label>
          <p id="rss-keywords-hint" class="muted"></p>
          <details><summary>模板变量说明</summary><p class="muted">默认变量：<code>{feed_title}</code>、<code>{subscription_name}</code>、<code>{title}</code>、<code>{published_at}</code>、<code>{summary}</code>、<code>{translation}</code>、<code>{keywords}</code>、<code>{link}</code>。<code>{keywords}</code> 是本条命中的包含关键词（顿号分隔）；仅在模板中使用时显示。<code>{published_at}</code> 渲染为本地时间（如 2026-10-13 08:30）。某一行引用的占位符全为空时整行省略，空行分隔的整段全为空时整段省略——所以可以放心给可选字段加 <code>🕒</code> 这类前缀，源里没时间、没译文时不会留下孤立图标。<code># {title}</code> 里的 <code>#</code> 在转发到 QQ 时会渲染成一号标题（<code>##</code> 为二号），在 Telegram 里按原样显示。<code>{translation}</code> 为译文，只包含模板里写到的原文字段（没写 <code>{title}</code> 就不翻译标题），会排在原文下方。QQ 转发规则使用 <code>{text}</code> 保留发布内容。</p></details>
        </details>
        <p id="rss-form-error" class="rss-error-text" role="alert">${escapeHtml(ui.formError)}</p>
        <section class="rss-preview" aria-labelledby="rss-preview-title"><h3 id="rss-preview-title">抓取与消息预览</h3><div id="rss-preview-result" aria-live="polite">${previewHtml()}</div></section>
      </fieldset>
      <div class="sub-actions sub-modal-actions">
        <button type="button" class="sub-btn" data-rss-action="preview" title="预览，不保存、不发送">${ui.formBusy === 'preview' ? '正在预览…' : '预览'}</button>
        <button type="submit" class="sub-btn sub-primary">${ui.formBusy === 'save' ? '正在保存…' : ui.editId === null ? '创建订阅' : '保存配置'}</button>
      </div>
    </form>
  </section>`;
}

function syncDraft(form) {
  if (!ui.draft) return;
  const checkboxes = ['enabled', 'translate'];
  Object.keys(ui.draft).forEach((name) => {
    const control = form.elements.namedItem(name);
    if (control) ui.draft[name] = checkboxes.includes(name) ? control.checked : control.value;
  });
}

function updateFormHints(form) {
  if (!ui.draft) return;
  const latest = ui.draft.initial_policy === 'latest';
  form.querySelector('#rss-initial-count-label').hidden = !latest;
  form.elements.initial_count.disabled = !latest || Boolean(ui.formBusy);
  form.elements.translation_detection.disabled = !ui.draft.translate || Boolean(ui.formBusy);
  form.querySelector('#rss-initial-help').textContent = latest ? '首次建立基线时，将最近 N 条加入发送队列；后续只处理新条目。' : '首次只建立去重基线，不发送已有文章；之后检查发现的新条目才进入发送队列。';
  form.querySelector('#rss-feed-change').hidden = !ui.original || ui.draft.feed_url.trim() === ui.original.feed_url;
  form.querySelector('#rss-target-change').hidden = !ui.original || ui.draft.tg_chat_id.trim() === String(ui.original.tg_chat_id);
  const chat = ui.draft.tg_chat_id.trim();
  form.querySelector('#rss-target-help').textContent = chat.startsWith('@')
    ? '@用户名可用于发布。转发到 QQ 需数字 ID，请搜索并选择频道。'
    : ui.channelPick?.channel === chat
      ? `已选 ${ui.channelPick.name} · ${ui.channelPick.account || '任意监听账号'}。监听账号只用于搜索，新增规则时可调整。`
      : '可直接填负整数频道 ID 或 @用户名，也可输入名称搜索监听账号可见的频道。选择后填入数字 ID。';
  const keywordHint = form.querySelector('#rss-keywords-hint');
  if (keywordHint) {
    const usesPlaceholder = /\{keywords\}/.test(ui.draft.message_template || '');
    const count = (ui.draft.include_keywords || '').split(/[,，;；\r\n]+/).map((item) => item.trim()).filter(Boolean).length;
    if (!usesPlaceholder) {
      keywordHint.textContent = '模板里没有 {keywords}，消息不会显示关键词；需要就在模板里写一行 {keywords}。';
    } else if (count === 0) {
      keywordHint.textContent = '模板里有 {keywords}，但「包含关键词」是空的：这一行渲染出来是空，会被整行省略。';
    } else {
      keywordHint.textContent = `模板里的 {keywords} 会渲染成本条命中的词（当前设置 ${count} 个关键词）。`;
    }
  }
}

function formPayload(form) {
  syncDraft(form);
  const draft = ui.draft;
  const name = form.elements.name;
  name.setCustomValidity(draft.name.trim() ? '' : '请输入订阅名称');
  const feed = form.elements.feed_url;
  let validFeed = false;
  try { validFeed = ['http:', 'https:'].includes(new URL(draft.feed_url.trim()).protocol); } catch { /* 由原生校验提示。 */ }
  feed.setCustomValidity(validFeed ? '' : '请输入有效的 http 或 https Feed URL');
  const chat = draft.tg_chat_id.trim();
  const numericChat = /^-[1-9]\d*$/.test(chat) && Number.isSafeInteger(Number(chat));
  form.elements.tg_chat_id.setCustomValidity(numericChat || /^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(chat) ? '' : '请输入负整数频道 ID 或有效的 @username');
  if (!form.checkValidity()) {
    const field = form.querySelector('input:invalid, textarea:invalid, select:invalid');
    for (let node = field?.closest('details'); node; node = node.parentElement?.closest('details')) node.open = true;
    form.reportValidity();
    return null;
  }
  const keywords = (text) => text.split(/[,，;；\r\n]+/).map((item) => item.trim()).filter(Boolean);
  return {
    name: draft.name.trim(), feed_url: draft.feed_url.trim(), tg_chat_id: chat,
    enabled: draft.enabled, interval_seconds: Number(draft.interval_seconds), initial_policy: draft.initial_policy,
    initial_count: draft.initial_policy === 'latest' || (Number.isInteger(Number(draft.initial_count)) && Number(draft.initial_count) >= 1 && Number(draft.initial_count) <= 20) ? Number(draft.initial_count) : 3,
    include_keywords: keywords(draft.include_keywords), exclude_keywords: keywords(draft.exclude_keywords),
    message_template: draft.message_template, max_summary_length: Number(draft.max_summary_length),
    translate: Boolean(draft.translate),
    translation_detection: draft.translation_detection,
  };
}

function paintEditor(view) {
  const popup = view.querySelector('#rss-editor-slot');
  popup.innerHTML = editor(state);
  if (!popup.open) popup.showModal();
  popup.scrollTop = 0;
  const form = view.querySelector('#rss-form');
  if (form) {
    updateFormHints(form);
    bindForm(form, view);
  }
}

function setFormBusy(view, action) {
  ui.formBusy = action;
  const form = view.querySelector('#rss-form');
  if (!form) return;
  form.setAttribute('aria-busy', String(Boolean(action)));
  form.querySelector('fieldset').disabled = Boolean(action);
  for (const btn of form.querySelectorAll('.sub-modal-actions button')) btn.disabled = Boolean(action);
  view.querySelector('[data-rss-action="cancel"]').disabled = Boolean(action);
  form.querySelector('[type="submit"]').textContent = action === 'save' ? '正在保存…' : ui.editId === null ? '创建订阅' : '保存配置';
  form.querySelector('[data-rss-action="preview"]').textContent = action === 'preview' ? '正在预览…' : '预览';
  updateFormHints(form);
}

function closeEditor(view) {
  ui.editorSeq += 1;
  ui.searchSeq += 1;
  ui.draft = null;
  ui.original = null;
  ui.editorLoading = false;
  ui.formBusy = '';
  ui.preview = null;
  ui.formError = '';
  ui.channelPick = null;
  ui.dialogs = [];
  const popup = view.querySelector('#rss-editor-slot');
  if (popup.open) popup.close();
  popup.replaceChildren();
}

function bindForm(form, view) {
  const onChange = event => {
    syncDraft(form);
    if (['tg_chat_id','listener_account'].includes(event.target.name)) {
      ui.channelPick = null;
      ui.searchSeq++;
      ui.dialogs = [];
      form.querySelector('#rss-dialog-results').replaceChildren();
      const button = form.querySelector('[data-rss-action="search"]');
      button.disabled = false;
      button.setAttribute('aria-label', '搜索频道');
    }
    ['name', 'feed_url', 'tg_chat_id'].forEach((name) => form.elements[name].setCustomValidity(''));
    updateFormHints(form);
    if (event.target.name !== 'listener_account' && ui.preview && !ui.previewStale) {
      ui.previewStale = true;
      view.querySelector('#rss-preview-result').innerHTML = previewHtml();
    }
  };
  form.addEventListener('input', onChange);
  form.addEventListener('change', onChange);
  form.querySelector('#rss-advanced').addEventListener('toggle', (event) => { ui.advanced = event.target.open; });
  form.elements.tg_chat_id.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) form.querySelector('[data-rss-action="search"]').click();
  });
  form.addEventListener('submit', (event) => { event.preventDefault(); submitForm(view, false); });
}

async function submitForm(view, previewOnly) {
  if (ui.formBusy) return;
  const form = view.querySelector('#rss-form');
  const payload = formPayload(form);
  if (!payload) return;
  const seq = ui.editorSeq;
  ui.formError = '';
  form.querySelector('#rss-form-error').textContent = '';
  setFormBusy(view, previewOnly ? 'preview' : 'save');
  try {
    const result = previewOnly ? await api.previewRss(payload) : ui.editId === null ? await api.createRssSubscription(payload) : await api.updateRssSubscription(ui.editId, payload);
    if (seq !== ui.editorSeq) return;
    const currentView = activeView(view);
    if (previewOnly) {
      ui.preview = result;
      ui.previewStale = false;
      if (currentView) {
        currentView.querySelector('#rss-preview-result').innerHTML = previewHtml();
        currentView.querySelector('.rss-preview').scrollIntoView({ block: 'start' });
      }
    } else {
      const id = String(result.id ?? ui.editId);
      const notice = `已保存订阅「${result.name || payload.name}」。${!ui.original?.initialized || ui.original.feed_url !== payload.feed_url ? payload.initial_policy === 'skip' ? '首次只建立基线，不发送旧文章。' : '首次将最近条目加入发送队列。' : '已发布条目不会重发。'}`;
      if (ui.channelPick?.channel === payload.tg_chat_id) ui.listenerHints.set(id,ui.channelPick);
      else if (ui.listenerHints.get(id)?.channel !== payload.tg_chat_id) ui.listenerHints.delete(id);
      closeEditor(currentView || view);
      ui.notices.set(id,{text:notice});
      await refreshAfterWrite();
      const host = activeView(view);
      if (host) {
        if (!entry(host,id)) paintNotice(host,notice);
        if (!host.querySelector('dialog[open]')) restoreRow(host,id,'edit');
        if (ui.history?.id === id) loadHistory(host);
      }
    }
  } catch (error) {
    if (seq !== ui.editorSeq) return;
    ui.formError = `${previewOnly ? '预览' : '保存'}失败：${errorText(error)}`;
    const errorNode = activeView(view)?.querySelector('#rss-form-error');
    if (errorNode) { errorNode.textContent = ui.formError; errorNode.scrollIntoView({block:'center'}); }
  } finally {
    if (seq === ui.editorSeq) setFormBusy(activeView(view) || view, '');
  }
}

async function searchDialogs(view) {
  const form = view.querySelector('#rss-form');
  syncDraft(form);
  const seq = ++ui.searchSeq;
  const container = form.querySelector('#rss-dialog-results');
  const button = form.querySelector('[data-rss-action="search"]');
  button.disabled = true;
  button.setAttribute('aria-label', '正在搜索…');
  container.textContent = '正在搜索监听账号可见频道…';
  try {
    const items = await api.dialogs(ui.draft.tg_chat_id.trim(), 80, ui.draft.listener_account);
    if (seq !== ui.searchSeq || !view.isConnected) return;
    ui.dialogs = items.filter((item) => item.type === 'channel');
    container.innerHTML = ui.dialogs.length ? ui.dialogs.map((item, index) => `<button type="button" class="choice-card sub-btn" data-rss-action="choose-dialog" data-index="${index}"><strong>${escapeHtml(item.name)}</strong><code>${escapeHtml(item.id)}</code><span>${escapeHtml(item.account_id || '频道')}</span></button>`).join('') : '<p class="muted">没有匹配频道。请确认监听账号已加入，或更换账号搜索。</p>';
  } catch (error) {
    if (seq === ui.searchSeq && view.isConnected) container.textContent = `搜索失败：${errorText(error)}`;
  } finally {
    if (seq === ui.searchSeq) {
      button.disabled = false;
      button.setAttribute('aria-label', '搜索频道');
    }
  }
}

function paintHistory(view) {
  const slot = view.querySelector('#rss-history-slot');
  if (!slot) return;
  replaceDetails(slot, historyHtml());
  const refresh = view.querySelector('[data-rss-action="refresh-history"]');
  refresh.setAttribute('aria-disabled',String(Boolean(ui.history?.loading)));
}

async function loadHistory(view) {
  const history = ui.history;
  if (!history || history.loading) return;
  const seq = ++ui.historySeq;
  history.loading = true;
  history.error = '';
  paintHistory(view);
  try {
    const entries = await api.rssEntries(history.id, 50);
    if (seq === ui.historySeq) history.entries = entries;
  } catch (error) {
    if (seq === ui.historySeq) history.error = `历史读取失败：${errorText(error)}`;
  } finally {
    if (seq === ui.historySeq) {
      history.loading = false;
      const currentView = activeView(view);
      if (currentView) paintHistory(currentView);
    }
  }
}


async function refreshAfterWrite() {
  // The store shares simultaneous reads; an earlier GET may return stale rows.
  if (state.rssLoading) await refreshSubscriptions();
  await refreshSubscriptions();
}

function menu(view,sub) {
  const items = [];
  if (sub.enabled) items.push(command('toggle','停用订阅','pause','sub-menu'));
  items.push(command('test',`试发到 ${sub.tg_chat_id}`,'plane','sub-menu'));
  if (sub.enabled && state.rssStatus?.enabled !== false) items.push(command('reevaluate','按关键词重判','filter','sub-menu'));
  items.push(command('delete','删除订阅','trash','sub-menu sub-bad'));
  commands(view,sub.name,`<div>${items.join('')}</div>`);
}

function confirmAction(view,sub,action) {
  const [title,body,label] = {
    test:['试发到 Telegram？',`将最新一条直接发往 ${sub.tg_chat_id}，即使未命中关键词或已暂停自动发布。试发不会写入条目历史。`,'确认试发'],
    delete:['删除这个订阅？','将删除全部条目和去重数据。重新订阅后可能重复发送。','确认删除'],
    retry:[`重试 ${sub.failed_count} 条失败消息？`,`将该源失败的消息重新排队，目标 ${sub.tg_chat_id}。不会重发已成功的消息。`,'确认重试'],
    reevaluate:['按当前关键词重判？','可能将此前因关键词跳过的条目重新排队，不补发首次基线的旧文章。','确认重判'],
  }[action];
  commands(view,title,`<strong>${escapeHtml(sub.name)}</strong><p>${escapeHtml(body)}</p>
    <div class="sub-actions">${command('dismiss','取消')}${command('confirm',label,'',action==='delete'?'sub-btn sub-bad':'sub-btn sub-primary',`data-confirm="${action}"`)}</div>`);
}

function candidateHtml(rule) {
  const targets = ruleTargetsOf(rule).filter(t=>t.platform === 'qq');
  const summary = targets.map(t => `${t.target_type} · ${t.target_id || t.channel_id || '-'}${t.enabled===false?'（停用）':''}`).join('，');
  return `<button type="button" class="rss-candidate" data-rss-action="edit-rule" data-rule="${escapeHtml(rule.id)}">
    <span><strong>${escapeHtml(rule.name)}</strong> · ${rule.enabled?'启用':'停用'}</span>
    <small>监听：${escapeHtml(rule.source_account_id || '任意')} · ${escapeHtml(rule.match_mode || 'all')} · ${escapeHtml(summary)}</small>
    <span>编辑</span></button>`;
}

async function showRules(view,sub) {
  const seq = ++ui.ruleSeq;
  commands(view,'QQ 转发规则','<p role="status">正在读取规则…</p>');
  await refreshRules();
  if (seq !== ui.ruleSeq || !view.isConnected) return;
  const candidates = candidateRules(sub);
  const note = state.rulesError ? '规则刷新失败，仅展示上次读取的候选。'
    : '仅按已加载的频道和 QQ 目标筛选，列表最多加载 500 条。是否转发还取决于账号、规则状态和匹配条件。';
  commands(view,`同频道 QQ 规则 · ${candidates.length}`,`
    <p>Telegram · ${escapeHtml(sub.tg_chat_id)}</p><small class="muted">${note}</small>
    ${candidates.map(candidateHtml).join('') || '<p>当前列表未找到同频道候选。</p>'}
    ${command('new-rule','新建 QQ 转发规则','plus','sub-btn sub-primary')}`);
}

async function openStudio(view,sub,ruleId,navigate) {
  const seq = ++ui.ruleSeq;
  let rule;
  if (ruleId) {
    commands(view,'编辑 QQ 转发规则','<p role="status">正在读取配置…</p>');
    try {
      rule = await api.rule(ruleId);
      if (!sameChannel(rule,sub.tg_chat_id) || String(rule.id)!==ruleId) throw new Error('规则已变化，请重新选择。');
    } catch (error) {
      if (seq === ui.ruleSeq && view.isConnected) commands(view,'无法打开规则',`<p role="alert">${escapeHtml(errorText(error))}</p>`);
      return;
    }
  } else {
    const chat = String(sub.tg_chat_id);
    if (!isChannel(chat)) return;
    const hint = ui.listenerHints.get(String(sub.id));
    const account = hint?.channel === chat && (state.status?.telegram_accounts?.map(item => item.id) || state.options?.telegram_account_ids)?.includes(hint.account) ? hint.account : null;
    rule = { source_platform:'telegram', source_account_id:account, source_chat_id:chat,
      source_chat_type:'channel', source_sender_is_bot:null, match_mode:'all',
      message_template:'{text}', name:`RSS ${sub.name}`.slice(0,120) };
  }
  if (seq !== ui.ruleSeq || !view.isConnected) return;
  dismiss(view);
  navigate('studio',{rule});
}

async function openEditor(view, sub, target = false) {
  if (ui.draft || ui.editorLoading) return;
  const seq = ++ui.editorSeq;
  ui.editorLoading = Boolean(sub);
  ui.editId = sub ? String(sub.id) : null;
  ui.advanced = false;
  ui.previewStale = false;
  ui.preview = null;
  ui.formError = '';
  if (sub) {
    paintEditor(view);
    try {
      const full = await api.rssSubscription(ui.editId);
      if (seq !== ui.editorSeq) return;
      ui.original = full;
    } catch (error) {
      if (seq === ui.editorSeq) {
        closeEditor(view);
        paintNotice(activeView(view),`读取配置失败：${errorText(error)}`,true);
      }
      return;
    }
  } else ui.original = null;
  ui.editorLoading = false;
  ui.draft = formDefaults(ui.original || {});
  const host = activeView(view);
  if (host) {
    paintEditor(host);
    host.querySelector(target ? '#rss-chat-id' : '#rss-name')?.focus();
  }
}

function showBusy(view, id) {
  const row = entry(view,id);
  if (!row) return;
  row.setAttribute('aria-busy','true');
  row.querySelectorAll('button').forEach(button => {button.disabled = true;});
  row.querySelector('[data-rss-notice]').textContent = ui.busy.get(id);
}

async function runAction(view, subscription, action) {
  const id = String(subscription.id);
  if (ui.busy.has(id)) return;
  if (['check','retry','reevaluate'].includes(action) && (!subscription.enabled || state.rssStatus?.enabled === false)) return;
  if (action === 'retry' && !subscription.failed_count) return;
  ui.busy.set(id,action === 'test' ? '正在抓取并试发最新一条…' : '正在提交…');
  ui.notices.delete(id);
  paintNotice(view,'');
  showBusy(view,id);
  try {
    if (action === 'delete') {
      await api.deleteRssSubscription(id);
      ui.listenerHints.delete(id);
      ui.notices.set(id,{text:'订阅、条目和去重数据已删除。'});
    } else if (action === 'toggle') {
      await api.setRssEnabled(id, !subscription.enabled);
      ui.notices.set(id, { text: subscription.enabled ? '订阅已停用。' : '订阅已启用。' });
    } else if (action === 'check') {
      const result = await api.checkRssSubscription(id);
      ui.notices.set(id, { text: `${result.scheduled ? '检查已排队' : '检查请求已提交'}，稍后刷新查看结果。${!state.rssStatus?.publisher_configured || state.rssStatus?.publishing_paused || !state.rssStatus?.enabled ? '当前发布不可用或状态未知，抓取检查不代表会发布。' : ''}` });
    } else if (action === 'test') {
      const result = await api.testSendRssSubscription(id);
      const bits = [];
      if (result.sent) {
        bits.push(`已试发最新一条到频道（消息 #${result.message_id}）：${result.entry?.title || '无标题'}。`);
        bits.push(result.matched ? '命中关键词。' : '未命中关键词（本次强制发送，正式发布会被跳过）。');
        bits.push(result.translated ? '已附加译文。' : '未附加译文。');
      } else {
        bits.push(`试发失败：${result.error || '未知错误'}`);
      }
      for (const warning of result.warnings || []) bits.push(warning);
      bits.push('请到目标频道确认，并检查 TG → QQ 是否已转发。');
      ui.notices.set(id, { error: !result.sent, text: bits.join(' ') });
    } else if (action === 'retry') {
      const result = await api.retryRssSubscription(id);
      ui.notices.set(id, { text: `重试已排队，共 ${result.retried_count ?? 0} 条；不代表已发送成功。` });
    } else if (action === 'reevaluate') {
      const result = await api.reevaluateRssKeywords(id);
      ui.notices.set(id, { text: result.requeued_count
        ? `已按当前关键词重判：${result.requeued_count} 条重新排队，${result.kept_count ?? 0} 条保持跳过（首次基线的历史不补发）。`
        : `按当前关键词重判后没有可补发的条目：${result.kept_count ?? 0} 条仍不命中。` });
    }
    await refreshAfterWrite();
  } catch (error) {
    ui.notices.set(id,{error:true,text:`操作失败：${errorText(error)}`});
  } finally {
    ui.busy.delete(id);
    const host = activeView(view);
    if (host) {
      const shouldReturn = !host.querySelector('dialog[open]') && (document.activeElement === document.body || entry(host,id)?.contains(document.activeElement));
      replaceList(host,state);
      const result = ui.notices.get(id);
      if (!entry(host,id) && result) {
        paintNotice(host,`「${subscription.name}」${result.text}`,result.error);
        ui.notices.delete(id);
        if (shouldReturn) host.querySelector('#rss-page-notice').focus();
      } else if (shouldReturn) restoreRow(host,id,action);
      if (ui.history?.id === id && ['retry','reevaluate'].includes(action)) loadHistory(host);
    }
  }
}


function showHelp(view) {
  const status = state.rssStatus;
  const counts = status ? `<p>已发送 ${Number(status.sent_count ?? 0)} · 待发送 ${Number(status.pending_count ?? 0)} · 失败 ${Number(status.failed_count ?? 0)}</p>` : '';
  commands(view,'RSS 发布与 QQ 转发',`<div id="rss-status" role="status">${warnings(state)}</div>${counts}
    <p>发布 Bot 需要频道管理员发言权限。未单独配置 RSS_BOT_TOKEN 时默认使用管理 Bot。</p>
    <p>转发到 QQ 需要监听账号加入频道，规则来源使用数字频道 ID。发送者不要限制为真人，再选择对应的 QQ 目标。</p>
    <p>筛选栏统计订阅源数。立即检查与重试只提交任务，不代表消息已送达。</p>`);
}

export function bindSubscriptions(root, navigate) {
  const view = subscriptionView(root);
  if (!view) return;
  const query = view.querySelector('#sub-search');
  const popup = view.querySelector('#rss-command-slot');
  const tools = view.querySelector('.sub-tools');
  if (ui.draft || ui.editorLoading) paintEditor(view);
  updateSubscriptions(view,state);

  // Cancel and Telegram Back have the same stack: command, editor, detail, list.
  view.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    handleSubscriptionBack(view);
  }));
  query.addEventListener('input',()=>{
    ui.filters.query = query.value;
    dropHistory();
    replaceList(view,state);
  });

  view.addEventListener('click', async event => {
    const button = event.target.closest('[data-rss-action]');
    if (!button || !view.contains(button) || button.disabled || button.getAttribute('aria-disabled') === 'true') return;
    const action = button.dataset.rssAction;
    const row = button.closest('[data-rss-id]');
    const id = row?.dataset.rssId ?? popup.dataset.owner;

    if (action === 'help') return showHelp(view);
    if (action === 'new') return openEditor(view,null);
    if (action === 'refresh') return refreshSubscriptions();
    if (action === 'cancel') return handleSubscriptionBack(view);
    if (action === 'dismiss') return dismiss(view);
    if (action === 'discard') {
      dismiss(view);
      closeEditor(view);
      return;
    }
    if (action === 'preview') return submitForm(view,true);
    if (action === 'search') return searchDialogs(view);
    if (action === 'choose-dialog') {
      const item = ui.dialogs[Number(button.dataset.index)];
      if (!item || !ui.draft || ui.formBusy) return;
      const form = view.querySelector('#rss-form');
      form.elements.tg_chat_id.value = String(item.id);
      form.elements.tg_chat_id.dispatchEvent(new Event('input',{bubbles:true}));
      ui.channelPick = {channel:String(item.id),account:item.account_id || ui.draft.listener_account,name:item.name};
      updateFormHints(form);
      form.elements.tg_chat_id.focus();
      return;
    }
    if (action === 'find') {
      const opened = tools.toggleAttribute('data-search');
      ui.filters.searching = opened;
      button.setAttribute('aria-expanded',String(opened));
      button.title = opened ? '关闭搜索' : '搜索订阅';
      button.setAttribute('aria-label',button.title);
      button.innerHTML = icon(opened?'close':'search');
      if (opened) query.focus();
      else {
        ui.filters.query = query.value = '';
        replaceList(view,state);
      }
      return;
    }
    if (action === 'filter' || action === 'clear') {
      if (action === 'clear') ui.filters.query = query.value = '';
      ui.filters.status = button.dataset.filter || 'all';
      dropHistory();
      replaceList(view,state);
      view.querySelector('.sub-filters [aria-pressed="true"]').focus({preventScroll:true});
      if (view.getBoundingClientRect().top < 0) view.querySelector('.sub-sources').scrollIntoView({block:'start'});
      return;
    }
    if (action === 'close-history') return closeHistory(view);
    if (action === 'refresh-history') return loadHistory(view);
    const sub = state.rssSubscriptions.find(item=>String(item.id)===id);
    if (!sub || ui.busy.has(id)) return;
    if (row) popup.dataset.owner = id;
    if (action === 'history') {
      if (id === ui.history?.id) return closeHistory(view);
      ui.listY = window.scrollY;
      ui.history = { id, name:sub.name, entries:[], loading:false, error:'' };
      replaceList(view,state);
      if (onMobile(view)) {
        window.scrollTo(0,0);
        view.querySelector('[data-rss-action="close-history"]').focus({preventScroll:true});
      } else {
        const element = entry(view,id);
        const top = element.getBoundingClientRect().top;
        if (top < 66 || top > window.innerHeight - 200) element.scrollIntoView({block:'start'});
      }
      return loadHistory(view);
    }
    if (action === 'edit') return openEditor(view,sub);
    if (action === 'rule') return isChannel(sub.tg_chat_id) ? showRules(view,sub) : openEditor(view,sub,true);
    if (action === 'edit-rule' || action === 'new-rule') return openStudio(view,sub,button.dataset.rule,navigate);
    if (action === 'more') return menu(view,sub);
    if (['test','delete','retry','reevaluate'].includes(action)) return confirmAction(view,sub,action);
    if (action === 'confirm' || action === 'toggle' || action === 'check') {
      dismiss(view);
      return runAction(view,sub,button.dataset.confirm || action);
    }
  });
  if (!state.rssLoading && !ui.draft && !ui.editorLoading) refreshSubscriptions();
}
