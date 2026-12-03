import { emptyState, logRow, pageHeader, updateNotice } from '../components.js?v=20261203-miniapp';

const filters = [
  ['', '全部'],
  ['success', '成功'],
  ['failed', '失败'],
  ['pending', '挂起'],
  ['skipped', '跳过'],
];

export function renderLogs() {
  return `
    <div id="logs-view">
      ${pageHeader('', '转发日志', '', '<button type="button" data-action="logs-refresh">刷新日志</button>')}
      <section class="panel log-filters">
        <div class="filter-panel" role="group" aria-label="日志状态">
          ${filters.map(([status, label]) => `<button type="button" data-action="logs-filter" data-status="${status}" aria-pressed="false">${label}</button>`).join('')}
        </div>
        <p id="logs-notice" class="action-notice" role="status"></p>
      </section>
      <section class="log-list" id="log-results" aria-label="日志列表"></section>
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
  if (records.length) {
    results.innerHTML = records.map(logRow).join('');
  } else {
    results.innerHTML = current.logsLoading || error ? '' : emptyState(
      current.logsFilter ? '没有该状态的日志' : '暂无日志',
      current.logsFilter ? '可以切换状态查看其他记录。' : '这里会显示各个目标的转发结果。',
    );
  }
}
