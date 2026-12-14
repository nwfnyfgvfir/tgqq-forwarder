// Optional local regression check: Node 24, jsdom 26.1 (not required by the app).
// dir=$(mktemp -d); npm install --prefix "$dir" --ignore-scripts jsdom@26.1.0
// NODE_PATH="$dir/node_modules" node --test tests/mini_app_shell.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const html = await readFile(new URL('../app/web/static/index.html', import.meta.url), 'utf8');
const { window } = new JSDOM(html, { url: 'https://fixture.invalid/' });
const { document } = window;
const q = (selector) => document.querySelector(selector);
const click = (selector) => {
  const node = q(selector);
  assert.ok(node, selector);
  node.click();
};
const idle = () => new Promise((resolve) => setImmediate(resolve));
const nav = (page) => click(`.nav-item[data-route="${page}"]`);
const logRequests = [];
const status = {
  forwarding_paused: false, total_logs: 4872, total_rules: 2, enabled_rules: 1,
  queue_size: 3, queue_max_size: 500,
  telegram_accounts: [{ id: 'news<test>', connected: true }], telegram_dedupe_cross_account: true,
  qq_enabled: true, qq_status: 'running', weixin: { enabled: false },
};
const rule = {
  id: 1, name: '新闻', source_platform: 'telegram', source_chat_id: '-1001',
  match_mode: 'all', priority: 1, enabled: true, message_template: '{text}',
  targets: [{ platform: 'qq', target_type: 'group', target_id: 'fixture' }],
};
const rows = Array.from({ length: 54 }, (_, id) => ({
  id, status: id === 6 || id === 41 ? 'failed' : 'success',
  rule_id: 1, source_platform: 'telegram', target_platform: 'qq',
  error_message: id === 6 ? '<error>timeout' : null,
}));
const fixtures = {
  '/api/me': { user: { display_name: 'Test' } }, '/api/status': status,
  '/api/rules': [rule], '/api/options': {}, '/api/qq-targets': [],
  '/api/system/backups': {}, '/api/rules/1': rule,
  '/api/rss/subscriptions': [{
    id: 9, name: '测试订阅', feed_url: 'https://fixture.invalid/news.xml',
    tg_chat_id: '-1001', interval_seconds: 600, enabled: true, pending_count: 1,
  }],
  '/api/rss/status': { enabled: true, publisher_configured: true, worker_running: true, telegram_ready: true },
  '/api/rss/subscriptions/9/entries': [{ id: 7, title: '历史记录', status: 'pending' }],
};
let back;
let confirm;
let poll;
let scrollTarget;
let saveResult;
window.Telegram = { WebApp: {
  platform: 'unknown', ready() {}, expand() {},
  BackButton: { onClick(fn) { back = fn; }, hide() {}, show() {} },
  showConfirm(_, fn) { confirm = fn; },
} };
window.scrollTo = (_, y) => { window.scrollY = y; };
// jsdom does not implement native dialog methods or actual layout.
window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
window.HTMLDialogElement.prototype.close = function () { this.open = false; };
window.HTMLElement.prototype.scrollIntoView = function () { scrollTarget = this.id; };
Object.assign(globalThis, {
  window, document, Element: window.Element, HTMLElement: window.HTMLElement, HTMLButtonElement: window.HTMLButtonElement,
  CSS: { escape: String }, FormData: window.FormData,
  fetch: async (path, options) => {
    const { pathname, searchParams } = new URL(path, window.location.href);
    if (pathname === '/api/logs') {
      const filter = searchParams.get('status');
      const limit = Number(searchParams.get('limit'));
      logRequests.push([filter, limit]);
      return Response.json(rows.filter((row) => !filter || row.status === filter).slice(0, limit));
    }
    if (pathname === '/api/rules' && options.method === 'POST') {
      return new Promise((resolve) => { saveResult = (data) => resolve(Response.json(data)); });
    }
    assert.ok(pathname in fixtures && !options.method, path);
    return Response.json(fixtures[pathname]);
  },
});
const realInterval = globalThis.setInterval;
globalThis.setInterval = (fn) => { poll = fn; };
const entry = q('script[type="module"]').getAttribute('src');
await import(new URL(`../app/web${entry}`, import.meta.url));
globalThis.setInterval = realInterval;
await idle();
after(() => window.close());

test('overview links to the full failed log query, not just recent rows', async () => {
  nav('dashboard');
  await idle();
  assert.equal(document.querySelectorAll('#dashboard-recent-logs details').length, 5);
  assert.match(q('#dashboard-log-count').textContent, /最近 30 条中 1 条失败/);
  assert.ok(q('#dashboard-log-count.has-failures'));
  assert.equal(q('#dashboard-queue-size').textContent, '3 / 500');
  click('#dashboard-log-count');
  await idle();
  assert.deepEqual(logRequests.at(-1), ['failed', 50]);
  assert.equal(q('[data-action="logs-filter"][aria-pressed="true"]').dataset.status, 'failed');
  assert.ok(q('[data-log-id="41"]'));
  click('[data-log-id="6"] summary');
  click('[data-action="logs-refresh"]');
  await idle();
  assert.ok(q('[data-log-id="6"][open]'));
  assert.equal(q('[data-log-id="6"] pre').textContent, '<error>timeout');
  for (const filter of ['success', 'pending', 'skipped', '', 'failed']) {
    click(`[data-action="logs-filter"][data-status="${filter}"]`);
    await idle();
    assert.deepEqual(logRequests.at(-1), [filter, 50]);
  }
  back();
  click('.dashboard-view [data-route="logs"][data-status=""]');
  await idle();
  assert.deepEqual(logRequests.at(-1), ['', 50]);
});

test('channel focus survives polls and opens only the corresponding platform', async () => {
  nav('dashboard');
  await idle();
  for (const platform of ['telegram', 'qq', 'weixin']) {
    const button = q(`#dashboard-signals [data-platform="${platform}"]`);
    button.focus();
    poll();
    await idle();
    assert.equal(document.activeElement, button);
    button.click();
    await idle();
    assert.equal(document.activeElement.id, `${platform}-panel`);
    assert.equal(scrollTarget, `${platform}-panel`);
    assert.match(q('#telegram-accounts').textContent, /news<test> 在线/);
    assert.equal(q('#qq-socket').textContent, 'running');
    assert.equal(q('[data-action="weixin-login"]'), null);
    assert.equal(q('[data-appearance-shortcut]'), null);
    q('[data-mode="dark"]').focus();
    poll();
    await idle();
    assert.equal(document.activeElement, q('[data-mode="dark"]'));
    back();
  }
});

test('Studio preserves source, scroll, filters and unsaved changes on native and visible exits', async () => {
  nav('dashboard');
  assert.equal(q('.side-rail [data-route="studio"]'), null);
  click('.dashboard-view [data-route="studio"]');
  click('[data-action="studio-back"]');
  assert.ok(q('.dashboard-view'));
  click('.dashboard-rules');
  await idle();
  assert.ok(q('#rules-view [data-route="studio"]'));
  q('#rule-search').value = '新闻';
  q('#rule-search').dispatchEvent(new window.Event('input'));
  click('[data-rule-filter="enabled"]');
  window.scrollY = 320;
  click('[data-action="edit"]');
  const target = q('[data-field="target_id"]');
  target.value = 'changed';
  for (const leave of [back, () => click('[data-action="studio-back"]'), () => nav('logs')]) {
    confirm = null;
    leave();
    assert.equal(typeof confirm, 'function');
    confirm(false);
    assert.equal(q('[data-field="target_id"]'), target);
    assert.equal(target.value, 'changed');
  }
  back();
  confirm(true);
  await idle();
  assert.equal(q('#rule-search').value, '新闻');
  assert.ok(q('[data-rule-filter="enabled"][aria-pressed="true"]'));
  assert.equal(window.scrollY, 320);
});

test('save is not interrupted by navigation; merge outcomes are not reported as new rules', async () => {
  nav('dashboard');
  click('.dashboard-view [data-route="studio"]');
  q('[name="name"]').value = '新闻';
  q('[name="keywords"]').value = 'news';
  click('[data-action="add-target"]');
  q('[data-field="target_id"]').value = 'fixture';
  click('.save-button');
  back();
  assert.ok(q('#rule-form[aria-busy="true"]'));
  saveResult({ rule, created: false, updated: true });
  await idle();
  assert.match(q('#dashboard-rule-notice').textContent, /配置已合并到规则「新闻」/);
});

test('native Back consumes RSS dialogs, Studio and detail in order without losing drafts', async () => {
  nav('subscriptions');
  await idle();
  const rss = (action) => click(`[data-rss-action="${action}"]`);
  rss('new');
  const field = q('#rss-editor-slot[open] #rss-name');
  field.value = '本地未保存';
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
  back();
  assert.ok(q('#rss-command-slot[open] [data-rss-action="discard"]'));
  back();
  assert.equal(q('#rss-editor-slot[open] #rss-name').value, '本地未保存');
  nav('logs');
  assert.ok(q('#rss-command-slot[open] [data-rss-action="discard"]'));
  rss('discard');
  assert.equal(q('dialog[open]'), null);

  click('[data-filter="pending"]');
  window.scrollY = 240;
  click('.sub-main[data-rss-action="history"]');
  await idle();
  assert.match(q('#rss-history-slot').textContent, /历史记录/);
  window.scrollY = 66;
  rss('rule');
  await idle();
  assert.ok(q('#rss-command-slot[open] [data-rss-action="edit-rule"]'));
  back();
  assert.equal(q('dialog[open]'), null);
  assert.ok(q('[data-rss-id="9"][data-open]'));
  rss('rule');
  await idle();
  rss('edit-rule');
  await idle();
  assert.equal(q('#rule-form').dataset.editId, '1');
  back();
  await idle();
  assert.equal(window.scrollY, 66);
  assert.ok(q('[data-rss-id="9"][data-open]'));
  assert.ok(q('[data-filter="pending"][aria-pressed="true"]'));
  rss('rule');
  await idle();
  rss('new-rule');
  assert.equal(q('[name="source_chat_id"]').value, '-1001');
  assert.equal(q('[name="source_sender_is_bot"]').value, '');
  click('[data-action="add-target"]');
  q('[data-field="target_id"]').value = 'fixture';
  click('.save-button');
  saveResult({ rule, created: false, updated: false });
  await idle();
  assert.match(q('[data-rss-id="9"] [data-rss-notice]').textContent, /已存在相同配置的规则「新闻」/);
  assert.equal(window.scrollY, 66);
  back();
  assert.equal(q('#subscriptions-view').hasAttribute('data-detail'), false);
  assert.equal(window.scrollY, 240);
  back();
  assert.ok(q('.dashboard-view'));
});
