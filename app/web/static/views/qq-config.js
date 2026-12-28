import { iconButton, platformIcon } from '../components.js?v=20261214-tide';
import { accountField, selectedStatus, selection } from './channel-accounts.js';
import { api } from '../api.js?v=20261214-tide';
import { escapeHtml, updateNotice } from '../components.js?v=20261214-tide';
import { refreshStatus, setState, state } from '../state.js?v=20261214-tide';

const options = [
  ['qq_enable_group_c2c', '接收群聊与单聊消息'],
  ['qq_enable_guild_direct_message', '接收频道私信'],
  ['qq_use_markdown', '优先发送 Markdown'],
  ['qq_allow_send_without_cached_msg_id', '允许无缓存消息 ID 时发送'],
  ['qq_download_media', '下载收到的附件'],
];

function renderForm(config, hasSecret, adding) {
  const toggle = ([name, text]) => `<label class="qq-toggle">
    <input type="checkbox" name="${name}" ${config[name] ? 'checked' : ''}>${text}</label>`;
  return `
    <form autocomplete="off" aria-busy="false">
      <header>
        ${platformIcon('qq')}
        <div><h2 id="qq-config-title">${adding ? '添加' : '配置'} QQ 机器人</h2><small>QQ 官方机器人 · WebSocket</small></div>
        ${iconButton('close', '关闭', 'data-dialog-cancel')}
      </header>
      <div class="dialog-body">
        ${adding ? accountField() : ''}
        ${toggle(['qq_enabled', '启用 QQ 机器人'])}
        <label>AppID
          <input name="qq_bot_appid" maxlength="64" inputmode="numeric" value="${escapeHtml(config.qq_bot_appid)}" placeholder="机器人 AppID">
        </label>
        <label>AppSecret
          <input name="qq_bot_secret" maxlength="512" type="password" autocomplete="new-password"
            placeholder="${hasSecret ? '已设置，留空保留原密钥' : '输入机器人密钥'}">
        </label>
        <details class="qq-options"><summary>消息与附件设置</summary>${options.map(toggle).join('')}</details>
        ${adding ? '' : '<p class="qq-restart-hint">保存后将重启整个服务，转发会短暂中断。更换 AppID 时请填写新密钥。</p>'}
        <p class="action-notice" id="qq-config-result" role="status"></p>
        <div class="qq-actions">
          <button type="button" data-qq-check>验证凭据</button>
          <button type="submit" class="primary">${adding ? '添加机器人' : '保存并重启'}</button>
        </div>
      </div>
    </form>`;
}

export function bindQQConfig(root) {
  const dialog = root.querySelector('#qq-config');
  const notice = root.querySelector('#qq-notice');
  let busy = false;

  function close() {
    if (busy) return;
    dialog.close();
    dialog.replaceChildren();
  }

  async function refreshAfterRestart() {
    // Another bot must never inherit the previous bot's target suggestions.
    setState({ qqTargets: [] });
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const status = await refreshStatus();
      if (!status) continue;
      if (notice.isConnected) updateNotice(notice, null);
      try {
        setState({ qqTargets: await api.qqTargets() });
      } catch {
        // Do not fall back to stale target IDs when the new client is still starting.
      }
      return;
    }
    if (notice.isConnected) {
      updateNotice(notice, { text: '配置已保存，尚未读到重启后的状态，请稍后刷新。', error: true });
    }
  }

  const toggle = root.querySelector('#qq-switch');
  const configure = root.querySelector('#qq-configure');
  let adding = false;
  let editing;
  function open(config, create = false) {
    if (busy || !state.status?.qq_config) return;
    adding = create;
    const status = selectedStatus(state.status);
    editing = status.qq_account;
    dialog.innerHTML = renderForm(config, !adding && status.qq_secret_configured, adding);
    dialog.showModal();
  }

  root.querySelector('#qq-add').addEventListener('click', () =>
    open({ ...state.status?.qq_config, qq_enabled: true, qq_bot_appid: '' }, true));
  configure.addEventListener('click', () => open(selectedStatus(state.status)?.qq_config));
  toggle.addEventListener('click', async () => {
    const status = selectedStatus(state.status);
    const config = status?.qq_config;
    if (busy || !config) return;
    const enabled = toggle.getAttribute('aria-checked') !== 'true';
    if (enabled && (!config.qq_bot_appid || !status.qq_secret_configured)) {
      open({ ...config, qq_enabled: true });
      return;
    }
    busy = true;
    toggle.setAttribute('aria-busy', 'true');
    toggle.disabled = configure.disabled = true;
    updateNotice(notice, { text: enabled ? '正在启动 QQ 机器人…' : '正在停用 QQ 机器人…' });
    try {
      await api.setQQEnabled(enabled, status.qq_account);
      setState({ qqTargets: [] });
      const latest = await refreshStatus();
      updateNotice(notice, latest ? null : { text: '开关已保存，请刷新查看运行状态。' });
    } catch (error) {
      updateNotice(notice, { text: error.message, error: true });
    } finally {
      busy = false;
      toggle.removeAttribute('aria-busy');
      toggle.disabled = configure.disabled = false;
    }
  });

  async function submit(check) {
    if (busy) return;
    const form = dialog.querySelector('form');
    const result = form.querySelector('#qq-config-result');
    if (!form.reportValidity()) return;
    const data = Object.fromEntries([...form.querySelectorAll('input')].map((field) =>
      [field.name, field.type === 'checkbox' ? field.checked : field.value.trim()]));
    const account = adding ? data.account : editing;
    delete data.account;
    busy = true;
    form.setAttribute('aria-busy', 'true');
    for (const field of form.elements) field.disabled = true;
    updateNotice(result, { text: check ? '正在验证凭据…' : '正在保存配置…' });
    try {
      if (check) {
        await api.checkQQ(data, account, adding);
        updateNotice(result, { text: '凭据验证通过。保存后将尝试连接 WebSocket。' });
        return;
      }
      const saved = await api.saveQQ(data, account, adding);
      if (adding) selection.qq = account;
      busy = false;
      close();
      updateNotice(notice, { text: saved.automatic_restart
        ? '配置已保存，服务正在重启。稍后将自动刷新状态。'
        : adding ? `已添加机器人 ${account}。` : '配置已保存。' });
      if (saved.automatic_restart) refreshAfterRestart();
      else await refreshStatus();
    } catch (error) {
      updateNotice(result, { text: error.message, error: true });
    } finally {
      busy = false;
      form.setAttribute('aria-busy', 'false');
      for (const field of form.elements) field.disabled = false;
    }
  }

  dialog.addEventListener('input', () => updateNotice(dialog.querySelector('#qq-config-result'), null));
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    submit(false);
  });
  dialog.addEventListener('click', (event) => {
    if (event.target.closest('[data-dialog-cancel]')) close();
    if (event.target.closest('[data-qq-check]')) submit(true);
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
}
