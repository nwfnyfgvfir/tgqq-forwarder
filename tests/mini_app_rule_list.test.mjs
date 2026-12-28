// Optional local regression check, as in mini_app_shell.test.mjs (Node 24, jsdom 26).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const html = await readFile(new URL('../app/web/static/index.html', import.meta.url), 'utf8');
const { window } = new JSDOM(html, { url: 'https://fixture.invalid/' });
const { document } = window;
const q = (selector) => document.querySelector(selector);
const row = (id, selector = '') => q(`[data-rule-id="${id}"] ${selector}`);
const idle = () => new Promise((resolve) => setImmediate(resolve));
const search = (text) => {
  q('#rule-search').value = text;
  q('#rule-search').dispatchEvent(new window.Event('input'));
};

const rule = {
  id: 1, name: '完整名称<test>' + '周报'.repeat(40), priority: 3, enabled: true,
  source_platform: 'telegram', source_chat_id: '-1001234567890', source_account_id: '监听账号',
  source_sender_id: 715, match_mode: 'keywords', keywords: ['开源'], message_template: '{text}',
  targets: [
    { platform: 'qq', target_type: 'group', target_id: 'disabled-first', enabled: false },
    { platform: 'telegram', target_type: 'chat', target_id: '-1002', account_id: '发送账号' },
    { platform: 'weixin', target_type: 'friend', target_id: 'wxid_' + 'a'.repeat(120), enabled: true },
  ],
};
const fixtures = {
  '/api/me': {}, '/api/status': {}, '/api/options': {}, '/api/qq-targets': [],
  '/api/logs': [], '/api/rss/status': {}, '/api/rss/subscriptions': [], '/api/dialogs': [],
  '/api/rules': [
    rule,
    { ...rule, id: 2, name: '无启用目标', targets: [rule.targets[0]] },
    { ...rule, id: 3, name: '旧规则', enabled: false, targets: [], qq_target_id: 'legacy-id' },
  ],
};
let back;
let confirm;
const writes = [];
window.Telegram = { WebApp: {
  platform: 'unknown', ready() {}, expand() {},
  BackButton: { onClick(fn) { back = fn; }, hide() {}, show() {} },
  showConfirm(_, fn) { confirm = fn; },
} };
window.scrollTo = (_, y) => { window.scrollY = y; };
Object.assign(globalThis, {
  window, document, CSS: { escape: String }, FormData: window.FormData,
  HTMLElement: window.HTMLElement, HTMLButtonElement: window.HTMLButtonElement, Element: window.Element,
  fetch: async (path, { method, body }) => {
    const key = new URL(path, window.location.href).pathname;
    if (!method) return Response.json(fixtures[key]);
    writes.push([method, key, body && JSON.parse(body)]);
    const rules = fixtures['/api/rules'];
    if (key === '/api/rules/1/duplicate') {
      rules.push({ ...rule, id: 4, enabled: false });
      return Response.json(rules.at(-1));
    }
    if (key === '/api/rules/4/enabled') {
      rules.at(-1).enabled = true;
      return Response.json(rules.at(-1));
    }
    if (key === '/api/rules/4' && method === 'DELETE') {
      rules.pop();
      return Response.json({});
    }
    return Response.json({ detail: 'fixture error' }, { status: 400 });
  },
});
const interval = globalThis.setInterval;
globalThis.setInterval = () => {};
await import(new URL('../app/web' + q('script[type="module"]').getAttribute('src'), import.meta.url));
globalThis.setInterval = interval;
after(() => window.close());
await idle();
q('.nav-item[data-route="rules"]').click();
await idle();

test('route counts only enabled targets; disclosure retains the full name and all IDs', () => {
  const route = row(1, '.entry-route');
  assert.match(route.textContent, /→\s+TG -1002/);
  assert.equal(route.querySelector('b').textContent, '+1');
  assert.doesNotMatch(route.textContent, /disabled-first/);
  assert.match(row(2, '.entry-route').textContent, /目标全停用/);
  assert.match(row(2, '.rule-status').textContent, /启用/);
  assert.match(row(3, '.entry-route').textContent, /QQ legacy-id/);
  assert.equal(row(3, '.entry-route b'), null);
  const info = row(1, '.entry-info');
  assert.equal(info.querySelector('strong').textContent, rule.name);
  assert.equal(info.querySelector('test'), null);
  for (const id of ['2 / 3', '监听账号', '715', '发送账号', ...rule.targets.map((item) => item.target_id)]) {
    assert.ok(info.textContent.includes(id), id);
  }
});

test('search covers hidden destinations; Studio return restores focus, disclosure and filters', async () => {
  search('DISABLED-FIRST');
  assert.equal(q('#rule-search-count').textContent, '显示 2 / 3 条规则');
  q('[data-rule-filter="disabled"]').click();
  assert.ok(!q('#rule-search-empty').hidden && q('.rule-columns').hidden);
  q('[data-rule-filter="enabled"]').click();
  search('发送账号');
  assert.equal(q('#rule-search-count').textContent, '显示 1 / 3 条规则');
  row(1, 'summary').click();
  row(1, '.entry-main').click();
  assert.equal(q('#rule-form').dataset.editId, '1');
  back();
  await idle();
  assert.equal(q('#rule-search').value, '发送账号');
  assert.ok(q('[data-rule-filter="enabled"][aria-pressed="true"]'));
  assert.ok(row(1, 'details').open);
  assert.equal(document.activeElement, row(1, '.entry-main'));
  search('');
  q('[data-rule-filter="all"]').click();
  q('#rules-view [data-route="studio"]').click();
  back();
  await idle();
  assert.equal(document.activeElement, q('#rules-view [data-route="studio"]'));
  assert.deepEqual(writes, []);
});

test('duplicate is disabled, toggle and confirmed delete keep their original API contracts', async () => {
  row(1, '[data-action="duplicate"]').click();
  assert.ok(row(1, '[data-action="toggle"]').disabled);
  await idle();
  assert.match(row(4, '.rule-status').textContent, /停用/);
  row(4, 'summary').click();
  row(4, '[data-action="toggle"]').click();
  await idle();
  assert.ok(row(4, 'details').open);
  assert.match(row(4, '.rule-status').textContent, /启用/);
  row(4, '[data-action="delete"]').click();
  confirm(false);
  await idle();
  assert.ok(row(4));
  row(4, '[data-action="delete"]').click();
  confirm(true);
  await idle();
  assert.equal(row(4), null);
  assert.deepEqual(writes, [
    ['POST', '/api/rules/1/duplicate', { enabled: false }],
    ['PATCH', '/api/rules/4/enabled', { enabled: true }],
    ['DELETE', '/api/rules/4', undefined],
  ]);
});
