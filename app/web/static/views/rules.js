import { actionIcon, iconButton } from '../components.js?v=20261214-tide';
import { api } from '../api.js?v=20261214-tide';
import { emptyState, pageHeader, platformLabel, ruleCard, ruleTargetsOf, updateNotice } from '../components.js?v=20261214-tide';
import { applyRuleChange, navigate, refreshRules, setState, state } from '../state.js?v=20261214-tide';

const operations = new Map();
const notices = new Map();
// Keep list context when returning from the editor; no account data is persisted.
const filters = { query: '', status: 'all' };

export function renderRules() {
  return `
    <div id="rules-view">
      ${pageHeader('', '规则库', '', iconButton('add', '新建规则', 'data-route="studio"'))}
      <section class="panel list-panel" aria-label="转发规则">
        <div class="list-toolbar rule-filter">
          <div class="rule-segments" role="group" aria-label="规则状态">
            <button type="button" data-rule-filter="all">全部</button>
            <button type="button" data-rule-filter="enabled">启用</button>
            <button type="button" data-rule-filter="disabled">停用</button>
          </div>
          <label class="rule-search-label">
            ${actionIcon('search')}
            <input id="rule-search" type="search" aria-label="搜索规则" placeholder="规则名、关键词、来源或目标 ID" autocomplete="off" />
          </label>
        </div>
        <p id="rules-notice" class="action-notice" role="status"></p>
        <p id="rules-error" class="action-notice" role="status"></p>
        <div class="rule-grid" id="rule-grid"></div>
        <div id="rule-search-empty" hidden>${emptyState('没有匹配的规则', '试试其他名称、关键词或 ID。')}</div>
        <div id="rule-list-empty" hidden>${emptyState('还没有规则', '创建一条规则，配置消息来源与投递目标。')}</div>
        <p id="rule-search-count" class="list-count" role="status"></p>
      </section>
    </div>
  `;
}

function searchText(rule) {
  return [
    rule.name, rule.id, `#${rule.id}`, `P${rule.priority}`, rule.enabled ? '启用' : '禁用 停用',
    rule.source_platform, platformLabel(rule.source_platform), rule.source_account_id,
    rule.source_chat_id, rule.source_sender_id, ...(rule.keywords || []),
    ...(rule.qq_skip_keywords || []),
    ...ruleTargetsOf(rule).flatMap((target) => [
      target.platform, platformLabel(target.platform), target.target_type, target.target_id,
      target.account_id, target.guild_id, target.channel_id,
    ]),
  ].join('\n').toLowerCase();
}

function filterRules(view, current) {
  const query = view.querySelector('#rule-search').value.trim().toLowerCase();
  const matched = new Set(current.rules.filter((rule) => {
    if (filters.status !== 'all' && Boolean(rule.enabled) !== (filters.status === 'enabled')) return false;
    return !query || searchText(rule).includes(query);
  }).map((rule) => String(rule.id)));
  for (const button of view.querySelectorAll('[data-rule-filter]')) {
    button.setAttribute('aria-pressed', String(button.dataset.ruleFilter === filters.status));
  }
  for (const card of view.querySelectorAll('[data-rule-id]')) {
    card.hidden = !matched.has(card.dataset.ruleId);
  }
  view.querySelector('#rule-search-count').textContent = `显示 ${matched.size} / ${current.rules.length} 条规则`;
  view.querySelector('#rule-search-empty').hidden = matched.size > 0 || current.rules.length === 0;
  view.querySelector('#rule-list-empty').hidden = current.rules.length > 0 || Boolean(current.rulesError);
}

function ruleNode(root, id) {
  return root.querySelector(`#rule-grid [data-rule-id="${CSS.escape(String(id))}"]`);
}

function paintRule(card) {
  const id = card.dataset.ruleId;
  const busy = operations.get(id);
  card.setAttribute('aria-busy', String(Boolean(busy)));
  card.querySelectorAll('button').forEach((item) => { item.disabled = Boolean(busy); });
  updateNotice(card.querySelector('[data-rule-notice]'), busy ? { text: busy } : notices.get(id));
}

export function updateRules(root, current, patch) {
  const view = root.querySelector('#rules-view');
  if (!patch || 'rules' in patch) {
    const grid = view.querySelector('#rule-grid');
    const active = document.activeElement;
    const hadFocus = grid.contains(active);
    const expanded = new Set(Array.from(grid.querySelectorAll('.entry-more[open]'), (node) => node.closest('[data-rule-id]').dataset.ruleId));
    grid.innerHTML = current.rules.map(ruleCard).join('');
    for (const card of grid.querySelectorAll('[data-rule-id]')) {
      if (expanded.has(card.dataset.ruleId)) card.querySelector('.entry-more').open = true;
    }
    grid.querySelectorAll('[data-rule-id]').forEach(paintRule);
    filterRules(view, current);
    if (hadFocus) {
      const card = ruleNode(view, active.dataset.id);
      const replacement = active.matches('summary') ? card?.querySelector('summary') : card?.querySelector(`[data-action="${CSS.escape(active.dataset.action || '')}"]`);
      const nextFocus = replacement && !replacement.disabled && !card.hidden ? replacement : view.querySelector('#rule-search');
      nextFocus.focus({ preventScroll: true });
    }
  }
  if (!patch || 'rulesNotice' in patch) updateNotice(view.querySelector('#rules-notice'), current.rulesNotice);
  if (!patch || 'rulesError' in patch) {
    const error = current.rulesError;
    updateNotice(view.querySelector('#rules-error'), error && { text: `规则列表读取失败：${error.message}`, error: true });
    view.querySelector('#rule-list-empty').hidden = current.rules.length > 0 || Boolean(error);
  }
}

export function bindRules(root) {
  const view = root.querySelector('#rules-view');
  const search = view.querySelector('#rule-search');
  search.value = filters.query;
  search.addEventListener('input', () => {
    filters.query = search.value;
    filterRules(view, state);
  });
  view.querySelector('.rule-segments').addEventListener('click', (event) => {
    const button = event.target.closest('[data-rule-filter]');
    if (!button) return;
    filters.status = button.dataset.ruleFilter;
    filterRules(view, state);
  });
  view.querySelector('#rule-grid').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (button && !button.disabled) performRuleAction(root, view, button);
  });
}

const pendingMessages = {
  duplicate: '正在复制…',
  toggle: '正在更新状态…',
  delete: '正在处理删除请求…',
};

async function performRuleAction(root, view, button) {
  const { action, id } = button.dataset;
  const rule = state.rules.find((item) => String(item.id) === id);
  if (!rule || operations.has(id)) return;
  if (action === 'edit') {
    navigate('studio', { rule });
    return;
  }
  if (!(action in pendingMessages)) return;

  const tg = window.Telegram?.WebApp;
  const restoreFocus = document.activeElement === button;
  operations.set(id, pendingMessages[action]);
  notices.delete(id);
  setState({ rulesNotice: null });
  paintRule(ruleNode(view, id));
  try {
    if (action === 'delete') {
      const prompt = `确认删除规则 #${id}？`;
      const confirmed = tg?.showConfirm
        ? await new Promise((resolve) => tg.showConfirm(prompt, resolve))
        : window.confirm(prompt);
      if (!confirmed) return;
      await api.deleteRule(id);
      setState({ rulesNotice: { text: `已删除规则「${rule.name}」。` } });
      applyRuleChange(rule.id);
    } else if (action === 'duplicate') {
      const duplicate = await api.duplicateRule(id, { enabled: false });
      notices.set(id, { text: `已创建停用的副本 #${duplicate.id}。` });
      applyRuleChange(duplicate.id, duplicate);
    } else {
      const updated = await api.setRuleEnabled(id, !rule.enabled);
      notices.set(id, { text: updated.enabled ? '规则已启用。' : '规则已停用。' });
      applyRuleChange(updated.id, updated);
    }
    tg?.HapticFeedback?.notificationOccurred?.('success');
    refreshRules();
  } catch (error) {
    notices.set(id, { text: `操作失败：${error.message}`, error: true });
    tg?.HapticFeedback?.notificationOccurred?.('error');
  } finally {
    operations.delete(id);
    const card = ruleNode(root, id);
    if (card) paintRule(card);
    if (restoreFocus && view.isConnected && document.activeElement === document.body) {
      const nextFocus = card && !card.hidden ? card.querySelector(`[data-action="${action}"]`) : view.querySelector('#rule-search');
      const closedMenu = nextFocus.closest('details:not([open])');
      (closedMenu?.querySelector('summary') || nextFocus).focus({ preventScroll: true });
    }
  }
}
