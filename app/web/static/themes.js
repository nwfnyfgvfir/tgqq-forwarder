// Appearance is local to this browser, not part of server or account settings.
const STORAGE_KEY = 'tgqq.appearance.v1';
const THEMES = { tide: '潮汐信图', mint: '石墨薄荷', blue: '群青纸面', amber: '琥珀路线图' };
const MODES = { auto: '自动', light: '浅色', dark: '深色' };

let theme = 'tide';
let mode = 'auto';
let telegram;
let darkMedia;
let temporary = false;

function loadAppearance() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY));
    if (Object.keys(THEMES).includes(saved?.theme)) theme = saved.theme;
    if (Object.keys(MODES).includes(saved?.mode)) mode = saved.mode;
  } catch {
    // Blocked storage or malformed preferences must not prevent app startup.
  }
}

function telegramScheme() {
  // The SDK also exists in standalone browsers, where it defaults to light.
  if (!telegram || telegram.platform === 'unknown') return null;
  const scheme = telegram.colorScheme;
  return scheme === 'light' || scheme === 'dark' ? scheme : null;
}

function effectiveScheme() {
  if (mode !== 'auto') return mode;
  return telegramScheme() || (darkMedia?.matches ? 'dark' : 'light');
}

function description() {
  const source = mode === 'auto' ? `跟随${telegramScheme() ? ' Telegram' : '系统'} · ` : '';
  return `${source}当前${MODES[effectiveScheme()]}${temporary ? ' · 本次有效，未能保存' : ''}`;
}

export function applyTheme() {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.themeMode = mode;
  root.dataset.colorScheme = effectiveScheme();

  if (telegram && telegram.platform !== 'unknown') {
    const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
    // Some older WebViews support only predefined header colors.
    if (bg) {
      try { telegram.setHeaderColor?.(bg); } catch { /* unsupported */ }
      try { telegram.setBackgroundColor?.(bg); } catch { /* unsupported */ }
    }
  }

  // Do not re-render the page: keep keyboard focus and any unsaved edits.
  const trigger = document.querySelector('[data-theme-trigger]');
  if (trigger) {
    trigger.title = triggerLabel();
    trigger.setAttribute('aria-label', trigger.title);
    trigger.querySelector('path').setAttribute('d', modeIcons[mode]);
  }
  const panel = document.querySelector('[data-appearance]');
  if (!panel) return;
  panel.querySelectorAll('[data-palette]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.palette === theme));
  });
  panel.querySelectorAll('[data-mode]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  });
  panel.querySelector('[data-appearance-status]').textContent = description();
}

function chooseAppearance(event) {
  const trigger = event.target.closest('[data-theme-trigger]');
  if (trigger) {
    const panel = document.getElementById('theme-picker');
    panel.hidden = !panel.hidden;
    trigger.setAttribute('aria-expanded', String(!panel.hidden));
    return;
  }
  if (!event.target.closest('[data-appearance]')) {
    closeThemePicker();
    return;
  }
  const button = event.target.closest('button');
  if (!button) return;
  const choice = button.dataset;
  if (Object.keys(THEMES).includes(choice.palette)) theme = choice.palette;
  else if (Object.keys(MODES).includes(choice.mode)) mode = choice.mode;
  else return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme, mode }));
    temporary = false;
  } catch {
    temporary = true;
  }
  applyTheme();
}

export function closeThemePicker(restoreFocus = false) {
  const trigger = document.querySelector('[data-theme-trigger][aria-expanded="true"]');
  if (!trigger) return false;
  document.getElementById('theme-picker').hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus({ preventScroll: true });
  return true;
}

function bindThemeSettings() {
  document.addEventListener('click', chooseAppearance);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && closeThemePicker(true)) event.preventDefault();
  });
  document.addEventListener('focusin', event => {
    if (!event.target.closest('[data-theme-trigger], [data-appearance]')) closeThemePicker();
  });
}

function refreshAutoScheme() {
  if (mode === 'auto') applyTheme();
}

export function initTheme(tg) {
  telegram = tg;
  darkMedia = window.matchMedia?.('(prefers-color-scheme: dark)');
  loadAppearance();
  applyTheme();
  bindThemeSettings();
  telegram?.onEvent?.('themeChanged', refreshAutoScheme);
  if (darkMedia?.addEventListener) darkMedia.addEventListener('change', refreshAutoScheme);
  else darkMedia?.addListener?.(refreshAutoScheme);
}

const modeIcons = {
  auto: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 3a9 9 0 0 0 0 18Z',
  light: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z',
  dark: 'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z',
};

function modeIcon(key) {
  return `<svg viewBox="0 0 24 24" fill="none" width="19" height="19" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${modeIcons[key]}" fill-rule="evenodd"/></svg>`;
}

function triggerLabel() {
  return `主题模式 · ${MODES[mode]} · ${THEMES[theme]}`;
}

export function renderThemePicker() {
  return `
    <button type="button" data-theme-trigger aria-expanded="false" aria-controls="theme-picker"
      aria-label="${triggerLabel()}" title="${triggerLabel()}">${modeIcon(mode)}</button>
    ${renderThemeSettings(true)}`;
}

export function renderThemeSettings(popup = false) {
  const palettes = Object.entries(THEMES).map(([key, label]) => `
    <button type="button" data-palette="${key}" aria-pressed="${theme === key}">
      <span class="theme-sample" aria-hidden="true"></span>
      ${label}
    </button>`).join('');
  const modes = Object.entries(MODES).map(([key, label]) => `
    <button type="button" data-mode="${key}" aria-pressed="${mode === key}">${modeIcon(key)}${label}</button>`).join('');
  return `
    <section class="panel appearance" data-appearance aria-label="外观" ${popup ? 'id="theme-picker" hidden' : ''}>
      <div class="panel-head">
        <h2>${popup ? '主题模式' : '外观'}</h2>
        <span class="muted" role="status" data-appearance-status>${description()}</span>
      </div>
      <div class="theme-options theme-modes" role="group" aria-label="明暗模式">${modes}</div>
      <div class="theme-options theme-palettes" role="group" aria-label="主题">${palettes}</div>
    </section>
  `;
}
