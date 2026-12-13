// Appearance is local to this browser, not part of server or account settings.
const STORAGE_KEY = 'tgqq.appearance.v1';
const THEMES = { mint: '石墨薄荷', blue: '群青纸面', amber: '琥珀路线图' };
const MODES = { auto: '自动', light: '浅色', dark: '深色' };

let theme = 'mint';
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
  const button = event.target.closest('[data-appearance] button');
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
      <div class="theme-options" role="group" aria-label="主题">${palettes}</div>
      <div class="theme-options" role="group" aria-label="明暗模式">${modes}</div>
    </section>
  `;
}
