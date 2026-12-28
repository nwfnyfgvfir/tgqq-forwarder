import { renderThemeSettings } from '../themes.js?v=20261214-tide';
import { actionIcon, iconButton, platformIcon } from '../components.js?v=20261214-tide';
import { accountField, selectedStatus, selection, updateAccountTabs } from './channel-accounts.js';
import { api } from '../api.js?v=20261214-tide';
import { channelStatuses, escapeHtml, pageHeader, statusPill, updateNotice } from '../components.js?v=20261214-tide';
import { refreshStatus, state } from '../state.js?v=20261214-tide';
import { bindTelegramLogin, updateTelegramAccounts } from './telegram-login.js?v=20261226';
import { bindRuntimeSettings, runtimeEntry } from './runtime-settings.js';
import { bindQQConfig } from './qq-config.js?v=20261226';

let loginPollTimer = null;
let weixinBusy = false;
let weixinNotice = null;
let backupStatus = null;
let backupPreview = null;
let backupBusy = false;
let backupMessage = '';
let backupError = false;
let backupStatusLoading = false;

const icons = {
  archive: 'M3 4h18v5H3z M5 9v11h14V9 M10 13h4',
  download: 'M12 3v12m-5-5 5 5 5-5 M4 15v5h16v-5',
  restore: 'M3 4v6h6 M3 10a9 9 0 1 1 2 8 M12 7v5l3 2',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3 M12 14v3',
};

function icon(name) {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
}

export function renderSystem(state) {
  const status = state.status || {};
  const user = state.me?.user;
  return `
    ${pageHeader('', '系统设置', '', iconButton('refresh', '刷新状态', 'id="system-refresh"'))}
    <p id="system-status-error" class="action-notice" role="status"></p>
    <div class="system-grid">
      <section class="system-stack" aria-label="账号与通道">
        ${runtimeEntry()}
        <article id="telegram-panel" class="panel system-platform" tabindex="-1" aria-labelledby="telegram-heading">
          <div class="panel-head"><h2 id="telegram-heading">${platformIcon('telegram')}Telegram 账号</h2><div class="account-tools">
            <div id="telegram-status"></div>${iconButton('addAccount', '添加 Telegram 账号', 'id="telegram-add"')}</div></div>
          <div id="telegram-accounts"></div>
          <p id="telegram-notice" class="action-notice" role="status"></p>
          <div class="telegram-footer">跨账号去重 <strong id="telegram-dedupe"></strong></div>
        </article>
        <article id="qq-panel" class="panel system-platform" tabindex="-1" aria-labelledby="qq-heading">
          <div class="panel-head"><h2 id="qq-heading">${platformIcon('qq')}QQ 机器人</h2><div class="account-tools">
            <button type="button" role="switch" aria-label="启用 QQ 机器人" aria-checked="false"
              id="qq-switch" class="channel-switch" disabled>启用<span></span></button>
            ${iconButton('addAccount', '添加 QQ 机器人', 'id="qq-add"')}
          </div></div>
          <div class="account-tabs" id="qq-tabs" role="group" aria-label="选择 QQ 机器人" hidden></div>
          <div class="qq-info">
            <div><span>AppID</span><strong id="qq-appid"></strong></div>
            <div><span>WebSocket</span><div id="qq-status"></div></div>
            ${iconButton('edit', '配置机器人', 'id="qq-configure"')}
          </div>
          <p id="qq-notice" class="action-notice" role="status"></p>
        </article>
        <article class="panel system-platform" id="weixin-panel" tabindex="-1" aria-label="个人微信">${renderWeixinPanel(selectedStatus(status).weixin)}</article>
      </section>
      <section class="system-stack" aria-label="管理台偏好与部署">
        ${renderThemeSettings()}
        <article class="panel">
          <div class="panel-head"><h2>Mini App</h2><div id="mini-app-status"></div></div>
          <dl class="kv">
            <dt>当前管理员</dt><dd>${escapeHtml(user ? `${user.display_name} (${user.id})` : '-')}</dd>
            <dt>公开地址</dt><dd id="mini-app-url"></dd>
            <dt>鉴权方式</dt><dd>Telegram 签名与管理员白名单</dd>
          </dl>
        </article>
        ${renderBackupPanel()}
      </section>
    </div>
    <div class="system-about">
      <span>TGQQ Forwarder <strong id="build-version"></strong></span>
      <a href="https://github.com/nwfnyfgvfir/tgqq-forwarder" target="_blank" rel="noopener noreferrer">GitHub 源码 ↗</a>
    </div>
    <details class="panel system-api">
      <summary>${icon('pulse')} API 运行状态<span id="system-health"></span></summary>
      <div id="system-metrics"></div>
      <details class="system-raw">
        <summary>查看原始 JSON</summary>
        <p class="muted">QQ WebSocket · <code id="qq-socket"></code></p>
        <pre class="json-dump" id="system-status-dump" tabindex="0"></pre>
      </details>
    </details>
    <dialog id="telegram-login" class="system-dialog" aria-labelledby="telegram-login-title"></dialog>
    <dialog id="weixin-add-dialog" class="system-dialog" aria-labelledby="weixin-add-title">
      <form><header><h2 id="weixin-add-title">添加微信账号</h2>
        ${iconButton('close', '关闭', 'data-dialog-cancel')}</header>
        <div class="dialog-body">${accountField()}
          <p class="action-notice action-error" role="alert"></p>
          <div class="tg-login-actions"><button class="primary" type="submit">添加并扫码登录</button></div>
        </div>
      </form>
    </dialog>
    <dialog id="qq-config" class="system-dialog" aria-labelledby="qq-config-title"></dialog>
  `;
}

function renderWeixinPanel(weixin) {
  const enabled = Boolean(weixin?.enabled);
  return `
    <div class="panel-head"><h2>${platformIcon('weixin')}个人微信</h2><div class="account-tools">
      <button type="button" role="switch" aria-checked="${enabled}" aria-label="启用个人微信"
        class="channel-switch weixin-switch" data-action="${enabled ? 'weixin-disable' : 'weixin-enable'}">
        ${enabled ? '已启用' : '启用'}<span></span>
      </button>
      ${iconButton('addAccount', '添加微信账号', 'id="weixin-add"')}
    </div></div>
    <div class="account-tabs" id="weixin-tabs" role="group" aria-label="选择微信账号" hidden></div>
    ${enabled ? `
      <div class="weixin-info">
        <strong id="weixin-account"></strong>
        <div class="account-tools"><div id="weixin-status"></div>
          ${iconButton('qr', '扫码登录', 'data-action="weixin-login"')}
          ${iconButton('logout', '退出登录', 'data-action="weixin-logout" hidden')}
        </div>
      </div>
      <div id="weixin-qr"></div>
      <p class="muted">只能向最近主动发来消息的联系人发送消息。</p>
      <details class="weixin-stats"><summary>连接详情</summary><dl class="kv" id="weixin-details"></dl></details>
    ` : '<p class="muted">启用后可扫码登录，已有登录会话会自动恢复。</p>'}
    <p class="action-notice" id="weixin-login-hint" role="status"></p>
  `;
}

function renderWeixinQr(login) {
  if (!login?.pending) {
    return login?.error ? `<p class="action-error">${escapeHtml(login.error)}</p>` : '';
  }
  return `
      <div class="weixin-login">
        ${login.image_data_url
          ? `<img alt="微信登录二维码" src="${escapeHtml(login.image_data_url)}">`
          : `<div class="weixin-login-fallback"><p>二维码图片未能生成</p><code>${escapeHtml(login.scan_url || login.qrcode || '-')}</code></div>`}
        <div>
          <p>${login.status === 'scaned' ? '已扫码，请在手机上确认登录。' : '请用微信「扫一扫」扫描二维码。'}</p>
          ${login.image_url ? `<p><a href="${escapeHtml(login.image_url)}" target="_blank" rel="noreferrer">二维码链接</a></p>` : ''}
          ${login.error ? `<p class="muted">${escapeHtml(login.error)}</p>` : ''}
        </div>
      </div>
  `;
}

function updateWeixinPanel(root, weixin) {
  const panel = root.querySelector('#weixin-panel');
  if (!panel) return;
  if (Boolean(panel.querySelector('#weixin-status')) !== Boolean(weixin?.enabled)) {
    const focused = panel.contains(document.activeElement);
    panel.innerHTML = renderWeixinPanel(weixin);
    if (focused) panel.querySelector('.weixin-switch').focus({ preventScroll: true });
  }
  panel.querySelector('.weixin-switch').disabled = weixinBusy || !weixin;
  updateNotice(panel.querySelector('#weixin-login-hint'), weixinNotice);
  if (!weixin?.enabled) return;
  panel.querySelector('#weixin-account').textContent = weixin.account_user_id || weixin.account_id;
  const { label, tone } = channelStatuses({ weixin }).weixin;
  panel.querySelector('#weixin-status').innerHTML = statusPill(label, tone);
  panel.querySelector('#weixin-details').innerHTML = `
        <dt>API 地址</dt><dd>${escapeHtml(weixin.base_url)}</dd>
        <dt>已缓存联系人</dt><dd>${escapeHtml(weixin.contacts)}</dd>
        <dt>收 / 发</dt><dd>${escapeHtml(weixin.inbound_total)} / ${escapeHtml(weixin.outbound_total)}</dd>
        <dt>失败次数</dt><dd>${escapeHtml(weixin.error_total)}</dd>
        <dt>挂起待补发</dt><dd>${escapeHtml(weixin.pending_outbound ?? 0)}</dd>
        <dt>最近错误</dt><dd>${escapeHtml(weixin.last_error || '-')}</dd>
  `;
  const qr = panel.querySelector('#weixin-qr');
  const content = renderWeixinQr(weixin.login);
  if (qr.innerHTML !== content) qr.innerHTML = content;
  const login = panel.querySelector('[data-action="weixin-login"]');
  login.title = weixin.login?.pending ? '刷新二维码' : '扫码登录';
  login.setAttribute('aria-label', login.title);
  login.innerHTML = actionIcon(weixin.login?.pending ? 'refresh' : 'qr');
  login.disabled = weixinBusy;
  panel.querySelector('[data-action="weixin-logout"]').hidden = !weixin.logged_in;
  panel.querySelector('[data-action="weixin-logout"]').disabled = weixinBusy;
  if (!weixin.logged_in && !weixin.login?.pending && !weixinNotice) {
    updateNotice(panel.querySelector('#weixin-login-hint'), weixin.last_error
      ? { text: weixin.last_error, error: true }
      : { text: '正在获取登录二维码…' });
  }
}

// Only focus on entry from a channel, never on subsequent background refreshes.
export function focusSystemPlatform(root, platform) {
  if (!['telegram', 'qq', 'weixin'].includes(platform)) return;
  const panel = root.querySelector(`#${platform}-panel`);
  panel.focus({ preventScroll: true });
  panel.scrollIntoView({ block: 'center' });
}

function updateChannels(root, snapshot) {
  const status = selectedStatus(snapshot);
  const channels = channelStatuses(status);
  for (const platform of ['telegram', 'qq']) {
    const { label, tone } = channels[platform];
    root.querySelector(`#${platform}-status`).innerHTML = statusPill(label, tone);
  }
  updateTelegramAccounts(root, status);
  root.querySelector('#telegram-dedupe').textContent = !status ? '—' : status.telegram_dedupe_cross_account ? '已开启' : '已关闭';
  root.querySelector('#qq-appid').textContent = status?.qq_config?.qq_bot_appid || '未配置';
  const configure = root.querySelector('#qq-configure');
  root.querySelector('#qq-add').disabled = !status?.qq_config;
  root.querySelector('#qq-socket').textContent = status?.qq_status || '—';
  const toggle = root.querySelector('#qq-switch');
  const enabled = Boolean(status?.qq_enabled && status.qq_config?.qq_bot_appid && status.qq_secret_configured);
  toggle.setAttribute('aria-checked', String(enabled));
  toggle.firstChild.textContent = enabled ? '已启用' : '启用';
  toggle.disabled = !status?.qq_config || toggle.hasAttribute('aria-busy');
  configure.disabled = toggle.disabled;
  updateWeixinPanel(root, status?.weixin);
  updateAccountTabs(root, snapshot, 'qq', status?.qq_account);
  updateAccountTabs(root, snapshot, 'weixin', status?.weixin?.account_id);
}

function updateMetrics(root, status) {
  const alive = status?.forward_consumer_alive;
  root.querySelector('#system-health').innerHTML = alive == null ? statusPill('状态未知', 'muted')
    : !alive ? statusPill('转发异常', 'bad') : status.forwarding_paused
      ? statusPill('转发暂停', 'warning') : statusPill('转发正常', 'good');
  const metrics = root.querySelector('#system-metrics');
  if (!status) {
    metrics.textContent = '暂无运行数据';
    return;
  }
  const count = (value) => Number(value ?? 0).toLocaleString('zh-CN');
  const queue = Number(status.queue_size || 0);
  const capacity = Number(status.queue_max_size || 0);
  metrics.innerHTML = `
    <dl class="api-counts">
      <div><dt>已启用规则</dt><dd>${count(status.enabled_rules)}<small> / ${count(status.total_rules)}</small></dd></div>
      <div><dt>转发日志</dt><dd>${count(status.total_logs)}</dd></div>
      <div><dt>累计丢弃</dt><dd class="${status.queue_dropped_total ? 'api-alert' : ''}">${count(status.queue_dropped_total)}</dd></div>
      <div><dt>转发重启</dt><dd>${count(status.forward_consumer_restarts)}</dd></div>
    </dl>
    <div class="api-queue"><span>待处理消息</span><strong>${count(queue)} / ${count(capacity)}</strong></div>
    <progress aria-label="队列占用" value="${queue}" max="${Math.max(1, capacity)}"></progress>`;
}

export function updateSystem(root, current) {
  const status = current.status || {};
  root.querySelector('#build-version').textContent = current.status ? status.build_version || '版本未标注' : '版本未知';
  root.querySelector('#mini-app-status').innerHTML = statusPill(status.mini_app_enabled ? '已启用' : '未启用', status.mini_app_enabled ? 'good' : 'warning');
  root.querySelector('#mini-app-url').textContent = status.mini_app_public_url || '未配置';
  updateMetrics(root, current.statusError ? null : current.status);
  const dump = root.querySelector('#system-status-dump');
  const json = JSON.stringify(status, null, 2);
  if (dump.textContent !== json) dump.textContent = json;
  const error = current.statusError;
  updateNotice(root.querySelector('#system-status-error'), error && { text: `状态读取失败：${error.message}`, error: true });
  updateChannels(root, current.status);
}

export function bindSystem(root) {
  bindRuntimeSettings(root);
  bindTelegramLogin(root);
  bindQQConfig(root);
  bindAccountActions(root);
  if (selectedStatus(state.status)?.weixin?.login?.pending && !loginPollTimer) startLoginPoll();
  root.querySelector('#system-refresh').addEventListener('click', async ({ currentTarget: button }) => {
    button.disabled = true;
    await refreshStatus();
    button.disabled = false;
  });
  bindBackups(root);
  if (!backupBusy && !backupStatus && !backupStatusLoading) {
    backupStatusLoading = true;
    api.backupStatus().then((status) => {
      backupStatus = status;
      updateBackupPanel(root);
    }).catch((error) => {
      backupMessage = `备份状态读取失败：${error.message}`;
      backupError = true;
      updateBackupPanel(root);
    }).finally(() => { backupStatusLoading = false; });
  }
  root.querySelector('#weixin-panel').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button && !button.disabled) runWeixinAction(root, button.dataset.action);
  });
}

function bindAccountActions(root) {
  const dialog = root.querySelector('#weixin-add-dialog');
  const form = dialog.querySelector('form');
  const notice = form.querySelector('[role="alert"]');
  const submit = form.querySelector('[type="submit"]');
  root.querySelector('.system-grid').addEventListener('click', event => {
    const tab = event.target.closest('[data-channel][data-account]');
    if (weixinBusy || root.querySelector('#qq-switch').hasAttribute('aria-busy')) return;
    if (tab) {
      selection[tab.dataset.channel] = tab.dataset.account;
      if (tab.dataset.channel === 'weixin') weixinNotice = null;
      else updateNotice(root.querySelector('#qq-notice'), null);
      updateChannels(root, state.status);
      if (selectedStatus(state.status)?.weixin?.login?.pending) startLoginPoll();
    } else if (event.target.closest('#weixin-add')) {
      form.reset();
      notice.textContent = '';
      dialog.showModal();
    }
  });
  dialog.querySelector('[data-dialog-cancel]').onclick = () => {
    if (!submit.disabled) dialog.close();
  };
  dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    const name = form.elements.account.value.trim();
    try {
      await api.addWeixin(name);
      selection.weixin = name;
      weixinNotice = null;
      dialog.close();
      await refreshStatus();
      startLoginPoll();
    } catch (error) {
      notice.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  };
}

async function runWeixinAction(root, action) {
  if (weixinBusy) return;
  const labels = { 'weixin-enable': '启用微信', 'weixin-disable': '停用微信', 'weixin-login': '申请二维码', 'weixin-logout': '退出登录' };
  if (!labels[action]) return;
  weixinBusy = true;
  weixinNotice = { text: `正在${labels[action]}…` };
  const account = selectedStatus(state.status)?.weixin?.account_id;
  updateWeixinPanel(root, selectedStatus(state.status)?.weixin);
  try {
    if (action === 'weixin-login') await api.weixinLogin(true, account);
    else if (action === 'weixin-logout') await api.weixinLogout(account);
    else await api.setWeixinEnabled(action === 'weixin-enable', account);
    weixinNotice = null;
    if (action === 'weixin-enable' || action === 'weixin-login') startLoginPoll();
    else {
      clearInterval(loginPollTimer);
      loginPollTimer = null;
    }
    await refreshStatus();
  } catch (error) {
    weixinNotice = { text: `${labels[action]}失败：${error.message}`, error: true };
  } finally {
    weixinBusy = false;
    updateChannels(root, state.status);
  }
}

function sizeLabel(bytes) {
  const amount = Number(bytes || 0);
  if (amount >= 1024 ** 3) return `${(amount / 1024 ** 3).toFixed(2)} GB`;
  if (amount >= 1024 ** 2) return `${(amount / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(amount / 1024)} KB`;
}

function renderBackupPanel() {
  const preview = backupPreview;
  const last = backupStatus?.last_restore;
  const pending = backupStatus?.pending_restore;
  const localDate = (value) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  return `
    <section class="panel backup-panel" id="backup-panel" aria-busy="${backupBusy}">
      <div class="panel-head"><h2>${icon('archive')} 完整备份与还原</h2>${pending ? statusPill('等待重启还原', 'warning') : ''}</div>
      <div class="backup-actions">
        <button type="button" data-backup-action="download" ${backupBusy || pending ? 'disabled' : ''}>${icon('download')}下载备份</button>
        <button type="button" data-backup-action="upload" ${backupBusy || pending ? 'disabled' : ''}>${icon('restore')}选择备份还原</button>
        <input id="backup-file" type="file" aria-label="选择备份文件" accept=".zip,application/zip" hidden ${backupBusy || pending ? 'disabled' : ''} />
      </div>
      <p class="muted backup-caption">ZIP${backupStatus ? ` · 上传上限 ${escapeHtml(sizeLabel(backupStatus.max_archive_bytes))}` : ''} · 还原前会校验文件并请求确认</p>
      <p class="backup-sensitive">${icon('lock')}备份含密钥和登录会话，请妥善保管，仅还原可信文件。</p>
      ${preview ? `
        <div class="backup-preview">
          <h3>备份已通过校验</h3>
          <dl class="kv"><dt>备份时间</dt><dd>${escapeHtml(localDate(preview.created_at))}</dd><dt>文件数量</dt><dd>${escapeHtml(preview.file_count)}</dd><dt>原始数据</dt><dd>${escapeHtml(sizeLabel(preview.unpacked_bytes))}</dd></dl>
          <p class="muted">${(preview.includes || []).map(escapeHtml).join(' · ')}</p>
          <p class="muted">还原前会自动保留当前数据的备份。</p>
          <label class="backup-confirm"><input id="backup-confirm" type="checkbox" ${backupBusy || pending ? 'disabled' : ''} />我确认用此备份覆盖当前全部应用数据，并重启服务。</label>
          <button class="danger" data-backup-action="restore" disabled>确认还原并重启</button>
        </div>` : ''}
      <p id="backup-message" class="${backupError ? 'backup-error' : 'muted'}" role="status" aria-live="polite">${escapeHtml(backupMessage)}</p>
      ${last ? `<p class="${last.status === 'success' ? 'muted' : 'backup-error'}">最近还原：${escapeHtml(last.message)} · ${escapeHtml(localDate(last.finished_at))}</p>` : ''}
      ${(backupStatus?.rollback_backups || []).length ? `<details class="backup-history"><summary>还原前保留的备份（${backupStatus.rollback_backups.length}）</summary>${backupStatus.rollback_backups.map((item) => `<div class="backup-history-row"><span>${escapeHtml(localDate(item.created_at))} · ${escapeHtml(sizeLabel(item.bytes))}</span><button data-rollback-id="${escapeHtml(item.id)}" ${backupBusy ? 'disabled' : ''}>下载</button></div>`).join('')}</details>` : ''}
    </section>
  `;
}

function updateBackupPanel(root) {
  const panel = root.querySelector('#backup-panel');
  if (!panel) return;
  panel.outerHTML = renderBackupPanel();
  bindBackups(root);
}

function saveBackup(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function backupOperation(root, message, operation) {
  if (backupBusy) return;
  backupBusy = true;
  backupError = false;
  backupMessage = message;
  updateBackupPanel(root);
  try {
    await operation();
  } catch (error) {
    backupError = true;
    backupMessage = error.message;
  } finally {
    backupBusy = false;
    updateBackupPanel(root);
  }
}

function bindBackups(root) {
  root.querySelector('[data-backup-action="download"]')?.addEventListener('click', () => backupOperation(root, '正在创建完整备份，完成后将开始下载…', async () => {
    const { blob } = await api.downloadBackup();
    saveBackup(blob, `tgqq-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`);
    backupMessage = '备份已生成，已开始下载。';
  }));
  root.querySelector('[data-backup-action="upload"]')?.addEventListener('click', () => root.querySelector('#backup-file').click());
  root.querySelector('#backup-file')?.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    backupPreview = null;
    if (!file) return;
    if (backupStatus && file.size > backupStatus.max_archive_bytes) {
      backupError = true;
      backupMessage = `文件超过上传上限 ${sizeLabel(backupStatus.max_archive_bytes)}`;
      updateBackupPanel(root);
      return;
    }
    backupOperation(root, `正在上传并校验 ${file.name}…`, async () => {
      backupPreview = await api.inspectBackup(file);
      backupMessage = '请核对备份信息，确认后执行还原。';
    });
  });
  root.querySelector('#backup-confirm')?.addEventListener('change', (event) => {
    const button = root.querySelector('[data-backup-action="restore"]');
    if (button) button.disabled = !event.target.checked || backupBusy || Boolean(backupStatus?.pending_restore);
  });
  root.querySelector('[data-backup-action="restore"]')?.addEventListener('click', () => {
    if (!root.querySelector('#backup-confirm')?.checked || !backupPreview) return;
    const id = backupPreview.id;
    backupOperation(root, '正在安排还原…', async () => {
      const result = await api.restoreBackup(id);
      backupPreview = null;
      backupStatus = { ...(backupStatus || {}), pending_restore: true };
      backupMessage = result.automatic_restart
        ? '服务正在重启并还原，请稍后重新打开管理台。还原结果会显示在这里。'
        : result.message;
    });
  });
  root.querySelectorAll('[data-rollback-id]').forEach((button) => button.addEventListener('click', () => backupOperation(root, '正在下载还原前备份…', async () => {
    const { blob } = await api.downloadRollback(button.dataset.rollbackId);
    saveBackup(blob, 'tgqq-before-restore.zip');
    backupMessage = '还原前备份已开始下载；可选择此文件回退。';
  })));
}

function startLoginPoll() {
  if (loginPollTimer) clearInterval(loginPollTimer);
  const deadline = Date.now() + 300_000;
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    const status = Date.now() < deadline ? selectedStatus(await refreshStatus()) : null;
    checking = false;
    if (loginPollTimer !== timer) return;
    if (Date.now() >= deadline || (status?.weixin && (!status.weixin.enabled || status.weixin.logged_in || status.weixin.login?.error))) {
      clearInterval(timer);
      loginPollTimer = null;
    }
  }, 3000);
  loginPollTimer = timer;
}
