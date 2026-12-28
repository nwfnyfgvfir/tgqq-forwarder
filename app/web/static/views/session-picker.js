import { api } from '../api.js?v=20261214-tide';
import { escapeHtml, platformLabel, short } from '../components.js?v=20261214-tide';
import { state } from '../state.js?v=20261214-tide';

const qqTypes = { group: 'group', channel: 'channel', c2c: 'private', dms: 'private' };
const labels = { group: '群组', channel: '频道', private: '私聊', unknown: '会话' };

export function sessionPicker(value, source = false) {
  const label = source ? '来源会话' : '接收会话';
  return `
    <div class="session-picker">
      <div class="picker-label">${label}<button type="button" data-picker-mode>手动填写</button></div>
      <button type="button" class="picker-trigger" aria-label="选择${label}" aria-expanded="false">
        <span></span>
      </button>
      <input hidden aria-label="${label} ID" ${source ? 'name="source_chat_id"' : 'data-field="target_id" maxlength="128"'} value="${escapeHtml(value ?? '')}" />
      <div class="picker-options" hidden>
        <input type="search" placeholder="搜索名称或 ID" aria-label="搜索${label}" autocomplete="off" />
        <div class="picker-results" aria-live="polite"></div>
      </div>
      <small class="picker-note" hidden></small>
    </div>`;
}

function contactNote(item) {
  if (item.token_stale || !item.has_context_token) return '需对方先发消息';
  if (!item.token_updated_at) return '可发送';
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - item.token_updated_at) / 60));
  return `可发送 · ${minutes < 60 ? minutes + ' 分钟' : minutes < 2880
    ? Math.floor(minutes / 60) + ' 小时' : Math.floor(minutes / 1440) + ' 天'}前刷新`;
}

function choices(platform, items, targetType) {
  if (platform === 'qq') {
    return items.filter(item => !targetType || item.target_type === targetType).map(item => ({
      platform, id: item.target_id, name: item.display_name || 'QQ 会话',
      type: qqTypes[item.target_type], note: item.target_type === 'dms' ? '频道私信' : '',
    }));
  }
  if (platform === 'weixin') {
    return items.map(item => ({
      platform, id: item.user_id, name: item.name || '微信好友', type: 'private',
      note: targetType ? contactNote(item) : '',
    }));
  }
  return items.map(item => ({
    platform, id: String(item.id), name: item.name || 'Telegram 会话',
    type: item.type, account: item.account_id, note: item.account_id,
  }));
}

// The original ID field remains the only submitted value, including for manual edits.
export function bindSessionPicker(container, getContext, onSelect) {
  const picker = container.querySelector('.session-picker');
  const trigger = picker.querySelector('.picker-trigger');
  const mode = picker.querySelector('[data-picker-mode]');
  const field = picker.querySelector('input');
  const panel = picker.querySelector('.picker-options');
  const query = panel.querySelector('input');
  const results = panel.querySelector('.picker-results');
  const note = picker.querySelector('.picker-note');
  const source = field.name === 'source_chat_id';
  let request = 0;
  let items = [];
  let messages = [];
  let selected;

  function close() {
    request++;
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    query.value = '';
    results.replaceChildren();
  }

  function update() {
    const { platform, targetType } = getContext();
    const value = field.value.trim();
    const match = selected?.id === value ? selected : null;
    const empty = source ? '任意会话' : platform === 'weixin' ? '选择微信联系人' : platform === 'qq' ? '选择 QQ 会话' : '选择 Telegram 会话';
    trigger.querySelector('span').textContent = value
      ? match ? `${match.name} · ${short(value, 21)}` : value
      : empty;
    trigger.classList.toggle('has-value', Boolean(value));
    field.placeholder = source ? '留空匹配任意会话' : platform === 'telegram'
      ? targetType === 'chat' ? '会话 ID、@用户名或 me' : '会话 ID 或 @用户名'
      : platform === 'weixin' ? '微信联系人 ID' : 'QQ 目标 ID';
    note.textContent = targetType === 'bot' ? '列表来自用户账号，请确认 Bot 有发送权限。'
      : platform === 'weixin' && !source ? match?.note || '' : '';
    note.hidden = !note.textContent;
  }

  function render() {
    const search = query.value.trim().toLowerCase();
    const options = items.map((item, index) => {
      if (search && ![item.id, item.name].some(text => text.toLowerCase().includes(search))) return '';
      const info = [platformLabel(item.platform), labels[item.type], item.note].filter(Boolean).join(' · ');
      return `<button type="button" data-choice="${index}" class="picker-choice">
        <strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(info)}</small>
        <code>${escapeHtml(item.id)}</code></button>`;
    }).join('');
    results.innerHTML = (source && !search ? '<button type="button" data-choice="-1">任意会话</button>' : '')
      + options + (options ? '' : `<p>${escapeHtml(search ? '没有匹配的会话' : messages.join(' ') || '暂无会话，可手动填写 ID')}</p>`);
  }

  async function open() {
    const token = ++request;
    const { platform, account, targetType, chatType } = getContext();
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    items = [];
    messages = ['正在读取会话…'];
    render();
    const waiting = state.status?.telegram_accounts?.find(item => item.authorized && item.waiting_for_others);
    const sources = [];
    if ((!platform || platform === 'telegram') && state.status?.telegram_enabled !== false) {
      sources.push({ key: 'telegram', load: () => api.dialogs('', 200, account || waiting?.id || '') });
    }
    const lists = {
      qq: state.status?.qq_accounts || [{ account_id: '', config: { qq_enabled: state.status?.qq_enabled !== false } }],
      weixin: state.status?.weixin_accounts || [state.status?.weixin].filter(Boolean),
    };
    for (const [key, accounts] of Object.entries(lists)) {
      if (platform && platform !== key) continue;
      for (const item of (source && !account ? accounts : account
        ? accounts.filter(x => x.account_id === account) : accounts.slice(0, 1))) {
        if (!(key === 'qq' ? item.config.qq_enabled : item.enabled)) continue;
        const id = item.account_id;
        sources.push({ key, id: accounts.length > 1 ? id : null,
          load: () => key === 'qq' ? api.qqTargets(id) : api.weixinContacts(id) });
      }
    }
    const empty = {
      qq: '没有匹配的缓存会话，请先与机器人互动。',
      weixin: '暂无联系人，请登录微信并让对方发来消息。',
      telegram: '没有匹配的会话，请确认账号已登录。',
    };
    if (platform && !sources.length) {
      messages = [`${platformLabel(platform)} 未启用，请先在系统设置中启用。`];
      render();
      return;
    }
    const batches = await Promise.allSettled(sources.map(item => item.load()));
    if (token !== request || !picker.isConnected) return;
    messages = [];
    batches.forEach((batch, index) => {
      const { key, id } = sources[index];
      if (batch.status === 'rejected') {
        messages.push(batch.reason.message);
        return;
      }
      const list = choices(key, batch.value, targetType).filter(item => !chatType || item.type === chatType);
      if (!list.length && !messages.includes(empty[key])) messages.push(empty[key]);
      if (id && source) for (const item of list) {
        item.account = id;
        item.note = [id, item.note].filter(Boolean).join(' · ');
      }
      items.push(...list);
    });
    render();
  }

  trigger.addEventListener('click', () => {
    if (panel.hidden) open();
    else close();
  });
  mode.addEventListener('click', () => {
    close();
    field.hidden = !field.hidden;
    trigger.hidden = !field.hidden;
    mode.textContent = field.hidden ? '手动填写' : '从列表选择';
    (field.hidden ? trigger : field).focus();
    if (field.hidden) open();
  });
  query.addEventListener('input', render);
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) event.preventDefault();
  });
  picker.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      close();
      trigger.focus();
    }
  });
  field.addEventListener('input', () => {
    selected = null;
    update();
  });
  results.addEventListener('click', event => {
    const button = event.target.closest('[data-choice]');
    if (!button) return;
    selected = items[Number(button.dataset.choice)];
    field.value = selected?.id || '';
    onSelect(selected);
    close();
    update();
    trigger.focus();
    field.dispatchEvent(new window.Event('change', { bubbles: true }));
  });

  function reset(clear = true) {
    close();
    if (clear) field.value = '';
    const { platform, targetType, account } = getContext();
    const primary = state.status?.[`${platform}_accounts`]?.[0]?.account_id;
    const cached = account && account !== primary ? [] : platform === 'qq' ? state.qqTargets : platform === 'weixin' ? state.options?.weixin_contacts : [];
    selected = choices(platform, cached || [], targetType).find(item => item.id === field.value);
    update();
  }
  reset(false);
  return reset;
}
