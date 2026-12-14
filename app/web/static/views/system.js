import { renderThemeSettings } from '../themes.js?v=20261214-routes';
import { api } from '../api.js?v=20261214-routes';
import { channelStatuses, escapeHtml, pageHeader, statusPill, updateNotice } from '../components.js?v=20261214-routes';
import { refreshStatus, state } from '../state.js?v=20261214-routes';

let loginPollTimer = null;
let weixinBusy = false;
let weixinNotice = null;
let backupStatus = null;
let backupPreview = null;
let backupBusy = false;
let backupMessage = '';
let backupError = false;
let backupStatusLoading = false;

export function renderSystem(state) {
  const status = state.status || {};
  const user = state.me?.user;
  return `
    ${pageHeader('SYSTEM NODE', '系统与部署', '管理运行状态、完整备份与还原。', `
      <div class="system-about" role="group" aria-label="关于 TGQQ Forwarder">
        <span>TGQQ Forwarder <strong id="build-version"></strong></span>
        <a href="https://github.com/nwfnyfgvfir/tgqq-forwarder" target="_blank" rel="noopener noreferrer"
           title="nwfnyfgvfir/tgqq-forwarder">GitHub 源码 <span aria-hidden="true">↗</span></a>
      </div>`)}
    <p id="system-status-error" class="action-notice" role="status"></p>
    ${renderThemeSettings()}
    <section class="two-column" aria-label="通道详情">
      <article id="telegram-panel" class="panel system-platform" tabindex="-1" aria-labelledby="telegram-heading">
        <div class="panel-head"><h2 id="telegram-heading">Telegram</h2><div id="telegram-status"></div></div>
        <dl class="kv">
          <dt>监听账号</dt><dd id="telegram-accounts"></dd>
          <dt>跨账号去重</dt><dd id="telegram-dedupe"></dd>
        </dl>
      </article>
      <article id="qq-panel" class="panel system-platform" tabindex="-1" aria-labelledby="qq-heading">
        <div class="panel-head"><h2 id="qq-heading">QQ 机器人</h2><div id="qq-status"></div></div>
        <dl class="kv">
          <dt>机器人</dt><dd id="qq-enabled"></dd>
          <dt>WebSocket</dt><dd id="qq-socket"></dd>
        </dl>
      </article>
    </section>
    <section class="panel system-platform" id="weixin-panel" tabindex="-1" aria-label="个人微信">${renderWeixinPanel(status.weixin)}</section>
    ${renderBackupPanel()}
    <section class="two-column">
      <article class="panel">
        <div class="panel-head"><h2>Mini App</h2><div id="mini-app-status"></div></div>
        <dl class="kv">
          <dt>公开 URL</dt><dd id="mini-app-url"></dd>
          <dt>当前管理员</dt><dd>${escapeHtml(user ? `${user.display_name} (${user.id})` : '-')}</dd>
          <dt>鉴权方式</dt><dd>Telegram WebApp initData HMAC + 管理员白名单</dd>
        </dl>
      </article>
      <article class="panel">
        <div class="panel-head"><h2>部署检查</h2></div>
        <ol class="deploy-list">
          <li>公网域名必须启用 HTTPS，Telegram 客户端不会接受普通 HTTP。</li>
          <li>反向代理转发到容器内 <code>MINI_APP_PORT</code>。</li>
          <li>BotFather 配置 Menu Button 或通过管理 Bot 的按钮打开。</li>
          <li>非 <code>ADMIN_TELEGRAM_USER_IDS</code> 用户即使打开页面也无法调用 API。</li>
        </ol>
      </article>
    </section>
    <details class="panel">
      <summary>API 读数</summary>
      <pre class="json-dump" id="system-status-dump"></pre>
    </details>
  `;
}

function renderWeixinPanel(weixin) {
  if (!weixin?.enabled) {
    return `
      <div class="panel-head"><h2>个人微信</h2>${statusPill('未配置', 'muted')}</div>
      <p class="muted">设置 <code>WEIXIN_ENABLED=true</code> 并重启后，可扫码登录个人微信。</p>
    `;
  }
  return `
    <div class="panel-head"><h2>个人微信</h2><div id="weixin-status"></div></div>
    <dl class="kv" id="weixin-details"></dl>
    <div id="weixin-qr"></div>
    <div class="card-actions">
      <button type="button" data-action="weixin-login">扫码登录</button>
      <button type="button" class="danger" data-action="weixin-logout">退出登录</button>
    </div>
    <p class="action-notice" id="weixin-login-hint" role="status"></p>
    <p class="muted">微信只能向最近主动给本号发过消息的联系人发送消息。</p>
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
    panel.innerHTML = renderWeixinPanel(weixin);
  }
  if (!weixin?.enabled) return;
  panel.querySelector('#weixin-status').innerHTML = statusPill(weixin.logged_in ? '已登录' : '未登录', weixin.logged_in ? 'good' : 'warning');
  panel.querySelector('#weixin-details').innerHTML = `
        <dt>账号</dt><dd>${escapeHtml(weixin.account_user_id || weixin.account_id)}</dd>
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
  login.textContent = weixin.login?.pending ? '刷新二维码' : '扫码登录';
  login.disabled = weixinBusy;
  panel.querySelector('[data-action="weixin-logout"]').disabled = weixinBusy || !weixin.logged_in;
  updateNotice(panel.querySelector('#weixin-login-hint'), weixinNotice);
}

// Only focus on entry from a channel, never on subsequent background refreshes.
export function focusSystemPlatform(root, platform) {
  if (!['telegram', 'qq', 'weixin'].includes(platform)) return;
  const panel = root.querySelector(`#${platform}-panel`);
  panel.focus({ preventScroll: true });
  panel.scrollIntoView({ block: 'center' });
}

function updateChannels(root, status) {
  const channels = channelStatuses(status);
  for (const platform of ['telegram', 'qq']) {
    const { label, tone } = channels[platform];
    root.querySelector(`#${platform}-status`).innerHTML = statusPill(label, tone);
  }
  const accounts = status?.telegram_accounts || [];
  root.querySelector('#telegram-accounts').textContent = accounts.length
    ? accounts.map((item) => `${item.id} ${item.enabled === false ? '停用' : item.connected ? '在线' : '离线'}`).join(' · ')
    : status ? '暂无' : '—';
  root.querySelector('#telegram-dedupe').textContent = !status ? '—' : status.telegram_dedupe_cross_account ? '已开启' : '已关闭';
  root.querySelector('#qq-enabled').textContent = !status ? '—' : status.qq_enabled ? '已启用' : '未启用';
  root.querySelector('#qq-socket').textContent = status?.qq_status || '—';
  updateWeixinPanel(root, status?.weixin);
}

export function updateSystem(root, current) {
  const status = current.status || {};
  root.querySelector('#build-version').textContent = current.status ? status.build_version || '版本未标注' : '版本未知';
  root.querySelector('#mini-app-status').innerHTML = statusPill(status.mini_app_enabled ? '已启用' : '未启用', status.mini_app_enabled ? 'good' : 'warning');
  root.querySelector('#mini-app-url').textContent = status.mini_app_public_url || '未配置';
  root.querySelector('#system-status-dump').textContent = JSON.stringify(status, null, 2);
  const error = current.statusError;
  updateNotice(root.querySelector('#system-status-error'), error && { text: `状态读取失败：${error.message}`, error: true });
  updateChannels(root, current.status);
}

export function bindSystem(root) {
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

async function runWeixinAction(root, action) {
  if (weixinBusy) return;
  const login = action === 'weixin-login';
  weixinBusy = true;
  weixinNotice = { text: login ? '正在申请二维码…' : '正在退出登录…' };
  updateWeixinPanel(root, state.status?.weixin);
  try {
    if (login) {
      await api.weixinLogin(true);
      startLoginPoll();
    } else {
      await api.weixinLogout();
      clearInterval(loginPollTimer);
      loginPollTimer = null;
    }
    weixinNotice = login ? null : { text: '已退出微信登录。' };
    await refreshStatus();
  } catch (error) {
    weixinNotice = { text: `${login ? '申请二维码' : '退出登录'}失败：${error.message}`, error: true };
  } finally {
    weixinBusy = false;
    updateWeixinPanel(root, state.status?.weixin);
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
      <div class="panel-head"><div><p class="eyebrow">FULL SNAPSHOT</p><h2>完整备份与还原</h2></div>${statusPill(pending ? '等待重启还原' : '全部应用数据', pending ? 'warning' : 'neutral')}</div>
      <p class="muted">规则与目标、RSS 订阅和历史、转发日志、全部配置、Telegram / 微信登录会话、媒体及日志文件。</p>
      <div class="backup-actions">
        <div class="backup-action">
          <span class="backup-step">01 / 导出</span><h3>保存完整备份</h3>
          <p class="muted">下载一个 ZIP 文件，用于迁移或恢复到当前时点。</p>
          <button data-backup-action="download" ${backupBusy || pending ? 'disabled' : ''}>下载完整备份</button>
        </div>
        <div class="backup-action">
          <span class="backup-step">02 / 还原</span><h3>从备份恢复</h3>
          <p class="muted">先检查文件，再确认覆盖。还原前会自动保留当前数据的备份。</p>
          <label class="backup-file-label">选择备份文件<input id="backup-file" type="file" accept=".zip,application/zip" ${backupBusy || pending ? 'disabled' : ''} /></label>
          ${backupStatus ? `<p class="muted">上传上限 ${escapeHtml(sizeLabel(backupStatus.max_archive_bytes))}</p>` : ''}
        </div>
      </div>
      <p class="backup-sensitive">备份包含 API Key、机器人凭据和登录会话，请仅保存到可信位置、仅还原可信备份。</p>
      ${preview ? `
        <div class="backup-preview">
          <h3>备份已通过校验</h3>
          <dl class="kv"><dt>备份时间</dt><dd>${escapeHtml(localDate(preview.created_at))}</dd><dt>文件数量</dt><dd>${escapeHtml(preview.file_count)}</dd><dt>原始数据</dt><dd>${escapeHtml(sizeLabel(preview.unpacked_bytes))}</dd></dl>
          <p class="muted">${(preview.includes || []).map(escapeHtml).join(' · ')}</p>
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
  const deadline = Date.now() + 180_000;
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    const status = Date.now() < deadline ? await refreshStatus() : null;
    checking = false;
    if (loginPollTimer !== timer) return;
    if (Date.now() >= deadline || (status?.weixin && !status.weixin.login?.pending)) {
      clearInterval(timer);
      loginPollTimer = null;
    }
  }, 3000);
  loginPollTimer = timer;
}
