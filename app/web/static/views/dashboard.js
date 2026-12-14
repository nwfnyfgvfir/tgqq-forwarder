import { channelStatuses, emptyState, statusPill, updateNotice } from '../components.js?v=20261214-routes';
import { updateDeliveryList } from './logs.js?v=20261214-routes';

export function renderDashboard() {
  return `
    <div class="dashboard-view">
      <header class="page-header">
        <div class="dashboard-title">
          <h1>转发总览</h1>
          <span id="forwarding-state"></span>
        </div>
        <button type="button" class="mobile-system-entry" data-route="system">系统</button>
        <div class="header-actions">
          <button type="button" class="warning" data-action="pause" disabled>暂停转发</button>
          <button type="button" class="primary" data-route="studio">新建规则</button>
        </div>
      </header>
      <p id="dashboard-rule-notice" class="action-notice" role="status"></p>
      <p id="pause-notice" class="action-notice" role="status"></p>
      <p id="dashboard-status-error" class="action-notice" role="status"></p>
      <section class="panel dashboard-strip" aria-label="通道、队列与规则">
        <div class="dashboard-chart">
          <div class="chart-total"><span>累计转发日志</span><strong id="dashboard-total"></strong></div>
          <button type="button" class="dashboard-rules" data-route="rules">
            <span>已启用规则</span>
            <strong id="dashboard-rule-count"></strong>
            <span>查看规则 <span aria-hidden="true">→</span></span>
          </button>
          <div class="dashboard-queue"><span>待处理消息</span><strong id="dashboard-queue-size"></strong></div>
        </div>
        <div id="dashboard-signals" role="group" aria-label="通道状态">
          ${Object.keys(channelStatuses()).map((platform) => `
            <button type="button" class="stat-tile" data-route="system" data-platform="${platform}">
              <span></span><strong></strong><em></em>
            </button>`).join('')}
        </div>
      </section>
      <section class="panel delivery-panel" aria-labelledby="dashboard-recent-title">
        <div class="delivery-tools">
          <div>
            <h2 id="dashboard-recent-title">最近转发</h2>
            <button type="button" id="dashboard-log-count" data-route="logs" data-status="failed" hidden></button>
          </div>
          <button type="button" data-route="logs" data-status="">查看全部日志</button>
        </div>
        <p id="dashboard-logs-error" class="action-notice" role="status"></p>
        <div id="dashboard-recent-logs" class="delivery-list"></div>
      </section>
    </div>
  `;
}

function updateChannels(root, status) {
  // Never replace a focused channel button on the 15 s poll.
  const channels = channelStatuses(status);
  for (const button of root.querySelectorAll('#dashboard-signals [data-platform]')) {
    const channel = channels[button.dataset.platform];
    button.className = `stat-tile stat-${channel.tone}`;
    button.querySelector('span').textContent = channel.name;
    button.querySelector('strong').textContent = channel.label;
    button.querySelector('em').textContent = channel.hint;
    button.setAttribute('aria-label', `${channel.name} · ${channel.label}，查看通道详情`);
  }
}

export function updateDashboard(root, current, patch) {
  const status = current.status;
  if (!patch || 'status' in patch || 'pauseBusy' in patch || 'statusError' in patch) {
    const paused = status?.forwarding_paused;
    const label = !status ? '状态未知' : paused ? '已暂停' : '运行中';
    root.querySelector('#forwarding-state').innerHTML = statusPill(label, !status ? 'muted' : paused ? 'warning' : 'good');
    const button = root.querySelector('[data-action="pause"]');
    button.disabled = !status || current.pauseBusy;
    button.className = paused ? 'primary' : 'warning';
    button.textContent = current.pauseBusy ? '正在提交…' : paused ? '恢复转发' : '暂停转发';
    const error = current.statusError;
    updateNotice(root.querySelector('#dashboard-status-error'), error && { text: `状态读取失败：${error.message}`, error: true });
  }
  if (!patch || 'pauseNotice' in patch) {
    updateNotice(root.querySelector('#pause-notice'), current.pauseNotice);
  }
  if (!patch || 'status' in patch) {
    updateChannels(root, status);
    root.querySelector('#dashboard-total').textContent = status?.total_logs?.toLocaleString('zh-CN') ?? '—';
    root.querySelector('#dashboard-rule-count').textContent = status
      ? `${status.enabled_rules} / ${status.total_rules}`
      : '暂不可用';
    root.querySelector('#dashboard-queue-size').textContent = status
      ? `${status.queue_size} / ${status.queue_max_size}`
      : '—';
  }
  if (!patch || 'recentLogs' in patch) {
    const logs = current.recentLogs;
    const failed = logs?.filter((item) => item.status === 'failed').length;
    const shown = Math.min(logs?.length ?? 0, 5);
    root.querySelector('#dashboard-recent-title').textContent = shown ? `最近转发 · ${shown} 条` : '最近转发';
    const link = root.querySelector('#dashboard-log-count');
    link.hidden = !logs?.length;
    link.classList.toggle('has-failures', failed > 0);
    if (logs?.length) {
      const summary = `最近 ${logs.length} 条中 ${failed} 条失败`;
      link.textContent = `${summary} →`;
      link.setAttribute('aria-label', `${summary}，查看失败日志`);
    }
  }
  if (!patch || 'recentLogs' in patch || 'recentLogsError' in patch) {
    const logs = current.recentLogs;
    const error = current.recentLogsError;
    updateNotice(root.querySelector('#dashboard-logs-error'), error && { text: `日志读取失败：${error.message}`, error: true });
    const fallback = error || logs?.length ? '' : logs
      ? emptyState('暂无日志', '这里会显示各个目标的转发结果。')
      : '<p class="muted">正在读取日志…</p>';
    updateDeliveryList(root.querySelector('#dashboard-recent-logs'), logs?.slice(0, 5), fallback);
  }
}
