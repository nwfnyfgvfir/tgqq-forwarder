// Optional regression check with Node 24 and jsdom 26.1. All endpoints are mocked.
// dir=$(mktemp -d); npm install --prefix "$dir" --ignore-scripts jsdom@26.1.0
// NODE_PATH="$dir/node_modules" node --test tests/mini_app_subscriptions.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { readFile } from 'node:fs/promises';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
const source = await readFile(new URL('../app/web/static/views/subscriptions.js',import.meta.url),'utf8');
const cacheKey = source.match(/\.\.\/state\.js([^'"]*)/)[1];


const { window } = new JSDOM('<div id="root"></div>', {url:'https://fixture.invalid/'});
const { document, Event } = window;
const root = document.querySelector('#root');
const q = selector => root.querySelector(selector);
const qa = selector => Array.from(root.querySelectorAll(selector));
const idle = () => new Promise(resolve => setImmediate(resolve));
async function click(name,prefix='') {
  const selector = name.startsWith('#') || name.startsWith('.') || name.startsWith('[') ? name : `${prefix} [data-rss-action="${name}"]`;
  const node = q(selector);
  assert.ok(node,selector);
  assert.ok(!node.disabled,selector);
  node.click();
  await idle();
}
function fill(selector,value) {
  const node = q(selector);
  node.value = value;
  node.dispatchEvent(new Event('input',{bubbles:true}));
}
window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
window.HTMLDialogElement.prototype.close = function () { this.open = false; };
window.HTMLElement.prototype.scrollIntoView = () => {};
window.HTMLElement.prototype.getClientRects = () => [{}];
window.scrollTo = (_,y) => { window.scrollY = y; };
const sub = {
  id:17,name:'RSS <b>news</b>',tg_chat_id:'-1001020202020',feed_url:'https://example.org/rss',
  enabled:true,initialized:true,interval_seconds:600,failed_count:2,sent_count:33,
  include_keywords:['新闻'],exclude_keywords:['广告'],message_template:'{title}\n{link}',
};
const list = [
  {...sub,id:42,name:'另一订阅源',tg_chat_id:'@other_name',failed_count:0},
  {...sub,id:10,name:'停用源',enabled:false,failed_count:0},
  sub,
];
const rule = {
  id:9,name:'新闻规则',enabled:false,source_platform:'telegram',source_chat_type:'channel',
  source_account_id:'acct-2',source_chat_id:sub.tg_chat_id,source_sender_is_bot:true,
  match_mode:'keywords',keywords:['筛选'],targets:[{platform:'qq',target_type:'group',target_id:'same'}],
};
const rules = [
  rule,{...rule,id:10,source_platform:'qq'}, {...rule,id:11,source_chat_type:'group'},
  {...rule,id:12,source_chat_id:null}, {...rule,id:13,targets:[{platform:'weixin'}]},
  {...rule,id:14,source_chat_id:'-1001000000111'},
];
const routes = {
  '/api/rss/status':{enabled:true,worker_running:true,publisher_configured:true,telegram_ready:true},
  '/api/rss/subscriptions':list, '/api/rss/subscriptions/17':sub, '/api/rss/subscriptions/42':list[0],
  '/api/rss/subscriptions/17/entries':[{id:514,title:'<img src="x">',link:'javascript:alert(1)',status:'failed',last_error:'timeout'}],
  '/api/rss/subscriptions/42/entries':[], '/api/rules':rules, '/api/rules/9':rule,
  '/api/rss/preview':{feed_title:'Preview',entries:[{title:'<b>Preview</b>',rendered_text:'Demo'}]},
  '/api/dialogs':[{type:'group',id:'-2'},{type:'channel',id:'-1004888855555',account_id:'acct-1',name:'频道 A'}],
  '/api/rss/subscriptions/17/check':{scheduled:true},
  '/api/rss/subscriptions/17/test-send':{sent:false,error:'synthetic test failure'},
};
const calls = [];
Object.assign(globalThis,{window,document,Event,FormData:window.FormData,
  fetch:async(path,options={})=>{
    const {pathname,searchParams} = new URL(path,window.location.href);
    const body = options.body && JSON.parse(options.body);
    calls.push({pathname,method:options.method,body,searchParams});
    if (pathname === '/api/rss/subscriptions/17/retry') {
      sub.failed_count = 0;
      sub.pending_count = 2;
      return Response.json({retried_count:2});
    }
    if (pathname === '/api/rss/subscriptions/42' && options.method==='PATCH') Object.assign(list[0],body);
    assert.ok(Object.hasOwn(routes,pathname),pathname);
    return Response.json(routes[pathname]);
  },
});
const {state,subscribe,refreshSubscriptions} = await import(`../app/web/static/state.js${cacheKey}`);
const rss = await import('../app/web/static/views/subscriptions.js');
state.options = {telegram_account_ids:['acct-1','acct-2']};
const visits = [];
subscribe((current,patch)=>{
  if(Object.keys(patch).some(k=>k.startsWith('rss'))) rss.updateSubscriptions(root,current,patch);
});
await refreshSubscriptions();
root.innerHTML = rss.renderSubscriptions(state);
rss.bindSubscriptions(root,(route,params)=>visits.push({route,rule:params.rule}));
await idle();
after(()=>window.close());

test('worklist, confirmation and rule candidates use actual API contracts',async()=>{
  assert.equal(q('.sub-row').dataset.rssId,'17');
  assert.equal(q('.sub-label b'),null);
  assert.equal(q('[data-rss-id="10"] [data-rss-action="check"]'),null);
  await click('[data-filter="failed"]');
  window.scrollY = 38;
  await click('.sub-main');
  assert.equal(q('#rss-history-slot img'),null);
  assert.equal(q('#rss-history-slot a'),null);
  assert.equal(calls.find(c=>c.pathname.endsWith('/entries')).searchParams.get('limit'),'50');
  await click('rule');
  assert.equal(qa('.rss-candidate').length,1);
  await click('edit-rule');
  assert.deepEqual(visits[0],{route:'studio',rule});
  assert.equal(calls.filter(c=>c.method).length,0);
  rss.reportSubscriptionRuleResult(rule,{text:'已合并到规则 B'});
  rss.updateSubscriptions(root,state);
  assert.match(q('[data-rss-notice]').textContent,/已合并/);
  assert.equal(rss.handleSubscriptionBack(root),true);
  assert.equal(window.scrollY,38);
  assert.equal(q('.sub-filters [aria-pressed="true"]').dataset.filter,'failed');
  assert.equal(rss.handleSubscriptionBack(root),false);
  await click('.sub-main');
  await click('more','.sub-nav');
  await click('test');
  assert.equal(calls.filter(c=>c.pathname.endsWith('/test-send')).length,0);
  assert.equal(rss.handleSubscriptionBack(root),true);
  await click('more','.sub-nav');
  await click('test');
  await click('confirm');
  assert.match(q('[data-rss-notice]').textContent,/synthetic test failure/);
  await click('check','.sub-expanded');
  assert.match(q('[data-rss-notice]').textContent,/检查已排队/);
  await click('retry','.sub-expanded');
  await click('confirm');
  assert.equal(qa('.sub-row').length,0);
  assert.match(q('#rss-page-notice').textContent,/重试已排队.+不代表/);
  assert.equal(document.activeElement.id,'rss-page-notice');
  assert.deepEqual(calls.filter(c=>c.method).map(c=>c.pathname.split('/').at(-1)),['test-send','check','retry']);
  await click('[data-filter="all"]');
});

test('one channel field, stale preview, draft protection and scoped rule prefill',async()=>{
  await click('[data-rss-id="42"] .sub-main');
  await click('rule');
  assert.equal(document.activeElement.id,'rss-chat-id');
  assert.match(q('#rss-target-help').textContent,/数字 ID/);
  fill('#rss-listener-account','acct-1');
  fill('#rss-chat-id','频道');
  await click('search');
  assert.equal(qa('[data-rss-action="choose-dialog"]').length,1);
  const query = calls.find(c=>c.pathname==='/api/dialogs').searchParams;
  assert.equal(query.get('account'),'acct-1');
  assert.equal(query.get('query'),'频道');
  await click('choose-dialog');
  assert.equal(q('#rss-chat-id').value,'-1004888855555');
  await click('preview');
  assert.equal(q('#rss-preview-result b'),null);
  assert.match(q('#rss-preview-result').textContent,/Preview/);
  fill('#rss-name','新名称');
  assert.match(q('#rss-preview-result').textContent,/重新预览/);
  assert.equal(rss.handleSubscriptionBack(root),true);
  assert.ok(q('#rss-command-slot').open);
  await click('dismiss');
  assert.equal(q('#rss-name').value,'新名称');
  await click('#rss-form [type=submit]');
  assert.equal(q('#rss-editor-slot').open,false);
  const saved = calls.find(c=>c.method==='PATCH').body;
  assert.equal(saved.tg_chat_id,'-1004888855555');
  assert.ok(!Object.hasOwn(saved,'listener_account'));
  assert.equal(saved.message_template,sub.message_template);
  await click('rule');
  await click('new-rule');
  const current = visits.at(-1).rule;
  assert.equal(current.source_account_id,'acct-1');
  assert.equal(current.source_chat_id,saved.tg_chat_id);
  assert.equal(current.source_sender_is_bot,null);
  assert.equal(current.message_template,'{text}');
  assert.equal(calls.filter(c=>c.pathname.startsWith('/api/rules')&&c.method).length,0);
});
