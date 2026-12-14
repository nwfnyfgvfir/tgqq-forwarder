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
  document.querySelectorAll('[data-appearance-shortcut] [data-mode]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  });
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
  const button = event.target.closest('[data-appearance] button, [data-appearance-shortcut] button');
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

export function bindThemeSettings() {
  // The System page is reconstructed on navigation. Delegate once to a stable root.
  document.addEventListener('click', chooseAppearance);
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
  auto: 'M3 4h18v13H3z M12 17v3m-4 0h8',
  light: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z',
  dark: 'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z',
};

export function renderModeToggle() {
  const buttons = ['light', 'dark', 'auto'].map((key) => `
    <button type="button" data-mode="${key}" aria-pressed="${mode === key}">
      <svg viewBox="0 0 24 24" fill="none" width="17" height="17" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${modeIcons[key]}"/></svg>
      ${MODES[key]}
    </button>`).join('');
  return `<div data-appearance-shortcut role="group" aria-label="明暗模式">${buttons}</div>`;
}

export function renderThemeSettings() {
  const palettes = Object.entries(THEMES).map(([key, label]) => `
    <button type="button" data-palette="${key}" aria-pressed="${theme === key}">
      <span class="theme-sample" aria-hidden="true"><i></i></span>
      ${label}
    </button>`).join('');
  const modes = Object.entries(MODES).map(([key, label]) => `
    <button type="button" data-mode="${key}" aria-pressed="${mode === key}">${label}</button>`).join('');
  return `
    <section class="panel appearance" data-appearance aria-label="外观">
      <div class="panel-head">
        <h2>外观</h2>
        <span class="muted" role="status" data-appearance-status>${description()}</span>
      </div>
      <div class="theme-options theme-palettes" role="group" aria-label="主题">${palettes}</div>
      <div class="theme-options" role="group" aria-label="明暗模式">${modes}</div>
    </section>
  `;
}
