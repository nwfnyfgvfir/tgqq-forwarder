// Optional jsdom 26 regression checks. Use the same NODE_PATH as mini_app_shell.test.mjs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const { window } = new JSDOM('<main></main>', { url: 'https://fixture.invalid/' });
const { document, Element, HTMLButtonElement } = window;
Object.assign(globalThis, { window, document, Element, HTMLButtonElement });
const root = document.querySelector('main');
const q = selector => root.querySelector(selector);
const click = selector => {
  const item = q(selector);
  assert.ok(item, selector);
  item.click();
};
const input = (selector, value) => {
  const node = q(selector);
  node.value = value;
  node.dispatchEvent(new window.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const idle = () => new Promise(resolve => setImmediate(resolve));
const { bindRuleStudio, handleStudioBack, renderRuleStudio } = await import('../app/web/static/views/rule-studio.js');
const id = '00100000000000000000001';
const tg = { platform: 'telegram', target_type: 'chat', target_id: id, account_id: 'work', enabled: false };
const rule = {
  id: 12, name: '新闻', enabled: false, source_account_id: 'retired', source_platform: 'telegram',
  source_chat_id: '-1001234567890', source_sender_is_bot: false, source_sender_id: id,
  match_mode: 'all', message_template: '{text}', priority: 2, targets: [tg],
};
const requests = [];
function mount(draft = rule, mobile = false) {
  requests.length = 0;
  window.matchMedia = () => ({ matches: mobile });
  const current = {
    routeParams: { rule: draft },
    options: {
      telegram_account_ids: ['work', 'news'], template_variables: ['sender_name'],
      weixin_contacts: Array.from({ length: 25 }, (_, i) => ({ user_id: 'wx-' + i, name: '同事' + i })),
    },
    qqTargets: [
      { target_id: id, target_type: 'group', display_name: '<test>' },
      { target_id: id, target_type: 'c2c' },
      ...Array.from({ length: 23 }, (_, i) => ({ target_id: 'qq-' + i, target_type: 'group' })),
    ],
  };
  root.innerHTML = renderRuleStudio(current);
  bindRuleStudio(root, null, () => {}, current);
}
globalThis.fetch = async (path, options) => {
  const url = new URL(path, window.location.href);
  const body = options.body && JSON.parse(options.body);
  requests.push({ path: url.pathname, method: options.method, body });
  if (url.pathname === '/api/dialogs') {
    return Response.json([{ id, account_id: url.searchParams.get('account'), name: '频道', type: 'channel' }]);
  }
  if (url.pathname === '/api/rules/preview') {
    return Response.json({ matches: true, detected_keywords: [], warnings: [], rendered_text: body.message.text });
  }
  if (url.pathname === '/api/rules/12' && options.method === 'PATCH') return Response.json(rule);
  throw new Error('Unexpected request: ' + path);
};
after(() => window.close());

test('edit keeps disabled routes and account IDs even when every destination is off', async () => {
  mount({ ...rule, targets: [tg, { ...tg, account_id: 'removed' }] });
  assert.equal(q('.editor-step[open]'), null);
  assert.match(q('[data-step="targets"] summary').textContent, /全部停用/);
  click('.save-button');
  await idle();
  const { body } = requests[0];
  assert.equal(body.enabled, false);
  assert.equal(body.source_account_id, 'retired');
  assert.equal(body.source_sender_id, id);
  assert.equal(body.source_sender_is_bot, false);
  assert.deepEqual(body.targets.map(t => [t.target_id, t.account_id, t.enabled]), [[id, 'work', false], [id, 'removed', false]]);
  assert.equal(body.qq_target_id, id);
});

test('picker searches past 24, separates platform/type/account, and recomputes selected after removal', async () => {
  mount();
  click('[data-action="pick-target"]');
  assert.equal(q('.picker-results test'), null);
  assert.match(q('[data-candidate="0"]').textContent, /<test>/);
  for (const index of [0, 1]) {
    const selector = `[data-candidate="${index}"]`;
    assert.equal(q(selector).getAttribute('aria-disabled'), 'false');
    click(selector);
    click(selector);
    assert.equal(q(selector).getAttribute('aria-disabled'), 'true');
  }
  click('[data-action="more-targets"]');
  click('[data-action="more-targets"]');
  click('[data-target-id="qq-22"]');
  click('[data-pick="weixin"]');
  input('#target-query', '同事24');
  click('[data-target-id="wx-24"]');
  click('[data-pick="telegram"]');
  for (const account of ['work', 'news']) {
    input('#picker-account', account);
    click('[data-action="search-tg-targets"]');
    await idle();
    assert.equal(q('[data-candidate="0"]').getAttribute('aria-disabled'), String(account === 'work'));
    click('[data-candidate="0"]');
  }
  assert.equal(handleStudioBack(root), true);
  assert.equal(handleStudioBack(root), false);
  assert.equal(root.querySelectorAll('[data-target-row]').length, 6);
  click('#target-list > :nth-child(2) [data-action="remove-target"]');
  click('[data-action="pick-target"]');
  click('[data-pick="qq"]');
  assert.equal(q('[data-candidate="0"]').getAttribute('aria-disabled'), 'false');
  assert.equal(q('[data-candidate="1"]').getAttribute('aria-disabled'), 'true');
  click('#target-picker [data-action="close-sheet"]');
  click('.save-button');
  await idle();
  const { body } = requests.at(-1);
  assert.deepEqual(body.targets.map(t => [t.target_type, t.target_id, t.account_id]), [
    ['chat', id, 'work'], ['c2c', id, null], ['group', 'qq-22', null],
    ['friend', 'wx-24', null], ['chat', id, 'news'],
  ]);
});

test('preview sheet has no send side effects; Back retains text and editing invalidates the result', async () => {
  mount(null, true);
  input('[name="name"]', '新建');
  input('[name="keywords"]', '新闻');
  click('[data-action="preview-rule"]');
  await idle();
  assert.match(q('#preview-sheet[open]').textContent, /模拟匹配，不会发送/);
  assert.match(q('[data-preview-context]').textContent, /模拟 QQ 群/);
  input('[name="preview_text"]', '新闻示例');
  click('[data-action="refresh-preview"]');
  await idle();
  assert.match(q('#preview-output').textContent, /新闻示例/);
  assert.equal(handleStudioBack(root), true);
  assert.equal(q('[name="preview_text"]').value, '新闻示例');
  click('[data-action="insert-var"]');
  assert.match(q('#preview-output').textContent, /内容已改/);
  click('.save-button');
  assert.equal(document.activeElement.dataset.action, 'pick-target');
  assert.deepEqual(requests.map(r => r.path), ['/api/rules/preview', '/api/rules/preview']);
});

test('empty IDs cannot silently drop an existing route; validation opens the exact row', () => {
  mount();
  input('[data-field="target_id"]', '   ');
  click('.save-button');
  assert.equal(document.activeElement.dataset.field, 'target_id');
  assert.ok(q('[data-step="targets"][open] [data-target-row][open]'));
  assert.deepEqual(requests, []);
});
