import { api } from '../api.js?v=20261213-v090';
import { escapeHtml, pageHeader, platformLabel, ruleTargetsOf, short, updateNotice } from '../components.js?v=20261213-v090';
import { applyRuleChange, refreshRules, setState } from '../state.js?v=20261213-v090';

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
// 渲染时由 state.options 填充，供目标行的账号下拉使用。
let telegramAccountIds = [];

export function renderRuleStudio(state) {
  const editRule = state.routeParams?.rule || null;
  const sourcePlatform = editRule?.source_platform || '';
  const weixinAccountId = state.options?.weixin_account_id;
  telegramAccountIds = state.options?.telegram_account_ids || [];
  const initialTargets = ruleTargetsOf(editRule);
  return `
    ${pageHeader('', editRule?.id ? `编辑规则 #${editRule.id}` : '新建规则', '', '<button type="button" data-action="studio-back">返回</button>')}
    <form id="rule-form" class="studio-layout" data-edit-id="${editRule?.id || ''}" novalidate>
      <fieldset class="studio-main">
        <details class="panel editor-step" open>
          <summary><b>01</b> 消息来源<span data-step-summary></span></summary>
          <div class="step-block">
            <p>平台、账号或会话留空时匹配任意来源。</p>
            <label>规则名称<input name="name" required maxlength="120" value="${escapeHtml(editRule?.name || '')}" placeholder="例如：AI 资讯转发" /></label>
            <div class="grid-2">
              <label>来源平台<select name="source_platform">
                ${option('', '任意平台', sourcePlatform)}
                ${option('telegram', 'Telegram', sourcePlatform)}
                ${option('weixin', '个人微信', sourcePlatform)}
                ${option('qq', 'QQ 机器人', sourcePlatform)}
              </select></label>
              <label>监听账号<select name="source_account_id">
                ${option('', '任意账号', editRule?.source_account_id || '')}
                ${(state.options?.telegram_account_ids || []).map((item) => option(item, `TG · ${item}`, editRule?.source_account_id || '')).join('')}
                ${weixinAccountId ? option(weixinAccountId, `微信 · ${weixinAccountId}`, editRule?.source_account_id || '') : ''}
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
            <details class="studio-disclosure" ${editRule?.source_sender_id != null || editRule?.source_sender_is_bot != null ? 'open' : ''}>
              <summary>发送者筛选</summary>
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
        <details class="panel editor-step" open>
          <summary><b>02</b> 投递目标<span data-step-summary></span></summary>
          <div class="step-block">
            <p>可添加多个目标，每个目标单独投递和记录结果。</p>
            <div id="target-list" class="target-list">${initialTargets.map(targetRowHtml).join('')}</div>
            <div class="target-toolbar">
              <button type="button" data-action="add-target">＋ 添加目标</button>
            </div>
            <details class="studio-disclosure">
              <summary>从会话和联系人选取</summary>
              <div class="target-sources">
                <div>
                  <h3>QQ 缓存目标</h3>
                  <div class="choice-list horizontal" id="qq-targets">${renderTargets(state.qqTargets || [], initialTargets)}</div>
                </div>
                <div>
                  <h3>微信联系人</h3>
                  <div class="choice-list horizontal" id="weixin-contacts">${renderWeixinContacts(state.options?.weixin_contacts || [], initialTargets)}</div>
                  <p class="muted">缺少联系人或凭据已过期时，请让对方先给本微信号发一条消息，再重新打开管理台。</p>
                </div>
                <div>
                  <h3>Telegram 会话</h3>
                  <div class="picker-row">
                    <label>会话名或 ID<input id="tg-target-query" type="search" enterkeyhint="search" /></label>
                    <button type="button" data-action="search-tg-targets">搜索目标</button>
                  </div>
                  <div class="choice-list horizontal dialog-results" id="tg-target-results" aria-live="polite" hidden></div>
                  <p class="muted">Telegram 目标也可填写 chat_id、@用户名或 <code>me</code>（用户账号的收藏夹）。</p>
                </div>
              </div>
            </details>
          </div>
        </details>
        <details class="panel editor-step" open>
          <summary><b>03</b> 匹配条件<span data-step-summary></span></summary>
          <div class="step-block">
            <label>匹配模式<select name="match_mode">
              ${option('keywords', '关键词任意命中', editRule?.match_mode || 'keywords')}
              ${option('regex', '正则表达式', editRule?.match_mode)}
              ${option('all', '全部消息', editRule?.match_mode)}
            </select></label>
            <label data-match-mode="keywords">关键词<textarea name="keywords" rows="2" placeholder="用空格、逗号、分号或换行分隔">${escapeHtml((editRule?.keywords || []).join(', '))}</textarea></label>
            <label data-match-mode="regex">包含正则<textarea name="text_include_regex" rows="2">${escapeHtml(editRule?.match_mode === 'regex' ? editRule.text_include_regex || '' : '')}</textarea></label>
            <p class="muted" data-match-mode="all">匹配指定来源的全部消息，排除条件仍然生效。</p>
            <details class="studio-disclosure" ${editRule?.text_exclude_regex || editRule?.media_types?.length || editRule?.qq_skip_keywords?.length || editRule?.priority ? 'open' : ''}>
              <summary>排除条件、媒体类型与优先级</summary>
              <div class="grid-2">
                <label>排除正则<textarea name="text_exclude_regex" rows="2" placeholder="命中后跳过">${escapeHtml(editRule?.text_exclude_regex || '')}</textarea></label>
                <label>媒体类型<input name="media_types" value="${escapeHtml((editRule?.media_types || []).join(', '))}" placeholder="例如 photo, video" /></label>
                <label>QQ 屏蔽词<input name="qq_skip_keywords" value="${escapeHtml((editRule?.qq_skip_keywords || []).join(', '))}" placeholder="命中后 QQ 仅发送提醒" /></label>
                <label>优先级<input name="priority" type="number" value="${escapeHtml(editRule?.priority ?? 0)}" /></label>
              </div>
            </details>
          </div>
        </details>
        <details class="panel editor-step">
          <summary><b>04</b> 消息模板<span data-step-summary></span></summary>
          <div class="step-block">
            <label>转发内容<textarea name="message_template" rows="6" required>${escapeHtml(editRule?.message_template || DEFAULT_TEMPLATE)}</textarea></label>
            <div class="variable-cloud" aria-label="插入模板变量">
              ${(state.options?.template_variables || []).map((item) => `<button type="button" data-action="insert-var" data-var="${escapeHtml(item)}">{${escapeHtml(item)}}</button>`).join('')}
            </div>
          </div>
        </details>
        <label class="switch-line"><input name="enabled" type="checkbox" ${editRule?.enabled === false ? '' : 'checked'} /> 保存后启用规则</label>
      </fieldset>
      <aside class="studio-aside" aria-labelledby="preview-title">
        <section class="panel studio-preview">
          <div class="panel-head"><h2 id="preview-title">规则预览</h2></div>
          <label>测试文本<textarea name="preview_text" rows="3">AI news from Telegram\nhttps://example.com</textarea></label>
          <pre id="preview-output" class="preview-output" aria-live="polite">输入测试文本后可查看匹配结果。</pre>
        </section>
        <div class="studio-actions">
          <p id="rule-form-notice" class="action-notice" role="status"></p>
          <button type="button" data-action="preview-rule">生成预览</button>
          <button type="submit" class="primary save-button">${editRule?.id ? '保存编辑' : '创建规则'}</button>
        </div>
      </aside>
    </form>
  `;
}

function updateStepSummaries(form) {
  const fields = form.elements;
  const targets = targetsFromForm(form);
  const summaries = [
    `${platformLabel(fields.source_platform.value)} · ${fields.source_chat_id.value.trim() || '任意会话'}`,
    targets.length ? `${targets.length} 个目标` : '未选择',
    fields.match_mode.selectedOptions[0]?.textContent,
    fields.message_template.value.trim() === DEFAULT_TEMPLATE ? '默认模板' : '自定义模板',
  ];
  form.querySelectorAll('[data-step-summary]').forEach((node, index) => { node.textContent = summaries[index]; });
}

function revealField(field) {
  for (let node = field.closest('details'); node; node = node.parentElement?.closest('details')) node.open = true;
}

export function bindRuleStudio(root, navigate, onSaved) {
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
  const resetTargetSearch = bindDialogSearch(form, {
    input: '#tg-target-query', action: 'search-tg-targets', results: '#tg-target-results',
    limit: 40, renderChoice: renderTelegramChoice,
  });

  const setBusy = (action) => {
    busy = Boolean(action);
    form.setAttribute('aria-busy', String(busy));
    form.querySelector('.studio-main').disabled = busy;
    form.elements.preview_text.disabled = busy;
    save.disabled = busy;
    previewButton.disabled = busy;
    save.textContent = action === 'save' ? '正在保存…' : saveLabel;
    previewButton.textContent = action === 'preview' ? '正在预览…' : '生成预览';
  };

  syncPlatformPanels(form);
  syncMatchMode(form);
  form.querySelectorAll('[data-target-row]').forEach(syncTargetRow);
  form.addEventListener('change', (event) => {
    if (event.target.name === 'source_platform') syncPlatformPanels(form);
    if (event.target.name === 'source_platform' || event.target.name === 'source_account_id') resetSourceSearch();
    if (event.target.name === 'match_mode') syncMatchMode(form);
    if (['platform', 'target_type'].includes(event.target.dataset.field)) {
      syncTargetRow(event.target.closest('[data-target-row]'));
    }
  });
  updateStepSummaries(form);
  let previewGenerated = false;
  const markChanged = () => {
    updateStepSummaries(form);
    updateNotice(notice, null);
    if (previewGenerated) {
      previewOutput.textContent = '内容已改，请重新生成预览。';
      previewGenerated = false;
    }
  };
  form.addEventListener('input', markChanged);
  form.addEventListener('change', markChanged);

  form.addEventListener('click', async (event) => {
    const target = buttonFromEvent(event, form);
    if (!target || busy) return;
    // Buttons that populate fields programmatically don't dispatch input events.
    if (target.matches('[data-dialog-id], [data-tg-target-id], [data-weixin-user], [data-target-id], [data-action="add-target"], [data-action="remove-target"], [data-action="insert-var"]')) {
      queueMicrotask(markChanged);
    }
    if (target.matches('#dialog-results button[data-dialog-id]')) {
      selectDialog(target, form);
      resetSourceSearch();
      form.elements.source_chat_id.focus();
      return;
    }
    if (target.dataset.tgTargetId) {
      addTargetRow(form, {
        platform: 'telegram',
        target_type: 'chat',
        target_id: target.dataset.tgTargetId,
        account_id: target.dataset.tgAccount || '',
      });
      resetTargetSearch();
      form.querySelector('[data-action="search-tg-targets"]').focus();
      return;
    }
    if (target.dataset.weixinUser) {
      addTargetRow(form, { platform: 'weixin', target_type: 'friend', target_id: target.dataset.weixinUser });
    }
    if (target.dataset.targetId) {
      addTargetRow(form, {
        platform: 'qq',
        target_type: target.dataset.targetType || 'group',
        target_id: target.dataset.targetId,
        guild_id: target.dataset.guildId || '',
        channel_id: target.dataset.channelId || '',
      });
    }
    if (target.dataset.action === 'add-target') addTargetRow(form, {});
    if (target.dataset.action === 'remove-target') {
      target.closest('[data-target-row]')?.remove();
      form.querySelector('[data-action="add-target"]').focus();
    }
    if (target.dataset.action === 'insert-var') {
      const textarea = form.elements.message_template;
      textarea.setRangeText(`{${target.dataset.var}}`, textarea.selectionStart, textarea.selectionEnd, 'end');
      textarea.focus();
    }
    if (target === previewButton) {
      const payload = validatedPayload(form, notice, false);
      if (!payload) return;
      updateNotice(notice, null);
      setBusy('preview');
      try {
        await preview(form, previewOutput, payload);
        previewGenerated = true;
        if (form.isConnected) form.querySelector('.studio-preview').scrollIntoView({ block: 'nearest' });
      } finally {
        setBusy('');
      }
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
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
  const invalid = Array.from(fields).find((field) => field.willValidate && !field.validity.valid);
  if (invalid) {
    revealField(invalid);
    updateNotice(notice, { text: invalid.validationMessage, error: true });
    invalid.reportValidity();
    return null;
  }
  if (requireTarget && !payload.targets.length) {
    updateNotice(notice, { text: '请填写至少一个目标 ID。', error: true });
    const firstTarget = form.querySelector('[data-field="target_id"]') || form.querySelector('[data-action="add-target"]');
    revealField(firstTarget);
    firstTarget.focus();
    return null;
  }
  return payload;
}

function option(value, label, selected) {
  return `<option value="${escapeHtml(value)}" ${String(selected ?? '') === String(value) ? 'selected' : ''}>${escapeHtml(label)}</option>`;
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

function targetRowHtml(target) {
  const platform = platformOf(target);
  const types = TARGET_TYPES_BY_PLATFORM[platform] || ['group'];
  const type = types.includes(target.target_type) ? target.target_type : types[0];
  const showExtras = platform === 'qq' && (type === 'channel' || type === 'dms');
  const showAccount = platform === 'telegram' && type === 'chat';
  return `
    <div class="target-row" data-target-row>
      <label>目标平台<select data-field="platform">
        ${option('qq', 'QQ', platform)}
        ${option('weixin', '个人微信', platform)}
        ${option('telegram', 'Telegram', platform)}
      </select></label>
      <label>目标类型<select data-field="target_type">
        ${types.map((item) => option(item, TARGET_TYPE_LABELS[item] || item, type)).join('')}
      </select></label>
      <label class="switch-line target-enabled"><input type="checkbox" data-field="enabled" ${target.enabled === false ? '' : 'checked'} /> 启用</label>
      <label class="target-field-wide">目标 ID<input data-field="target_id" maxlength="128" value="${escapeHtml(target.target_id || '')}" /></label>
      <label class="target-field-wide" ${showAccount ? '' : 'hidden'}>发送账号<select data-field="account_id">
        ${option('', '默认账号', target.account_id || '')}
        ${telegramAccountIds.map((item) => option(item, `TG · ${item}`, target.account_id || '')).join('')}
      </select></label>
      <label ${showExtras ? '' : 'hidden'}>Guild ID（可选）<input data-field="guild_id" value="${escapeHtml(target.guild_id || '')}" /></label>
      <label ${showExtras ? '' : 'hidden'}>Channel ID（可选）<input data-field="channel_id" value="${escapeHtml(target.channel_id || '')}" /></label>
      <button type="button" class="danger target-remove" data-action="remove-target">移除目标</button>
    </div>
  `;
}

function syncTargetRow(row) {
  if (!row) return;
  const platform = row.querySelector('[data-field="platform"]')?.value || 'qq';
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

function addTargetRow(form, target) {
  const list = form.querySelector('#target-list');
  if (!list) return;
  const platform = platformOf(target);
  const types = TARGET_TYPES_BY_PLATFORM[platform] || ['group'];
  const candidate = {
    platform,
    target_type: types.includes(target.target_type) ? target.target_type : types[0],
    target_id: target.target_id || '',
    guild_id: target.guild_id || '',
    channel_id: target.channel_id || '',
    account_id: target.account_id || '',
    enabled: true,
  };
  const rows = Array.from(list.querySelectorAll('[data-target-row]'));
  const isEmptyRow = (row) => !(row.querySelector('[data-field="target_id"]')?.value.trim() || '');
  if (!candidate.target_id) {
    // 「添加目标」时先复用唯一一个空行，避免堆出一串空行。
    const blank = rows.length === 1 && isEmptyRow(rows[0]) ? rows[0] : null;
    if (blank) {
      blank.querySelector('[data-field="target_id"]')?.focus();
      return;
    }
  }
  if (candidate.target_id) {
    const exists = rows.some((row) => {
      const rowPlatform = row.querySelector('[data-field="platform"]')?.value || 'qq';
      const id = row.querySelector('[data-field="target_id"]')?.value.trim() || '';
      const account = row.querySelector('[data-field="account_id"]')?.value.trim() || '';
      return rowPlatform === candidate.platform
        && id === candidate.target_id
        && account === (candidate.account_id || '');
    });
    if (exists) return;
  }
  list.insertAdjacentHTML('beforeend', targetRowHtml(candidate));
  const row = list.lastElementChild;
  syncTargetRow(row);
  if (!candidate.target_id) row?.querySelector('[data-field="target_id"]')?.focus();
}

function renderTargets(targets, currentTargets) {
  if (!targets.length) return '<span class="muted">还没有缓存到 QQ 目标。</span>';
  const selected = new Set((currentTargets || []).filter((item) => item.platform !== 'weixin').map((item) => item.target_id));
  return targets.slice(0, 24).map((target) => `
    <button type="button" class="choice-card ${selected.has(target.target_id) ? 'selected' : ''}" data-target-type="${escapeHtml(target.target_type)}" data-target-id="${escapeHtml(target.target_id)}">
      <strong>${escapeHtml(target.target_type)}</strong>
      <code>${escapeHtml(short(target.target_id, 24))}</code>
      <span>${escapeHtml(target.display_name || target.last_message_id || '-')}</span>
    </button>
  `).join('');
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

function renderWeixinContacts(contacts, currentTargets) {
  if (!contacts.length) return '<span class="muted">还没有微信联系人。</span>';
  const selected = new Set((currentTargets || []).filter((item) => item.platform === 'weixin').map((item) => item.target_id));
  return contacts.slice(0, 24).map((contact) => `
    <button type="button" class="choice-card ${selected.has(contact.user_id) ? 'selected' : ''}" data-weixin-user="${escapeHtml(contact.user_id)}">
      <strong class="${contact.token_stale ? 'muted' : ''}">${escapeHtml(weixinTokenLabel(contact))}</strong>
      <code>${escapeHtml(short(contact.user_id, 24))}</code>
      <span>${escapeHtml(contact.name || contact.user_id)}</span>
    </button>
  `).join('');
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
  }).filter((item) => item.target_id);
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

function renderTelegramChoice(item) {
  return `
    <button type="button" class="choice-card" data-tg-target-id="${escapeHtml(item.id)}" data-tg-account="${escapeHtml(item.account_id || '')}">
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
    output.textContent = `匹配：${result.matches ? '是' : '否'}\n关键词：${result.detected_keywords.join('、') || '-'}\n${result.warnings.join('\n')}\n\n${result.rendered_text}`;
  } catch (error) {
    output.textContent = `预览失败：${error.message}`;
  }
}
