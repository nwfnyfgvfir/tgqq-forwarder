import { escapeHtml } from '../components.js?v=20261214-tide';

export const selection = { qq: '', weixin: '' };

export function selectedStatus(status) {
  if (!status) return status;
  const current = (items, id) => items?.find(item => item.account_id === id) || items?.[0];
  const qq = current(status.qq_accounts, selection.qq);
  const weixin = current(status.weixin_accounts, selection.weixin) || status.weixin;
  return {
    ...status, weixin,
    qq_accounts: undefined, weixin_accounts: undefined,
    qq_account: qq?.account_id,
    qq_status: qq?.status ?? status.qq_status,
    qq_enabled: qq?.config.qq_enabled ?? status.qq_enabled,
    qq_secret_configured: qq?.secret_configured ?? status.qq_secret_configured,
    qq_config: qq?.config || status.qq_config,
  };
}

export function accountField(value = '') {
  return `<label>账号名称<input name="account" required maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}"
    placeholder="例如 work，使用字母或数字" autocapitalize="off" spellcheck="false"
    title="字母或数字开头，可包含下划线和短横线" value="${escapeHtml(value)}"></label>`;
}

export function updateAccountTabs(root, status, platform, active) {
  const container = root.querySelector(`#${platform}-tabs`);
  const items = status?.[`${platform}_accounts`] || [];
  container.hidden = items.length < 2;
  if (container.hidden) return;
  const html = items.map((item, i) => {
    const id = escapeHtml(item.account_id);
    const enabled = platform === 'qq' ? item.config.qq_enabled : item.enabled;
    const online = platform === 'qq' ? item.status === 'running' : item.connected;
    const tone = enabled ? (online ? 'online' : 'pending') : 'off';
    return `<button type="button" data-channel="${platform}" data-account="${id}"
      aria-pressed="${item.account_id === active}" title="${id}"><i class="${tone}"></i>
      <span>${i === 0 && id === 'default' ? '默认' : id}</span></button>`;
  }).join('');
  if (container._list !== html) {
    container._list = html;
    const focused = container.contains(document.activeElement);
    container.innerHTML = html;
    const selected = container.querySelector('[aria-pressed=true]');
    if (focused) selected?.focus({ preventScroll: true });
    if (selected) container.scrollLeft = selected.offsetLeft - (container.clientWidth - selected.offsetWidth) / 2;
  }
}
