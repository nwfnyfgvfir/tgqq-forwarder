import { api } from '../api.js?v=20261214-routes';
import { escapeHtml, pageHeader, platformLabel, ruleTargetsOf, short, updateNotice } from '../components.js?v=20261214-routes';
import { applyRuleChange, refreshRules, setState, state } from '../state.js?v=20261214-routes';

const DEFAULT_TEMPLATE = '# {source_title_md}\n\n**发送者：{sender_name_md}**\n\n{text}\n\n{footer_note}';
const TARGET_TYPES_BY_PLATFORM = {
  qq: ['group', 'c2c', 'channel', 'dms'],
  weixin: ['friend'],
  telegram: ['chat', 'bot'],
};
const TARGET_TYPE_LABELS = {
  group: '群',
  c2c: '私聊',
  channel: '频道',
  dms: '频道私信',
  friend: '好友',
  chat: '用户账号发送',
  bot: 'Bot 发送',
};
const PICKER_PAGE = 12;

export function renderRuleStudio(state) {
  const editRule = state.routeParams?.rule || null;
  const sourcePlatform = editRule?.source_platform || '';
  const weixinAccountId = state.options?.weixin_account_id;
  const accounts = state.options?.telegram_account_ids || [];
  const sourceAccounts = [...accounts, weixinAccountId].filter(Boolean);
  const initialTargets = ruleTargetsOf(editRule).filter((item) => item.target_id);
  const needsMatch = !editRule?.match_mode || (editRule.match_mode === 'keywords' && !editRule.keywords?.length);
  return `
    ${pageHeader('', editRule?.id ? `编辑规则 #${editRule.id}` : '新建规则', '', '<button type="button" data-action="studio-back">返回</button>')}
    <form id="rule-form" class="studio-layout" data-edit-id="${escapeHtml(editRule?.id || '')}" novalidate>
      <fieldset class="studio-main">
        <div class="panel route-sheet">
          <div class="rule-identity">
            <label>规则名称<input name="name" required maxlength="120" value="${escapeHtml(editRule?.name || '')}" placeholder="例如：AI 资讯转发" /></label>
            <label class="switch-line rule-switch"><input name="enabled" type="checkbox" role="switch" ${editRule?.enabled === false ? '' : 'checked'} /> 启用</label>
          </div>
          <details class="editor-step" data-step="source">
            <summary><b>01</b> 消息来源<span data-step-summary></span></summary>
            <div class="step-block">
              <p>平台、账号或会话留空时匹配任意来源。</p>
              <div class="grid-2">
                <label>来源平台<select name="source_platform">
                  ${option('', '任意平台', sourcePlatform)}
                  ${option('telegram', 'Telegram', sourcePlatform)}
                  ${option('weixin', '个人微信', sourcePlatform)}
                  ${option('qq', 'QQ 机器人', sourcePlatform)}
                </select></label>
                <label>监听账号<select name="source_account_id">
                  ${option('', '任意账号', editRule?.source_account_id || '')}
                  ${accounts.map((item) => option(item, `TG · ${item}`, editRule?.source_account_id || '')).join('')}
                  ${weixinAccountId ? option(weixinAccountId, `微信 · ${weixinAccountId}`, editRule?.source_account_id || '') : ''}
                  ${missingAccountOption(sourceAccounts, editRule?.source_account_id)}
                </select></label>
              </div>
              <p class="muted" data-qq-account-hint hidden>QQ 消息由当前配置的机器人接收。</p>
              <div class="grid-2">
                <label>来源会话 ID<input name="source_chat_id" value="${escapeHtml(editRule?.source_chat_id ?? '')}" placeholder="留空匹配任意会话" /></label>
                <label>会话类型<select name="source_chat_type">
                  ${option('', '任意', editRule?.source_chat_type)}
                  ${option('channel', '频道', editRule?.source_chat_type)}
                  ${option('group', '群组', editRule?.source_chat_type)}
                  ${option('private', '私聊', editRule?.source_chat_type)}
                  ${option('unknown', '未知', editRule?.source_chat_type)}
                </select></label>
              </div>
              <div class="picker-row" data-source-panel="telegram">
                <label>Telegram 会话<input id="dialog-query" type="search" enterkeyhint="search" placeholder="输入会话名或 ID" /></label>
                <button type="button" data-action="search-dialogs">搜索会话</button>
              </div>
              <div class="choice-list dialog-results" id="dialog-results" data-source-panel="telegram" aria-live="polite" hidden></div>
              <details class="studio-disclosure">
                <summary>发送者筛选<span data-sender-summary></span></summary>
                <div class="grid-2">
                  <label>发送者 ID<input name="source_sender_id" value="${escapeHtml(editRule?.source_sender_id ?? '')}" placeholder="留空匹配任意发送者" /></label>
                  <label>发送者类型<select name="source_sender_is_bot">
                    ${option('', '任意', boolToSelect(editRule?.source_sender_is_bot))}
                    ${option('true', '只匹配 Bot', boolToSelect(editRule?.source_sender_is_bot))}
                    ${option('false', '只匹配真人', boolToSelect(editRule?.source_sender_is_bot))}
                  </select></label>
                </div>
              </details>
            </div>
          </details>
          <details class="editor-step" data-step="match" ${needsMatch ? 'open' : ''}>
            <summary><b>02</b> 匹配条件<span data-step-summary></span></summary>
            <div class="step-block">
              <label>匹配模式<select name="match_mode">
                ${option('keywords', '关键词任意命中', editRule?.match_mode || 'keywords')}
                ${option('regex', '正则表达式', editRule?.match_mode)}
                ${option('all', '全部消息', editRule?.match_mode)}
              </select></label>
              <label data-match-mode="keywords">关键词<textarea name="keywords" rows="2" placeholder="用空格、逗号、分号或换行分隔">${escapeHtml((editRule?.keywords || []).join(', '))}</textarea></label>
              <label data-match-mode="regex">包含正则<textarea name="text_include_regex" rows="2">${escapeHtml(editRule?.match_mode === 'regex' ? editRule.text_include_regex || '' : '')}</textarea></label>
              <p class="muted" data-match-mode="all">匹配指定来源的全部消息，排除条件仍然生效。</p>
              <details class="studio-disclosure">
                <summary>排除、媒体与优先级<span data-advanced-summary></span></summary>
                <div class="grid-2">
                  <label>排除正则<textarea name="text_exclude_regex" rows="2" placeholder="命中后跳过">${escapeHtml(editRule?.text_exclude_regex || '')}</textarea></label>
                  <label>媒体类型<input name="media_types" value="${escapeHtml((editRule?.media_types || []).join(', '))}" placeholder="例如 photo, video" /></label>
                  <label>QQ 屏蔽词<input name="qq_skip_keywords" value="${escapeHtml((editRule?.qq_skip_keywords || []).join(', '))}" placeholder="命中后 QQ 仅发送提醒" /></label>
                  <label>优先级<input name="priority" type="number" value="${escapeHtml(editRule?.priority ?? 0)}" /></label>
                </div>
              </details>
            </div>
          </details>
          <details class="editor-step" data-step="targets" ${!initialTargets.length ? 'open' : ''}>
            <summary><b>03</b> 投递目标<span data-step-summary></span></summary>
            <div class="step-block">
              <div id="target-list" class="target-list">${initialTargets.map(target => targetRowHtml(target, accounts)).join('')}</div>
              <div class="target-toolbar">
                <button type="button" data-action="pick-target" aria-haspopup="dialog">从列表选取</button>
                <button type="button" data-action="add-target">手动填写</button>
              </div>
            </div>
          </details>
          <details class="editor-step" data-step="template">
            <summary><b>04</b> 消息模板<span data-step-summary></span></summary>
            <div class="step-block">
              <label>转发内容<textarea name="message_template" rows="6" required>${escapeHtml(editRule?.message_template || DEFAULT_TEMPLATE)}</textarea></label>
              <div class="variable-cloud" aria-label="插入模板变量">
                ${(state.options?.template_variables || []).map((item) => `<button type="button" data-action="insert-var" data-var="${escapeHtml(item)}">{${escapeHtml(item)}}</button>`).join('')}
              </div>
            </div>
          </details>
        </div>
      </fieldset>
      <aside class="studio-aside" aria-labelledby="preview-title">
        <section class="panel studio-preview">
          <div class="panel-head">
            <h2 id="preview-title" tabindex="-1">规则预览</h2>
            <button type="button" data-action="close-sheet">关闭</button>
          </div>
          <p class="simulation-note">模拟匹配，不会发送</p>
          <p class="simulation-context" data-preview-context></p>
          <label>测试文本<textarea name="preview_text" rows="3">AI news from Telegram\nhttps://example.com</textarea></label>
          <button type="button" data-action="refresh-preview">重新预览</button>
          <pre id="preview-output" class="preview-output" aria-live="polite">输入测试文本后可查看匹配结果。</pre>
        </section>
        <div class="studio-actions">
          <p id="rule-form-notice" class="action-notice" role="status"></p>
          <button type="button" data-action="preview-rule">预览</button>
          <button type="submit" class="primary save-button">${editRule?.id ? '保存编辑' : '创建规则'}</button>
        </div>
      </aside>
      <dialog class="studio-sheet" id="preview-sheet" aria-labelledby="preview-title"></dialog>
      <dialog class="studio-sheet" id="target-picker" aria-labelledby="picker-title">
        <div class="panel-head">
          <h2 id="picker-title" tabindex="-1" autofocus>选取目标</h2>
          <button type="button" data-action="close-sheet">完成</button>
        </div>
        <div class="picker-tabs" role="group" aria-label="目标平台">
          <button type="button" data-pick="qq" aria-pressed="true">QQ</button>
          <button type="button" data-pick="weixin" aria-pressed="false">微信</button>
          <button type="button" data-pick="telegram" aria-pressed="false">Telegram</button>
        </div>
        <label hidden>发送账号<select id="picker-account">
          ${option('', '默认账号', '')}
          ${accounts.map((item) => option(item, `TG · ${item}`, '')).join('')}
        </select></label>
        <div class="picker-row">
          <input type="search" id="target-query" aria-label="搜索目标" placeholder="搜索名称或 ID" enterkeyhint="search" />
          <button type="button" data-action="search-tg-targets" hidden>搜索</button>
        </div>
        <p class="picker-hint"></p>
        <div class="picker-results" aria-live="polite"></div>
        <p class="picker-count" role="status"></p>
      </dialog>
    </form>
  `;
}

function updateStepSummaries(form) {
  const fields = form.elements;
  const value = name => fields[name].value.trim();
  const chat = value('source_chat_id');
  const sender = value('source_sender_id');
  const senderFilter = [
    sender !== '*' && sender,
    value('source_sender_is_bot') && fields.source_sender_is_bot.selectedOptions[0].textContent,
  ].filter(Boolean).join(' · ');
  const source = [
    value('source_platform') ? platformLabel(value('source_platform')) : '任意平台',
    value('source_account_id'),
    value('source_chat_type') && fields.source_chat_type.selectedOptions[0].textContent,
    chat && chat !== '*' ? short(chat, 24) : '任意会话',
    senderFilter && '已筛选发送者',
  ];
  const advanced = [
    value('text_exclude_regex') && '排除正则', value('media_types') && '媒体',
    value('qq_skip_keywords') && 'QQ 屏蔽词', Number(value('priority')) && `P${value('priority')}`,
  ].filter(Boolean);
  const match = {
    all: '全部消息',
    keywords: value('keywords') ? `关键词 · ${value('keywords')}` : '待填关键词',
    regex: value('text_include_regex') ? `正则 · ${value('text_include_regex')}` : '待填正则',
  }[value('match_mode')];
  const targets = targetsFromForm(form);
  for (const [index, row] of form.querySelectorAll('[data-target-row]').entries()) {
    const target = targets[index];
    const type = TARGET_TYPE_LABELS[target.target_type];
    const label = [platformLabel(target.platform), type, target.account_id, target.target_id || '待填 ID'].filter(Boolean).join(' · ');
    row.querySelector('[data-target-label]').textContent = label;
    row.querySelector('[data-target-status]').textContent = target.enabled ? '启用' : '停用';
  }
  const active = targets.filter(t => t.enabled && t.target_id);
  const disabled = targets.filter(t => !t.enabled).length;
  const incomplete = targets.some(t => !t.target_id);
  const platforms = [...new Set(active.map(t => platformLabel(t.platform)))].join('、');
  const targetSummary = !targets.length ? '未选择' : incomplete ? '待填目标 ID'
    : !active.length ? `全部停用 · ${targets.length} 个`
    : [disabled ? `${active.length} 启用 / ${disabled} 停用` : `${active.length} 个目标`, platforms,
      active.length === 1 && short(active[0].target_id)].filter(Boolean).join(' · ');
  const template = value('message_template');
  const summaries = {
    source: source.filter(Boolean).join(' · '),
    match: [match, ...advanced].join(' · '),
    targets: targetSummary,
    template: !template ? '待填模板' : template === DEFAULT_TEMPLATE ? '默认模板' : template === '{text}' ? '仅原文' : '自定义模板',
  };
  for (const node of form.querySelectorAll('[data-step]')) {
    node.querySelector('[data-step-summary]').textContent = summaries[node.dataset.step];
  }
  form.querySelector('[data-sender-summary]').textContent = senderFilter || '不限';
  form.querySelector('[data-advanced-summary]').textContent = advanced.join(' · ') || '默认';
  const sample = value('source_platform') ? platformLabel(value('source_platform')) : '示例 TG';
  const context = !targets.length ? '未选目标，使用模拟 QQ 群' : targetSummary;
  form.querySelector('[data-preview-context]').textContent = `${sample} 纯文本 → ${context}`;
}

function revealField(field) {
  for (let node = field.closest('details'); node; node = node.parentElement?.closest('details')) node.open = true;
}

function openSheet(dialog) {
  if (dialog.showModal) dialog.showModal();
  else dialog.setAttribute('open', '');
  dialog.querySelector('h2').focus({ preventScroll: true });
}

// Telegram's BackButton doesn't dispatch the native dialog cancel event.
export function handleStudioBack(root) {
  const dialog = root.querySelector('#rule-form .studio-sheet[open]');
  if (!dialog) return false;
  if (dialog.close) dialog.close();
  else dialog.removeAttribute('open');
  const form = dialog.closest('form');
  const preview = dialog.querySelector('.studio-preview');
  if (preview) form.querySelector('.studio-aside').prepend(preview);
  form.querySelector(preview ? '[data-action="preview-rule"]' : '[data-action="pick-target"]').focus({ preventScroll: true });
  return true;
}

export function bindRuleStudio(root, navigate, onSaved, current = state) {
  const form = root.querySelector('#rule-form');
  const save = form.querySelector('.save-button');
  const saveLabel = save.textContent;
  const previewButton = form.querySelector('[data-action="preview-rule"]');
  const previewOutput = form.querySelector('#preview-output');
  const notice = form.querySelector('#rule-form-notice');
  let busy = false;
  const resetSourceSearch = bindDialogSearch(form, {
    input: '#dialog-query', action: 'search-dialogs', results: '#dialog-results',
    limit: 80, getAccount: () => form.elements.source_account_id.value, renderChoice: renderDialogChoice,
  });
  const previewSheet = form.querySelector('#preview-sheet');
  const refreshPreview = form.querySelector('[data-action="refresh-preview"]');
  let previewGenerated = false;
  const markChanged = () => {
    updateStepSummaries(form);
    updateNotice(notice, null);
    if (previewGenerated) {
      previewOutput.textContent = '内容已改，请重新生成预览。';
      previewGenerated = false;
    }
  };
  bindTargetPicker(form, markChanged, current);
  for (const sheet of form.querySelectorAll('.studio-sheet')) {
    sheet.addEventListener('cancel', (event) => {
      event.preventDefault();
      handleStudioBack(root);
    });
  }
  for (const button of form.querySelectorAll('[data-action="close-sheet"]')) {
    button.addEventListener('click', () => handleStudioBack(root));
  }

  const setBusy = (action) => {
    busy = Boolean(action);
    form.setAttribute('aria-busy', String(busy));
    form.querySelector('.studio-main').disabled = busy;
    form.elements.preview_text.disabled = busy;
    save.disabled = busy;
    previewButton.disabled = busy;
    refreshPreview.disabled = busy;
    save.textContent = action === 'save' ? '正在保存…' : saveLabel;
    previewButton.textContent = action === 'preview' ? '正在预览…' : '预览';
  };

  syncPlatformPanels(form);
  syncMatchMode(form);
  form.querySelectorAll('[data-target-row]').forEach(syncTargetRow);
  updateStepSummaries(form);
  form.addEventListener('change', (event) => {
    if (event.target.name === 'source_platform') syncPlatformPanels(form);
    if (event.target.name === 'source_platform' || event.target.name === 'source_account_id') resetSourceSearch();
    if (event.target.name === 'match_mode') syncMatchMode(form);
    if (['platform', 'target_type'].includes(event.target.dataset.field)) {
      syncTargetRow(event.target.closest('[data-target-row]'));
    }
  });
  // Transient queries and the picker's account are not part of the draft.
  for (const name of ['input', 'change']) {
    form.addEventListener(name, (event) => {
      if (event.target.matches('[name], [data-field]')) markChanged();
    });
  }

  form.addEventListener('click', async (event) => {
    const target = buttonFromEvent(event, form);
    if (!target || busy) return;
    if (target.matches('#dialog-results button[data-dialog-id]')) {
      selectDialog(target, form);
      resetSourceSearch();
      form.elements.source_chat_id.focus();
      markChanged();
    } else if (target.dataset.action === 'add-target') {
      addTargetRow(form, {}, current);
      markChanged();
    } else if (target.dataset.action === 'remove-target') {
      target.closest('[data-target-row]').remove();
      form.querySelector('[data-action="add-target"]').focus();
      markChanged();
    } else if (target.dataset.action === 'insert-var') {
      const textarea = form.elements.message_template;
      textarea.setRangeText(`{${target.dataset.var}}`, textarea.selectionStart, textarea.selectionEnd, 'end');
      textarea.focus();
      markChanged();
    } else if (target === previewButton || target === refreshPreview) {
      const payload = validatedPayload(form, notice, false);
      if (!payload) return;
      updateNotice(notice, null);
      if (window.matchMedia?.('(max-width: 900px)').matches && !previewSheet.open) {
        previewSheet.append(form.querySelector('.studio-preview'));
        openSheet(previewSheet);
      }
      setBusy('preview');
      try {
        await preview(form, previewOutput, payload);
        previewGenerated = true;
      } finally {
        setBusy('');
      }
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || form.querySelector('.studio-sheet[open]')) return;
    const payload = validatedPayload(form, notice, true);
    if (!payload) return;
    const editId = form.dataset.editId;
    const tg = window.Telegram?.WebApp;
    setBusy('save');
    updateNotice(notice, { text: '正在提交规则…' });
    try {
      const result = editId ? await api.updateRule(editId, payload) : await api.createRule(payload);
      const saved = editId ? result : result.rule;
      let action = editId ? '已保存规则' : '已创建规则';
      if (!editId && !result.created) action = result.updated ? '配置已合并到规则' : '已存在相同配置的规则';
      applyRuleChange(saved.id, saved);
      const success = { text: `${action}「${saved.name}」。` };
      tg?.HapticFeedback?.notificationOccurred?.('success');
      if (form.isConnected && onSaved) onSaved(saved, success);
      else {
        setState({ rulesNotice: success });
        if (form.isConnected) navigate('rules');
        else if (result.removed_duplicate_count) refreshRules();
      }
    } catch (error) {
      updateNotice(notice, { text: `保存失败：${error.message}`, error: true });
      const loc = Array.isArray(error.detail) && error.detail[0]?.loc;
      if (Array.isArray(loc)) {
        setBusy('');
        const [, name, index, fieldName] = loc;
        const row = name === 'targets' && form.querySelectorAll('[data-target-row]')[index];
        const field = row
          ? Array.from(row.querySelectorAll('[data-field]')).find(node => node.dataset.field === fieldName)
          : form.elements.namedItem(name);
        if (field?.focus) {
          revealField(field);
          field.focus();
        }
      }
      tg?.HapticFeedback?.notificationOccurred?.('error');
    } finally {
      setBusy('');
    }
  });
}

function bindDialogSearch(form, { input, action, results, limit, getAccount = () => '', renderChoice }) {
  const query = form.querySelector(input);
  const button = form.querySelector(`[data-action="${action}"]`);
  const container = form.querySelector(results);
  let sequence = 0;
  const reset = () => {
    sequence += 1;
    container.replaceChildren();
    container.hidden = true;
  };
  query.addEventListener('input', reset);
  query.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) button.click();
  });
  button.addEventListener('click', async () => {
    const request = ++sequence;
    container.hidden = false;
    container.textContent = '正在搜索…';
    try {
      const items = await api.dialogs(query.value.trim(), limit, getAccount());
      if (request !== sequence) return;
      container.innerHTML = items.length ? items.map(renderChoice).join('') : '<span class="muted">没有匹配的会话</span>';
    } catch (error) {
      if (request === sequence) container.textContent = `搜索失败：${error.message}`;
    }
  });
  return reset;
}

function syncMatchMode(form) {
  const mode = form.elements.match_mode.value;
  for (const group of form.querySelectorAll('[data-match-mode]')) {
    const active = group.dataset.matchMode === mode;
    group.hidden = !active;
    const field = group.querySelector('textarea');
    if (field) {
      field.disabled = !active;
      field.required = active;
    }
  }
}

function validatedPayload(form, notice, requireTarget) {
  const payload = payloadFromForm(form);
  const fields = form.elements;
  fields.name.setCustomValidity(payload.name ? '' : '请输入规则名称');
  fields.message_template.setCustomValidity(payload.message_template ? '' : '请输入消息模板');
  const missingKeywords = payload.match_mode === 'keywords' && !/[^,，;；\s]/u.test(payload.keywords);
  fields.keywords.setCustomValidity(missingKeywords ? '请填写至少一个关键词，或选择「全部消息」。' : '');
  const missingRegex = payload.match_mode === 'regex' && !payload.text_include_regex;
  fields.text_include_regex.setCustomValidity(missingRegex ? '请填写包含正则，或选择其他匹配模式。' : '');
  for (const field of form.querySelectorAll('[data-field="target_id"]')) {
    field.setCustomValidity(field.value.trim() ? '' : '请填写目标 ID，或移除该目标。');
  }
  const invalid = Array.from(fields).find((field) => field.willValidate && !field.validity.valid);
  if (invalid) {
    revealField(invalid);
    updateNotice(notice, { text: invalid.validationMessage, error: true });
    invalid.focus();
    invalid.reportValidity();
    return null;
  }
  if (requireTarget && !payload.targets.length) {
    updateNotice(notice, { text: '请选取或手动填写至少一个投递目标。', error: true });
    const firstTarget = form.querySelector('[data-action="pick-target"]');
    revealField(firstTarget);
    firstTarget.focus();
    return null;
  }
  return payload;
}

function option(value, label, selected) {
  return `<option value="${escapeHtml(value)}" ${String(selected ?? '') === String(value) ? 'selected' : ''}>${escapeHtml(label)}</option>`;
}

// A temporarily missing account must not silently become “any” or “default” on save.
function missingAccountOption(accounts, id) {
  return id && !accounts.includes(id) ? option(id, `${id}（未连接）`, id) : '';
}

function boolToSelect(value) {
  if (value === true) return 'true';
  if (value === false) return 'false';
  return '';
}

function buttonFromEvent(event, scope) {
  const pathButton = event.composedPath?.().find((node) => node instanceof HTMLButtonElement && scope.contains(node));
  if (pathButton) return pathButton;
  if (event.target instanceof Element) {
    const button = event.target.closest('button');
    return button && scope.contains(button) ? button : null;
  }
  return null;
}

function setFormValue(form, name, value) {
  const control = form.elements.namedItem(name);
  if (control && 'value' in control) {
    control.value = value;
  }
}

function platformOf(target) {
  if (target?.platform === 'weixin') return 'weixin';
  if (target?.platform === 'telegram') return 'telegram';
  return 'qq';
}

function targetRowHtml(target, accounts) {
  const platform = platformOf(target);
  const types = TARGET_TYPES_BY_PLATFORM[platform] || ['group'];
  const type = types.includes(target.target_type) ? target.target_type : types[0];
  const showExtras = platform === 'qq' && (type === 'channel' || type === 'dms');
  const showAccount = platform === 'telegram' && type === 'chat';
  return `
    <details class="target-item" data-target-row ${target.target_id ? '' : 'open'}>
      <summary><span data-target-label></span><small data-target-status></small></summary>
      <div class="target-row">
        <label>目标平台<select data-field="platform">
          ${option('qq', 'QQ', platform)}
          ${option('weixin', '个人微信', platform)}
          ${option('telegram', 'Telegram', platform)}
        </select></label>
        <label>目标类型<select data-field="target_type">
          ${types.map((item) => option(item, TARGET_TYPE_LABELS[item] || item, type)).join('')}
        </select></label>
        <label class="target-field-wide">目标 ID<input data-field="target_id" maxlength="128" value="${escapeHtml(target.target_id || '')}" /></label>
        <label class="target-field-wide" ${showAccount ? '' : 'hidden'}>发送账号<select data-field="account_id">
          ${option('', '默认账号', target.account_id || '')}
          ${accounts.map((item) => option(item, `TG · ${item}`, target.account_id || '')).join('')}
          ${missingAccountOption(accounts, target.account_id)}
        </select></label>
        <label ${showExtras ? '' : 'hidden'}>Guild ID（可选）<input data-field="guild_id" value="${escapeHtml(target.guild_id || '')}" /></label>
        <label ${showExtras ? '' : 'hidden'}>Channel ID（可选）<input data-field="channel_id" value="${escapeHtml(target.channel_id || '')}" /></label>
        <p class="target-field-wide" data-telegram-hint ${platform === 'telegram' ? '' : 'hidden'}>可填写会话 ID、@用户名；用户账号还可填 me（收藏夹）。</p>
        <label class="switch-line target-enabled"><input type="checkbox" data-field="enabled" ${target.enabled === false ? '' : 'checked'} /> 启用目标</label>
        <button type="button" class="danger target-remove" data-action="remove-target">移除目标</button>
      </div>
    </details>
  `;
}

function syncTargetRow(row) {
  if (!row) return;
  const platform = row.querySelector('[data-field="platform"]')?.value || 'qq';
  row.querySelector('[data-telegram-hint]').hidden = platform !== 'telegram';
  const typeSelect = row.querySelector('[data-field="target_type"]');
  const accountSelect = row.querySelector('[data-field="account_id"]');
  const guildInput = row.querySelector('[data-field="guild_id"]');
  const channelInput = row.querySelector('[data-field="channel_id"]');
  const types = TARGET_TYPES_BY_PLATFORM[platform] || ['group'];
  if (typeSelect) {
    const current = typeSelect.value;
    typeSelect.innerHTML = types
      .map((item) => option(item, TARGET_TYPE_LABELS[item] || item, types.includes(current) ? current : types[0]))
      .join('');
    typeSelect.value = types.includes(current) ? current : types[0];
    typeSelect.disabled = types.length === 1;
  }
  const type = typeSelect?.value || types[0];
  const showExtras = platform === 'qq' && (type === 'channel' || type === 'dms');
  // Guild / Channel 只对 QQ 频道类目标有意义，其余类型隐藏以免挤占输入宽度。
  for (const input of [guildInput, channelInput]) {
    if (!input) continue;
    input.closest('label').hidden = !showExtras;
    if (!showExtras) input.value = '';
  }
  const showAccount = platform === 'telegram' && type === 'chat';
  if (accountSelect) {
    accountSelect.closest('label').hidden = !showAccount;
    if (!showAccount) accountSelect.value = '';
  }
}

// Mirrors RuleService._target_key. IDs (including leading zeroes) are opaque.
function targetKey(target) {
  return JSON.stringify([target.platform, target.target_type, String(target.target_id), target.account_id || '']);
}

function addTargetRow(form, target, current) {
  const list = form.querySelector('#target-list');
  if (!target.target_id) {
    const blank = Array.from(list.querySelectorAll('[data-field="target_id"]')).find(field => !field.value.trim());
    if (blank) {
      revealField(blank);
      blank.focus();
      return;
    }
  }
  list.insertAdjacentHTML('beforeend', targetRowHtml(target, current.options?.telegram_account_ids || []));
  const row = list.lastElementChild;
  syncTargetRow(row);
  if (!target.target_id) row.querySelector('[data-field="target_id"]').focus();
}

function bindTargetPicker(form, markChanged, current) {
  const picker = form.querySelector('#target-picker');
  const query = picker.querySelector('#target-query');
  const account = picker.querySelector('#picker-account');
  const search = picker.querySelector('[data-action="search-tg-targets"]');
  const results = picker.querySelector('.picker-results');
  const count = picker.querySelector('.picker-count');
  const hint = picker.querySelector('.picker-hint');
  let platform = 'qq';
  let candidates = [];
  let limit = PICKER_PAGE;
  let sequence = 0;

  function syncSelected() {
    const selected = new Map(targetsFromForm(form).filter(t => t.target_id).map(t => [targetKey(t), t]));
    count.textContent = `已选 ${selected.size} 个目标，返回列表可编辑或移除`;
    for (const button of results.querySelectorAll('[data-candidate]')) {
      const item = selected.get(targetKey(candidates[button.dataset.candidate].target));
      button.classList.toggle('selected', Boolean(item));
      button.setAttribute('aria-disabled', String(Boolean(item)));
      button.querySelector('b').textContent = !item ? '添加' : item.enabled ? '已选' : '已停用';
    }
  }

  function render() {
    results.innerHTML = candidates.slice(0, limit).map(({ target, name, note }, index) => `
      <button type="button" class="choice-card" data-candidate="${index}" data-target-id="${escapeHtml(target.target_id)}">
        <strong>${escapeHtml(name || target.target_id)}</strong>
        <b></b>
        <span>${escapeHtml(note)}${name ? ` · ${escapeHtml(target.target_id)}` : ''}</span>
      </button>`).join('') || '<p>没有匹配的目标，可返回手动填写。</p>';
    if (limit < candidates.length) {
      results.insertAdjacentHTML('beforeend', `<button type="button" data-action="more-targets">显示更多（剩余 ${candidates.length - limit}）</button>`);
    }
    syncSelected();
  }

  function filter() {
    sequence += 1;
    limit = PICKER_PAGE;
    results.scrollTop = 0;
    if (platform === 'telegram') {
      results.textContent = '点击搜索查看会话。';
      syncSelected();
      return;
    }
    const term = query.value.trim().toLowerCase();
    const items = platform === 'qq' ? current.qqTargets : current.options?.weixin_contacts;
    candidates = (items || []).map(item => platform === 'qq' ? {
      name: item.display_name,
      note: TARGET_TYPE_LABELS[item.target_type] || item.target_type,
      target: { ...item, platform, target_type: item.target_type || 'group' },
    } : {
      name: item.name, note: weixinTokenLabel(item),
      target: { platform, target_id: item.user_id, target_type: 'friend' },
    }).filter(item => [item.name, item.target.target_id, item.note].join(' ').toLowerCase().includes(term));
    render();
  }

  function changePlatform(next) {
    platform = next;
    for (const tab of picker.querySelectorAll('[data-pick]')) {
      tab.setAttribute('aria-pressed', String(tab.dataset.pick === platform));
    }
    account.closest('label').hidden = search.hidden = platform !== 'telegram';
    query.value = '';
    hint.textContent = {
      qq: '已缓存的 QQ 群、私聊与频道',
      weixin: '联系人缺失或凭据失效时，请对方发一条消息后重新打开管理台。',
      telegram: '按发送账号查找，留空搜索最近会话。',
    }[platform];
    filter();
  }

  form.querySelector('[data-action="pick-target"]').addEventListener('click', () => {
    changePlatform(platform);
    openSheet(picker);
  });
  query.addEventListener('input', filter);
  account.addEventListener('change', filter);
  query.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat && platform === 'telegram') search.click();
  });
  search.addEventListener('click', async () => {
    const request = ++sequence;
    results.textContent = '正在搜索…';
    try {
      const items = await api.dialogs(query.value.trim(), 200, account.value);
      if (request !== sequence || !picker.open) return;
      limit = PICKER_PAGE;
      candidates = items.map(item => ({
        name: item.name,
        note: [item.type, item.account_id || account.value || '默认账号'].join(' · '),
        target: { platform: 'telegram', target_type: 'chat', target_id: String(item.id), account_id: item.account_id || account.value },
      }));
      render();
    } catch (error) {
      if (request === sequence) results.textContent = `搜索失败：${error.message}`;
    }
  });

  picker.addEventListener('click', event => {
    const button = buttonFromEvent(event, picker);
    if (!button) return;
    if (button.dataset.pick) {
      changePlatform(button.dataset.pick);
    } else if (button.dataset.action === 'more-targets') {
      const first = limit;
      limit += PICKER_PAGE;
      render();
      results.querySelector(`[data-candidate="${first}"]`).focus();
    } else if (button.hasAttribute('data-candidate')) {
      const target = candidates[button.dataset.candidate].target;
      if (targetsFromForm(form).some(item => targetKey(item) === targetKey(target))) return;
      addTargetRow(form, target, current);
      markChanged();
      syncSelected();
    }
  });
}

function weixinTokenLabel(contact) {
  if (contact.token_stale) return 'token 已失效 · 让对方发条消息';
  if (!contact.has_context_token) return '待对方发消息';
  if (!contact.token_updated_at) return '可发送';
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - contact.token_updated_at) / 60));
  if (minutes < 60) return `可发送 · ${minutes} 分钟前刷新`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `可发送 · ${hours} 小时前刷新`;
  return `可发送 · ${Math.round(hours / 24)} 天前刷新`;
}

function syncPlatformPanels(form) {
  const source = form.elements.source_platform?.value || '';
  form.querySelectorAll('[data-source-panel]').forEach((panel) => {
    panel.hidden = Boolean(source) && panel.dataset.sourcePanel !== source;
  });
  // QQ 来源只有一个机器人实例，没有账号维度：账号下拉禁用并清空，
  // 避免选到一个永远匹配不上 QQ 消息的账号。
  const isQQ = source === 'qq';
  const accountSelect = form.elements.source_account_id;
  if (accountSelect) {
    accountSelect.disabled = isQQ;
    if (isQQ) accountSelect.value = '';
  }
  const hint = form.querySelector('[data-qq-account-hint]');
  if (hint) hint.hidden = !isQQ;
}

function targetsFromForm(form) {
  return Array.from(form.querySelectorAll('[data-target-row]')).map((row) => {
    const field = (name) => row.querySelector(`[data-field="${name}"]`);
    const platform = field('platform')?.value || 'qq';
    const isWeixin = platform === 'weixin';
    const isTelegram = platform === 'telegram';
    const type = field('target_type')?.value || (isWeixin ? 'friend' : isTelegram ? 'chat' : 'group');
    return {
      platform,
      target_type: isWeixin ? 'friend' : type,
      target_id: field('target_id')?.value.trim() || '',
      guild_id: isWeixin || isTelegram ? null : (field('guild_id')?.value.trim() || null),
      channel_id: isWeixin || isTelegram ? null : (field('channel_id')?.value.trim() || null),
      account_id: isTelegram && type === 'chat' ? (field('account_id')?.value.trim() || null) : null,
      enabled: field('enabled') ? field('enabled').checked : true,
    };
  });
}

function renderDialogChoice(item) {
  return `
    <button type="button" class="choice-card" data-dialog-id="${escapeHtml(item.id)}" data-dialog-type="${escapeHtml(item.type)}" data-dialog-name="${escapeHtml(item.name)}" data-dialog-account="${escapeHtml(item.account_id || '')}">
      <strong>${escapeHtml(item.type)}</strong>
      <code>${escapeHtml(item.id)}</code>
      <span>${escapeHtml(item.name)}${item.account_id ? ` · ${escapeHtml(item.account_id)}` : ''}</span>
    </button>
  `;
}

function selectDialog(button, form) {
  if (!form.elements.name.value.trim()) setFormValue(form, 'name', (button.dataset.dialogName || '').slice(0, 120));
  setFormValue(form, 'source_platform', 'telegram');
  setFormValue(form, 'source_chat_id', button.dataset.dialogId || '');
  setFormValue(form, 'source_chat_type', button.dataset.dialogType || '');
  if (button.dataset.dialogAccount) {
    setFormValue(form, 'source_account_id', button.dataset.dialogAccount);
  }
  syncPlatformPanels(form);
}

function payloadFromForm(form) {
  const value = (name) => form.elements[name]?.value?.trim?.() ?? '';
  const nullableId = (name) => {
    const text = value(name);
    if (!text || text === '*') return null;
    return text;
  };
  const nullableBool = (name) => {
    const text = value(name);
    if (text === 'true') return true;
    if (text === 'false') return false;
    return null;
  };
  const targets = targetsFromForm(form);
  const first = targets[0] || { platform: 'qq', target_type: 'group', target_id: '', guild_id: null, channel_id: null };
  return {
    name: value('name'),
    enabled: form.elements.enabled.checked,
    source_platform: value('source_platform') || null,
    source_account_id: value('source_account_id') || null,
    source_chat_id: nullableId('source_chat_id'),
    source_chat_type: value('source_chat_type') || null,
    source_sender_id: nullableId('source_sender_id'),
    source_sender_is_bot: nullableBool('source_sender_is_bot'),
    match_mode: value('match_mode'),
    keywords: value('keywords'),
    text_include_regex: value('text_include_regex') || null,
    text_exclude_regex: value('text_exclude_regex') || null,
    media_types: value('media_types') || null,
    qq_skip_keywords: value('qq_skip_keywords') || null,
    targets,
    // 兼容字段：服务端会按 targets[0] 重新计算，这里只是让旧接口也能读懂。
    target_platform: first.platform,
    qq_target_type: first.target_type,
    qq_target_id: first.target_id,
    qq_guild_id: first.guild_id,
    qq_channel_id: first.channel_id,
    message_template: value('message_template'),
    priority: Number(value('priority') || 0),
  };
}

async function preview(form, output, formPayload) {
  output.textContent = '渲染中…';
  try {
    const rulePayload = formPayload.targets.length
      ? formPayload
      : { ...formPayload, targets: [{ platform: 'qq', target_type: 'group', target_id: 'preview-target', enabled: true }] };
    const sourcePlatform = formPayload.source_platform || 'telegram';
    const isWeixin = sourcePlatform === 'weixin';
    const isQQ = sourcePlatform === 'qq';
    const result = await api.previewRule({
      rule: rulePayload,
      message: {
        text: form.elements.preview_text.value,
        source_platform: sourcePlatform,
        account_id: formPayload.source_account_id || null,
        chat_id: formPayload.source_chat_id || (isWeixin ? 'wxid_preview' : isQQ ? 'qq_group_openid' : -1001234567890),
        chat_title: isWeixin ? '微信好友' : isQQ ? 'QQ群 12345678' : 'Preview Channel',
        chat_type: formPayload.source_chat_type || (isWeixin || isQQ ? 'private' : 'channel'),
        sender_id: formPayload.source_sender_id || (isWeixin ? 'wxid_preview' : isQQ ? 'qq_member_openid' : 42),
        sender_username: 'preview_sender',
        sender_display_name: 'Preview Sender',
        sender_is_bot: formPayload.source_sender_is_bot ?? false,
        media_type: null,
        links: [{ text: 'Open', url: 'https://example.com/open', source: 'button_url' }],
      },
    });
    output.textContent = [
      `匹配：${result.matches ? '是' : '否'}`,
      `关键词：${result.detected_keywords.join('、') || '-'}`,
      ...result.warnings, '', result.rendered_text,
    ].join('\n');
  } catch (error) {
    output.textContent = `预览失败：${error.message}`;
  }
}
