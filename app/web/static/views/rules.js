import { api } from '../api.js?v=20261203-miniapp';
import { emptyState, pageHeader, platformLabel, ruleCard, ruleTargetsOf, updateNotice } from '../components.js?v=20261203-miniapp';
import { applyRuleChange, navigate, refreshRules, setState, state } from '../state.js?v=20261203-miniapp';

const operations = new Map();
const notices = new Map();

export function renderRules() {
  return `
    <div id="rules-view">
      ${pageHeader('', '规则库', '', '<button type="button" class="primary" data-route="studio">新建规则</button>')}
      <section class="panel filter-panel">
        <label class="rule-search-label">搜索规则
          <input id="rule-search" type="search" placeholder="规则名、关键词、来源或目标 ID" autocomplete="off" />
        </label>
        <p id="rule-search-count" class="filter-note" role="status"></p>
        <p id="rules-notice" class="action-notice" role="status"></p>
        <p id="rules-error" class="action-notice" role="status"></p>
      </section>
      <section class="rule-grid" id="rule-grid" aria-label="转发规则"></section>
      <div id="rule-search-empty" hidden>${emptyState('没有匹配的规则', '试试其他名称、关键词或 ID。')}</div>
      <div id="rule-list-empty" hidden>${emptyState('还没有规则', '创建一条规则，配置消息来源与投递目标。')}</div>
    </div>
  `;
}

function searchText(rule) {
  return [
    rule.name, rule.id, `#${rule.id}`, `P${rule.priority}`, rule.enabled ? '启用' : '禁用',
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
  const matched = new Set(current.rules.filter((rule) => searchText(rule).includes(query)).map((rule) => String(rule.id)));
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
    grid.innerHTML = current.rules.map(ruleCard).join('');
    grid.querySelectorAll('[data-rule-id]').forEach(paintRule);
    filterRules(view, current);
    if (hadFocus) {
      const card = ruleNode(view, active.dataset.id);
      const replacement = card?.querySelector(`[data-action="${CSS.escape(active.dataset.action || '')}"]`);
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
  view.querySelector('#rule-search').addEventListener('input', () => filterRules(view, state));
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
      nextFocus.focus({ preventScroll: true });
    }
  }
}
