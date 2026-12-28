import { iconButton, platformIcon } from '../components.js?v=20261214-tide';
import { accountField } from './channel-accounts.js';
import { api } from '../api.js?v=20261214-tide';
import { escapeHtml, statusPill, updateNotice } from '../components.js?v=20261214-tide';
import { refreshStatus, state } from '../state.js?v=20261214-tide';

function accountRow(item) {
  const [label, tone] = item.enabled === false ? ['停用', 'muted']
    : item.login_required ? ['待登录', 'warning']
      : item.waiting_for_others ? ['已授权', 'good']
        : item.connected ? ['在线', 'good'] : ['离线', 'muted'];
  const identity = item.username ? `@${item.username}`
    : item.user_id ? `ID ${item.user_id}` : item.phone;
  const id = escapeHtml(item.id);
  return `
    <div class="tg-account">
      <span class="tg-avatar" aria-hidden="true">${escapeHtml(item.id.slice(0, 1).toUpperCase())}</span>
      <div class="tg-account-info">
        <div><strong>${id}</strong> ${statusPill(label, tone)}</div>
        ${identity ? `<small>${escapeHtml(identity)}</small>` : ''}
        ${item.last_error ? `<small class="action-error">${escapeHtml(item.last_error)}</small>` : ''}
      </div>
      ${item.login_required && item.enabled !== false
        ? iconButton('login', `继续登录 ${item.id}`, `data-login-account="${id}"`) : ''}
    </div>`;
}

const lastList = new WeakMap();

export function updateTelegramAccounts(root, status) {
  const container = root.querySelector('#telegram-accounts');
  root.querySelector('#telegram-add').disabled = !status || status.telegram_enabled === false;
  const accounts = status?.telegram_accounts || [];
  const waiting = accounts.some((account) => account.waiting_for_others);
  const empty = !status ? '正在读取账号…' : '点击右上角添加第一个监听账号。';
  const content = status?.telegram_enabled === false
    ? '<button type="button" data-telegram-setup>设置 API 凭据并启用监听 →</button>'
    : accounts.length ? accounts.map(accountRow).join('') +
    (waiting ? '<p class="muted">所有启用的账号登录后，将一起开始监听。</p>' : '')
    : `<p class="muted">${empty}</p>`;
  if (lastList.get(container) === content) return;
  lastList.set(container, content);
  container.innerHTML = content;
}

const steps = {
  send: ['登录 Telegram', '手机号', '获取验证码'],
  code: ['输入验证码', '登录验证码', '验证并登录'],
  password: ['两步验证', '两步验证密码', '确认登录'],
};

function loginForm(account, step, phoneHint) {
  const [title, label, submit] = steps[step];
  const configured = step === 'send' && account.phone;
  const help = {
    send: configured ? `验证码将发送至已配置的手机号 ${account.phone}。` : '请填写完整手机号，包含国家或地区代码。',
    code: `验证码已发至 ${phoneHint}，请在 Telegram 或短信中查看。`,
    password: '此账号已开启两步验证，请输入 Telegram 云密码。',
  };
  const attrs = {
    send: 'type="tel" autocomplete="tel" placeholder="+86 138 0000 0000" maxlength="32"',
    code: 'type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{4,8}" maxlength="8" placeholder="输入验证码"',
    password: 'type="password" autocomplete="off" placeholder="输入两步验证密码"',
  };
  return `
    <form autocomplete="off" aria-busy="false">
      <header>
        ${platformIcon('telegram')}
        <div><h2 id="telegram-login-title">${account.create && step === 'send' ? '添加 Telegram 账号' : title}</h2>
          ${account.id ? `<small>监听账号 · ${escapeHtml(account.id)}</small>` : ''}</div>
        ${iconButton('close', '关闭', 'data-dialog-cancel')}
      </header>
      <div class="dialog-body">
        <p id="tg-login-help">${escapeHtml(help[step])}</p>
        ${account.create && step === 'send' ? accountField(account.id) : ''}
        ${configured ? '' : `<label>${label}<input ${attrs[step]} required aria-describedby="tg-login-help tg-login-error"></label>`}
        ${step === 'code' ? '<button type="button" data-login-restart>重新获取验证码</button>' : ''}
        <p id="tg-login-error" class="action-notice action-error" role="alert"></p>
        <div class="tg-login-actions">
          <button type="submit" class="primary">${submit}</button>
        </div>
      </div>
    </form>`;
}

export function bindTelegramLogin(root) {
  const dialog = root.querySelector('#telegram-login');
  const notice = root.querySelector('#telegram-notice');
  let account, attemptId, step, phoneHint;
  let busy = false;
  let timer, resendAt;

  function updateResend() {
    const resend = dialog.querySelector('[data-login-restart]');
    if (!resend?.isConnected) return clearInterval(timer);
    const left = Math.ceil((resendAt - Date.now()) / 1000);
    resend.disabled = left > 0 || busy;
    resend.textContent = left > 0 ? `${left} 秒后可重新获取` : '重新获取验证码';
    if (left <= 0) clearInterval(timer);
  }

  function show(next, message = '', resendAfter = 0) {
    clearInterval(timer);
    step = next;
    dialog.innerHTML = loginForm(account, step, phoneHint);
    dialog.querySelector('#tg-login-error').textContent = message;
    if (!dialog.open) dialog.showModal();
    (dialog.querySelector('input') || dialog.querySelector('[type="submit"]')).focus();
    if (step === 'code') {
      resendAt = Date.now() + resendAfter * 1000;
      timer = setInterval(updateResend, 1000);
      updateResend();
    }
  }

  function close() {
    clearInterval(timer);
    dialog.close();
    dialog.replaceChildren();
    account = attemptId = phoneHint = null;
  }

  root.querySelector('#telegram-add').addEventListener('click', () => {
    if (busy || dialog.open) return;
    account = { create: true, id: '' };
    updateNotice(notice, null);
    show('send');
  });

  root.querySelector('#telegram-accounts').addEventListener('click', (event) => {
    const button = event.target.closest('[data-login-account]');
    if (!button || busy || dialog.open) return;
    account = state.status?.telegram_accounts?.find((item) => item.id === button.dataset.loginAccount);
    if (!account?.login_required) return;
    updateNotice(notice, null);
    show('send');
  });

  async function submit(action) {
    if (busy || !dialog.open) return;
    if (action === 'cancel' && !attemptId) return close();
    const input = dialog.querySelector('input:not([name="account"])');
    if (account.create && action === 'send') account.id = dialog.querySelector('[name="account"]').value.trim();
    const value = action === step ? input?.value || '' : '';
    if (action === 'send') phoneHint = account.phone || `•••• ${value.replace(/\D/g, '').slice(-4)}`;
    if (input && action === step && step !== 'send') input.value = '';
    busy = true;
    const form = dialog.querySelector('form');
    form.setAttribute('aria-busy', 'true');
    const primary = form.querySelector('[type="submit"]');
    primary.textContent = ['send', 'resend'].includes(action) ? '正在发送…' : '处理中…';
    form.querySelector('#tg-login-error').textContent = '';
    for (const field of form.elements) field.disabled = true;
    try {
      const result = await api.telegramLogin(account.id, action, value, attemptId, account.create && action === 'send');
      if (result.step === 'authorized') {
        updateNotice(notice, { text: `账号 ${account.id} 已登录。` });
        close();
        await refreshStatus();
        root.querySelector('#telegram-panel')?.focus({ preventScroll: true });
      } else if (action === 'cancel') {
        close();
      } else {
        attemptId = result.attempt_id;
        show(result.step, '', result.resend_after);
      }
    } catch (error) {
      if (action === 'cancel' || error.code === 'login_unavailable') {
        close();
        if (error.code !== 'login_expired') updateNotice(notice, { error: true, text: error.message });
        await refreshStatus();
      } else if (['login_expired', 'login_failed', 'login_step'].includes(error.code)) {
        attemptId = null;
        show('send', error.message);
      } else {
        form.querySelector('#tg-login-error').textContent = error.message;
      }
    } finally {
      busy = false;
      if (form.isConnected) {
        form.setAttribute('aria-busy', 'false');
        for (const field of form.elements) field.disabled = false;
        primary.textContent = steps[step][2];
        input?.focus();
      }
      if (dialog.open && step === 'code') updateResend();
    }
  }

  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    submit(step);
  });
  dialog.addEventListener('click', (event) => {
    if (event.target.closest('[data-dialog-cancel]')) submit('cancel');
    if (event.target.closest('[data-login-restart]')) submit('resend');
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    submit('cancel');
  });
}
