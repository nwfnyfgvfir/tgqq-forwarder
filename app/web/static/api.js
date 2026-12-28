const tg = window.Telegram?.WebApp;

export class ApiError extends Error {
  constructor(message, status, code, detail) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export async function request(path, options = {}) {
  const { responseType, ...fetchOptions } = options;
  const headers = new Headers(options.headers || {});
  const isBinary = options.body instanceof Blob || options.body instanceof ArrayBuffer;
  if (!headers.has('Content-Type') && !(options.body instanceof FormData) && !isBinary) {
    headers.set('Content-Type', 'application/json');
  }
  if (tg?.initData) {
    headers.set('X-Telegram-Init-Data', tg.initData);
  }
  const response = await fetch(path, {
    ...fetchOptions,
    headers,
    body: options.body && !(options.body instanceof FormData) && !isBinary ? JSON.stringify(options.body) : options.body,
  });
  if (response.ok && responseType === 'blob') return { blob: await response.blob() };
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) {
    const detail = payload?.detail ?? payload;
    const code = detail?.code || `http_${response.status}`;
    let message;
    if (Array.isArray(detail)) {
      message = detail.map((issue) => {
        const field = (issue.loc || []).filter((part) => part !== 'body').join('.');
        const reason = (issue.msg || '字段无效').replace(/^Value error, /, '');
        return field ? `${field}：${reason}` : reason;
      }).join('。');
    } else {
      message = typeof detail === 'string' ? detail : detail?.message;
    }
    message ||= response.statusText || `HTTP ${response.status}`;
    throw new ApiError(message, response.status, code, detail);
  }
  return payload;
}

function scoped(path, account, extra = {}) {
  const params = new URLSearchParams(extra);
  if (account) params.set('account', account);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

export const api = {
  systemSettings: () => request('/api/system/settings', { cache: 'no-store' }),
  saveSettings: (body) => request('/api/system/settings', { method: 'PATCH', cache: 'no-store', body }),
  backupStatus: () => request('/api/system/backups'),
  downloadBackup: () => request('/api/system/backups/download', { method: 'POST', responseType: 'blob' }),
  inspectBackup: (file) => request('/api/system/backups/inspect', { method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' } }),
  restoreBackup: (id) => request('/api/system/backups/restore', { method: 'POST', body: { id, confirm: true } }),
  downloadRollback: (id) => request(`/api/system/backups/rollback/${encodeURIComponent(id)}`, { responseType: 'blob' }),
  me: () => request('/api/me'),
  status: () => request('/api/status'),
  telegramLogin: (account, action, value, attemptId, create = false) => request(
    `/api/telegram/accounts/${encodeURIComponent(account)}/login`,
    { method: 'POST', cache: 'no-store', body: { action, value, attempt_id: attemptId, ...(create ? { create } : {}) } },
  ),
  pause: (paused) => request('/api/settings/paused', { method: 'PATCH', body: { paused } }),
  dialogs: (query = '', limit = 80, account = '') => {
    const params = new URLSearchParams({ query, limit });
    if (account) params.set('account', account);
    return request(`/api/dialogs?${params}`);
  },
  qqTargets: (account) => request(scoped('/api/qq-targets', account)),
  setQQEnabled: (enabled, account) => request(scoped('/api/qq/enabled', account), { method: 'PATCH', body: { enabled } }),
  checkQQ: (body, account, create) => request(scoped('/api/qq/check', account, create ? { create } : {}), { method: 'POST', cache: 'no-store', body }),
  saveQQ: (body, account, create) => request(scoped(create ? '/api/qq/accounts' : '/api/qq/config', account), { method: 'POST', cache: 'no-store', body }),
  rules: () => request('/api/rules?limit=500'),
  rule: (id) => request(`/api/rules/${id}`),
  createRule: (payload) => request('/api/rules', { method: 'POST', body: payload }),
  updateRule: (id, payload) => request(`/api/rules/${id}`, { method: 'PATCH', body: payload }),
  duplicateRule: (id, payload = {}) => request(`/api/rules/${id}/duplicate`, { method: 'POST', body: payload }),
  setRuleEnabled: (id, enabled) => request(`/api/rules/${id}/enabled`, { method: 'PATCH', body: { enabled } }),
  deleteRule: (id) => request(`/api/rules/${id}`, { method: 'DELETE' }),
  previewRule: (payload) => request('/api/rules/preview', { method: 'POST', body: payload }),
  logs: (status = '', limit = 50) => request(`/api/logs?${new URLSearchParams({ status, limit })}`),
  options: () => request('/api/options'),
  addWeixin: (account) => request(scoped('/api/weixin/accounts', account), { method: 'POST' }),
  weixinStatus: (account) => request(scoped('/api/weixin/status', account)),
  setWeixinEnabled: (enabled, account) => request(scoped('/api/weixin/enabled', account), { method: 'PATCH', body: { enabled } }),
  weixinContacts: (account) => request(scoped('/api/weixin/contacts', account)),
  weixinLogin: (force = false, account) => request(scoped('/api/weixin/login', account, force ? { force } : {}), { method: 'POST' }),
  weixinLoginStatus: (account) => request(scoped('/api/weixin/login', account)),
  weixinLogout: (account) => request(scoped('/api/weixin/logout', account), { method: 'POST' }),
  rssSubscriptions: () => request('/api/rss/subscriptions'),
  rssSubscription: (id) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}`),
  createRssSubscription: (payload) => request('/api/rss/subscriptions', { method: 'POST', body: payload }),
  updateRssSubscription: (id, payload) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
  deleteRssSubscription: (id) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  setRssEnabled: (id, enabled) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}/enabled`, { method: 'PATCH', body: { enabled } }),
  checkRssSubscription: (id) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}/check`, { method: 'POST' }),
  testSendRssSubscription: (id) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}/test-send`, { method: 'POST' }),
  retryRssSubscription: (id) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  reevaluateRssKeywords: (id) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}/reevaluate`, { method: 'POST' }),
  rssEntries: (id, limit = 50) => request(`/api/rss/subscriptions/${encodeURIComponent(id)}/entries?${new URLSearchParams({ limit })}`),
  previewRss: (payload) => request('/api/rss/preview', { method: 'POST', body: payload }),
  rssStatus: () => request('/api/rss/status'),
};
