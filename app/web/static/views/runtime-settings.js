import { api } from '../api.js?v=20261214-tide';
import { actionIcon, escapeHtml, iconButton, updateNotice } from '../components.js?v=20261214-tide';
import { refreshStatus } from '../state.js?v=20261214-tide';

const commonSettings = new Set([
  'telegram_enabled', 'telegram_api_id', 'telegram_api_hash', 'telegram_dedupe_cross_account', 'telegram_download_media',
  'rss_enabled', 'rss_poll_seconds', 'rss_send_interval_seconds',
  'rss_translate_enabled', 'rss_translate_target', 'rss_translate_api_url', 'rss_translate_api_key', 'rss_translate_model',
  'qq_ai_moderation_enabled', 'qq_ai_moderation_confirm_blocked', 'qq_max_media_mb',
  'weixin_download_media', 'weixin_send_media', 'weixin_max_media_mb', 'weixin_pending_send_enabled',
  'forward_queue_size', 'forward_concurrency', 'media_retention_seconds', 'forward_log_retention_days',
  'rss_history_retention_days', 'log_level',
]);

const hints = {
  telegram_enabled: '先填写 API ID 和 API Hash，重启后再添加监听账号。',
  telegram_send_bot_token: '留空时依次使用 RSS 发布 Bot、管理 Bot。',
  rss_bot_token: '留空时使用管理 Bot。',
  rss_allowed_private_hosts: '仅添加可信主机名或 IP，不含协议和端口。',
  rss_translate_api_url: '支持 OpenAI 格式的接口。更换地址时请重新填写密钥。',
  qq_ai_moderation_enabled: '默认复用翻译服务，可在高级设置中单独配置接口、密钥和模型。',
  qq_ai_moderation_api_url: '未配置时使用 RSS 翻译接口。',
  qq_ai_moderation_api_key: '未配置时使用翻译密钥。',
  qq_ai_moderation_transcribe_api_url: '未配置时从审核地址推导转写接口。',
  forward_queue_size: '设为 0 表示不限容量。',
  forward_log_retention_days: '缩短保留期会在清理时删除到期记录。',
  rss_history_retention_days: '缩短保留期会在清理时删除到期历史。',
};

export function runtimeEntry() {
  return `<article class="panel runtime-panel">
    <button type="button" id="runtime-open" aria-haspopup="dialog">
      ${actionIcon('tune')}<span><strong>运行配置</strong>
      <small>Telegram · RSS · 翻译 · 审核 · 转发与存储</small></span>${actionIcon('arrow')}
    </button>
    <p id="runtime-notice" class="action-notice" role="status"></p>
    <dialog class="system-dialog" id="runtime-settings" aria-labelledby="runtime-title">
      <form autocomplete="off" novalidate>
        <header><h2 id="runtime-title">运行配置</h2>${iconButton('close', '关闭运行配置', 'data-dialog-cancel')}</header>
        <div class="runtime-search">${actionIcon('search')}<input type="search" aria-label="搜索配置" placeholder="搜索设置或环境变量名"></div>
        <div class="runtime-sections"></div>
        <footer><p role="status"></p><button class="primary" type="submit" disabled>保存并重启</button></footer>
      </form>
    </dialog>
  </article>`;
}

function fieldHtml({ name, label, type, value, configured, options }) {
  const attrs = `id="setting-${name}" name="${name}" data-kind="${type}"`;
  let input;
  if (type === 'checkbox') {
    input = `<input type="checkbox" ${attrs} ${value ? 'checked' : ''}>`;
  } else if (type === 'password') {
    input = `<input type="password" ${attrs} autocomplete="new-password" maxlength="4096"
      placeholder="${configured ? '已设置，留空保留' : '未设置'}">`;
  } else if (type === 'select') {
    input = `<select ${attrs}>${options.map(o => `<option ${value === o ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`;
  } else if (type === 'textarea') {
    input = `<textarea ${attrs} rows="4">${escapeHtml(value)}</textarea>`;
  } else {
    const numeric = ['integer', 'number'].includes(type);
    input = `<input ${attrs} ${numeric ? `type="number" min="0" step="${type === 'integer' ? '1' : 'any'}" required` : 'type="text"'}
      value="${escapeHtml(value)}">`;
  }
  return `<div class="runtime-row ${type}" data-key="${name}">
    <label for="setting-${name}" title="${name.toUpperCase()}">${escapeHtml(label)}</label>
    ${input}
    ${configured ? `<button type="button" class="clear-setting" aria-pressed="false" aria-label="清除${escapeHtml(label)}">清除</button>` : ''}
    ${hints[name] ? `<small>${hints[name]}</small>` : ''}
  </div>`;
}

function sectionHtml({ title, fields }, expanded) {
  const common = fields.filter(field => commonSettings.has(field.name));
  const advanced = fields.filter(field => !commonSettings.has(field.name));
  const split = common.length && advanced.length;
  return `<details class="runtime-group" ${expanded ? 'open' : ''}>
    <summary><span>${escapeHtml(title)}</span><small>${common.length ? fields.length + ' 项' : '高级'}</small></summary>
    ${(split ? common : fields).map(fieldHtml).join('')}
    ${split ? `<details class="runtime-advanced">
      <summary>高级设置<small>${advanced.length} 项</small></summary>
      ${advanced.map(fieldHtml).join('')}
    </details>` : ''}
  </details>`;
}

function changes(form) {
  const patch = {};
  for (const field of form.querySelectorAll('[data-kind]')) {
    if (field.dataset.kind === 'checkbox') {
      if (field.checked !== field.defaultChecked) patch[field.name] = field.checked;
    } else if (field.disabled && field.dataset.kind === 'password') {
      patch[field.name] = '';
    } else if (field.value !== field.dataset.initial || field.validity.badInput) {
      patch[field.name] = field.type === 'number' ? field.valueAsNumber : field.value;
    }
  }
  return patch;
}

export function bindRuntimeSettings(root) {
  const dialog = root.querySelector('#runtime-settings');
  const form = dialog.querySelector('form');
  const sections = form.querySelector('.runtime-sections');
  const search = form.querySelector('[type="search"]');
  const info = form.querySelector('footer p');
  const submit = form.querySelector('[type="submit"]');
  const notice = root.querySelector('#runtime-notice');
  let pending = false;
  let restart = false;
  let requestId = 0;

  function update() {
    const count = Object.keys(changes(form)).length;
    submit.disabled = !count || pending;
    updateNotice(info, { text: count
      ? `已修改 ${count} 项${restart ? '，重启会短暂中断转发。' : ''}`
      : '只保存修改过的配置。' });
  }

  async function open(telegram = false) {
    if (dialog.open || pending) return;
    const id = ++requestId;
    search.value = '';
    sections.textContent = '正在读取配置…';
    submit.disabled = true;
    info.textContent = '';
    updateNotice(notice, null);
    dialog.showModal();
    try {
      const data = await api.systemSettings();
      if (id !== requestId || !dialog.open) return;
      restart = data.automatic_restart;
      submit.textContent = restart ? '保存并重启' : '保存配置';
      sections.innerHTML = data.sections.map((section, i) => sectionHtml(section, telegram && !i)).join('')
        + '<p class="muted" hidden>没有匹配的设置。</p>';
      for (const field of sections.querySelectorAll('[data-kind]')) field.dataset.initial = field.value;
      if (search.value) filterSections();
      sections.scrollTop = 0;
      update();
    } catch (error) {
      if (id === requestId) sections.textContent = error.message;
    }
  }

  root.querySelector('#runtime-open').onclick = () => open();
  root.querySelector('#telegram-accounts').addEventListener('click', event => {
    if (event.target.closest('[data-telegram-setup]')) open(true);
  });
  function close() {
    if (pending) return;
    if (Object.keys(changes(form)).length && !window.confirm('放弃未保存的运行配置？')) return;
    requestId++;
    sections.replaceChildren();
    dialog.close();
  }
  form.querySelector('[data-dialog-cancel]').onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  function filterSections() {
    const term = search.value.trim().toLowerCase();
    let matched = 0;
    for (const section of sections.querySelectorAll('.runtime-group')) {
      const all = section.querySelector('summary span').textContent.toLowerCase().includes(term);
      let count = 0;
      for (const row of section.querySelectorAll('.runtime-row')) {
        row.hidden = !all && !row.dataset.key.includes(term) && !row.querySelector('label').textContent.toLowerCase().includes(term);
        if (!row.hidden) count++;
      }
      for (const group of [section, ...section.querySelectorAll('.runtime-advanced')]) {
        group.hidden = !group.querySelector('.runtime-row:not([hidden])');
        if (term) {
          group.dataset.wasOpen ??= String(group.open);
          group.open = !group.hidden;
        } else if ('wasOpen' in group.dataset) {
          group.open = group.dataset.wasOpen === 'true';
          delete group.dataset.wasOpen;
        }
      }
      matched += count;
    }
    const empty = sections.querySelector('p.muted');
    if (empty) empty.hidden = matched > 0;
    sections.scrollTop = 0;
  }
  search.oninput = filterSections;
  search.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) event.preventDefault();
  };
  sections.addEventListener('input', update);
  sections.addEventListener('change', update);
  sections.onclick = event => {
    const button = event.target.closest('.clear-setting');
    if (!button) return;
    const field = button.parentElement.querySelector('input');
    field.disabled = !field.disabled;
    button.setAttribute('aria-pressed', String(field.disabled));
    button.textContent = field.disabled ? '撤销清除' : '清除';
    update();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending || submit.disabled) return;
    const invalid = sections.querySelector(':invalid');
    if (invalid) {
      search.value = '';
      filterSections();
      invalid.closest('.runtime-group').open = true;
      invalid.closest('details').open = true;
      invalid.reportValidity();
      return;
    }
    const patch = changes(form);
    pending = true;
    submit.disabled = true;
    sections.inert = true;
    updateNotice(info, { text: '正在保存…' });
    try {
      const saved = await api.saveSettings(patch);
      sections.replaceChildren();
      dialog.close();
      updateNotice(notice, { text: saved.automatic_restart
        ? '已保存，正在重启服务…' : '已保存运行配置。' });
      if (saved.automatic_restart) {
        for (let i = 0; i < 8; i++) {
          await new Promise(resolve => setTimeout(resolve, 4000));
          if (await refreshStatus()) {
            updateNotice(notice, { text: '已重新连接。' });
            return;
          }
        }
        updateNotice(notice, { text: '暂未重新连接，请稍后刷新。', error: true });
      } else await refreshStatus();
    } catch (error) {
      updateNotice(info, { text: error.message, error: true });
      submit.disabled = false;
    } finally {
      pending = false;
      sections.inert = false;
    }
  };
}
