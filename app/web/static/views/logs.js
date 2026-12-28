import { iconButton } from '../components.js?v=20261214-tide';
import { emptyState, escapeHtml, formatDate, pageHeader, platformLabel, statusPill, updateNotice } from '../components.js?v=20261214-tide';

const filters = [
  ['', '全部'],
  ['success', '成功', 'good'],
  ['failed', '失败', 'bad'],
  ['pending', '挂起', 'warning'],
  ['skipped', '跳过', 'muted'],
];

const targetLabels = new Map([
  ['group', '群'], ['channel', '频道'], ['c2c', '私聊'], ['dms', '私信'], ['friend', '联系人'],
]);

function deliveryRow(log) {
  const [, label, tone] = filters.find(([status]) => status === log.status) || ['', log.status, 'muted'];
  const source = platformLabel(log.source_platform);
  const target = platformLabel(log.target_platform);
  const targetType = targetLabels.get(log.qq_target_type) || log.qq_target_type;
  return `
    <details class="delivery-entry" data-log-id="${escapeHtml(log.id)}">
      <summary class="delivery-line">
        <span class="delivery-date">${escapeHtml(formatDate(log.created_at))}</span>
        ${statusPill(label, tone)}
        <span class="delivery-path">${source} <span aria-hidden="true">→</span> ${target} ${escapeHtml(targetType)}</span>
        <span class="delivery-rule">${log.rule_id == null ? '无规则' : `规则 #${escapeHtml(log.rule_id)}`}</span>
        <span class="delivery-more${log.error_message ? ' has-error' : ''}">${log.error_message ? '错误详情' : '详情'}</span>
      </summary>
      <div class="delivery-body">
        <dl>
          <div><dt>日志 ID</dt><dd>${escapeHtml(log.id)}</dd></div>
          <div><dt>来源账号</dt><dd>${escapeHtml(log.tg_account_id ?? '-')}</dd></div>
          <div><dt>会话 ID</dt><dd>${escapeHtml(log.tg_chat_id ?? '-')}</dd></div>
          <div><dt>消息 ID</dt><dd>${escapeHtml(log.tg_message_id ?? '-')}</dd></div>
          <div><dt>投递目标</dt><dd>${target} ${escapeHtml(log.qq_target_type)}:${escapeHtml(log.qq_target_id)}</dd></div>
        </dl>
        ${log.error_message ? `<pre>${escapeHtml(log.error_message)}</pre>` : ''}
      </div>
    </details>
  `;
}

// Dashboard polling and manual refresh must not interrupt inspection of a log.
const lastList = new WeakMap();
export function updateDeliveryList(container, records, fallback) {
  const markup = records?.length ? records.map(deliveryRow).join('') : fallback;
  if (lastList.get(container) === markup) return;
  const expanded = new Set([...container.querySelectorAll('details[open]')].map((row) => row.dataset.logId));
  const focused = container.querySelector('summary:focus')?.parentElement.dataset.logId;
  container.innerHTML = markup;
  lastList.set(container, markup);
  for (const row of container.querySelectorAll('[data-log-id]')) {
    const id = row.dataset.logId;
    if (expanded.has(id)) row.open = true;
    if (focused === id) row.querySelector('summary').focus({ preventScroll: true });
  }
}

export function renderLogs() {
  return `
    <div id="logs-view">
      ${pageHeader('', '转发日志', '', iconButton('refresh', '刷新日志', 'data-action="logs-refresh"'))}
      <section class="panel list-panel" aria-label="日志列表">
        <div class="list-toolbar">
          <div class="filter-panel" role="group" aria-label="日志状态">
            ${filters.map(([status, label]) => `<button type="button" data-action="logs-filter" data-status="${status}" aria-pressed="false">${label}</button>`).join('')}
          </div>
        </div>
        <div class="delivery-list" id="log-results"></div>
        <p id="logs-notice" class="list-count action-notice" role="status"></p>
      </section>
    </div>
  `;
}

export function updateLogs(root, current) {
  root.querySelectorAll('[data-action="logs-filter"]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.status === current.logsFilter));
  });
  root.querySelector('[data-action="logs-refresh"]').disabled = current.logsLoading;
  const error = current.logsError;
  const records = current.logs;
  const message = error ? `日志读取失败：${error.message}`
    : current.logsLoading ? '正在读取日志…'
      : `显示最近 ${records.length} 条记录`;
  updateNotice(root.querySelector('#logs-notice'), { text: message, error: Boolean(error) });
  const results = root.querySelector('#log-results');
  results.setAttribute('aria-busy', String(current.logsLoading));
  const fallback = current.logsLoading || error || records.length ? '' : emptyState(
    current.logsFilter ? '没有该状态的日志' : '暂无日志',
    current.logsFilter ? '可以切换状态查看其他记录。' : '这里会显示各个目标的转发结果。',
  );
  updateDeliveryList(results, records, fallback);
}
