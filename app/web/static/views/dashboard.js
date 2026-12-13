import { emptyState, escapeHtml, statTile, statusPill, updateNotice } from '../components.js?v=20261213-v090';
import { updateDeliveryList } from './logs.js?v=20261213-v090';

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
      <p id="pause-notice" class="action-notice" role="status"></p>
      <p id="dashboard-status-error" class="action-notice" role="status"></p>
      <section class="panel dashboard-strip" aria-label="通道、队列与规则">
        <div id="dashboard-signals"></div>
        <button type="button" class="dashboard-rules" data-route="rules">
          <span>已启用规则</span>
          <strong id="dashboard-rule-count"></strong>
          <span>查看规则 <span aria-hidden="true">→</span></span>
        </button>
      </section>
      <section class="panel delivery-panel" aria-labelledby="dashboard-recent-title">
        <div class="delivery-tools">
          <div>
            <h2 id="dashboard-recent-title">最近转发</h2>
            <p id="dashboard-log-count" class="muted"></p>
          </div>
          <button type="button" data-route="logs">查看日志</button>
        </div>
        <p id="dashboard-logs-error" class="action-notice" role="status"></p>
        <div id="dashboard-recent-logs" class="delivery-list"></div>
      </section>
      <details class="panel dashboard-details">
        <summary>连接详情</summary>
        <div id="dashboard-connections" class="status-lanes"></div>
      </details>
    </div>
  `;
}

function connectionTiles(status) {
  const accounts = status.telegram_accounts || [];
  const connected = accounts.filter((item) => item.connected).length;
  const telegramLabel = accounts.length
    ? `${connected}/${accounts.length} 在线`
    : status.telegram_connected ? '在线' : '离线';
  const qqLabel = {
    running: '运行中',
    'not-started': '未启动',
    stopped: '已停止',
  }[status.qq_status] || '连接异常';
  const weixin = status.weixin;
  const weixinLabel = !weixin?.logged_in ? '未登录' : weixin.connected ? '已连接' : '连接中';
  return `
    ${statTile('Telegram', telegramLabel, '监听账号', status.telegram_connected ? 'good' : 'warning')}
    ${statTile('QQ 机器人', status.qq_enabled ? qqLabel : '未启用', 'WebSocket', status.qq_status === 'running' ? 'good' : 'neutral')}
    ${weixin?.enabled ? statTile('个人微信', weixinLabel, `${weixin.contacts ?? 0} 位联系人`, weixin.connected ? 'good' : 'warning') : ''}
    ${statTile('待处理消息', status.queue_size, `队列上限 ${status.queue_max_size}`, status.queue_size > 0 ? 'warning' : 'neutral')}
  `;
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
    root.querySelector('#dashboard-signals').innerHTML = status ? connectionTiles(status) : '';
    root.querySelector('#dashboard-rule-count').textContent = status
      ? `${status.enabled_rules} / ${status.total_rules}`
      : '暂不可用';
    const accounts = status?.telegram_accounts || [];
    root.querySelector('#dashboard-connections').innerHTML = status ? `
      <div>监听账号：${accounts.length ? accounts.map((item) => `${escapeHtml(item.id)} ${item.connected ? '在线' : '离线'}`).join(' · ') : '暂无'}</div>
      <div>QQ WebSocket：${escapeHtml(status.qq_status)}</div>
      <div>跨账号去重：${status.telegram_dedupe_cross_account ? '已开启' : '已关闭'}</div>
    ` : '连接状态暂不可用';
  }
  if (!patch || 'status' in patch || 'recentLogs' in patch) {
    const logs = current.recentLogs;
    const failed = logs?.filter((item) => item.status === 'failed').length;
    const shown = Math.min(logs?.length ?? 0, 5);
    root.querySelector('#dashboard-recent-title').textContent = shown ? `最近转发 · ${shown} 条` : '最近转发';
    root.querySelector('#dashboard-log-count').textContent = [
      logs?.length ? `最近 ${logs.length} 条中 ${failed} 条失败` : '',
      status ? `累计 ${status.total_logs} 条日志` : '',
    ].filter(Boolean).join(' · ');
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
