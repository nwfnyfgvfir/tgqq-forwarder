import { closeThemePicker, initTheme } from './themes.js?v=20261214-tide';
import { api } from './api.js?v=20261214-tide';
import { renderShell, updateNotice } from './components.js?v=20261214-tide';
import {
  applyPauseStatus, bootstrapData, navigate, refreshLogs, refreshRecentLogs,
  refreshRules, refreshStatus, refreshSubscriptions, setState, state, subscribe,
} from './state.js?v=20261214-tide';
import { renderDashboard, updateDashboard } from './views/dashboard.js?v=20261214-tide';
import { renderLogs, updateLogs } from './views/logs.js?v=20261214-tide';
import { bindRules, renderRules, updateRules } from './views/rules.js?v=20261214-tide';
import { bindRuleStudio, renderRuleStudio } from './views/rule-studio.js?v=20261214-tide';
import { bindSystem, focusSystemPlatform, renderSystem, updateSystem } from './views/system.js?v=20261214-tide';
import {
  bindSubscriptions, canRefreshSubscriptions, handleSubscriptionBack,
  renderSubscriptions, reportSubscriptionRuleResult, updateSubscriptions,
} from './views/subscriptions.js?v=20261214-tide';

const tg = window.Telegram?.WebApp;
const root = document.querySelector('#app');
let lastRoute = { route: state.route, params: state.routeParams };
let studioOrigin = { route: 'rules', params: {}, y: 0 };
let pendingScroll = null;
const initialRuleFields = new WeakMap();

// Target pickers can edit fields without dispatching input events. Compare the
// actual draft, excluding temporary search inputs and preview-only test text.
function ruleFields(form) {
  return JSON.stringify(Array.from(form.querySelectorAll('.studio-main [name], [data-field]'),
    (field) => field.type === 'checkbox' ? field.checked : field.value));
}

function leaveStudio(leave) {
  const form = root.querySelector('#rule-form');
  if (!form || form.matches('[aria-busy="true"], [data-confirming]')) return;
  if (initialRuleFields.get(form) === ruleFields(form)) {
    leave();
    return;
  }
  const prompt = '规则有未保存的修改，确定放弃并离开吗？';
  const finish = (confirmed) => {
    delete form.dataset.confirming;
    if (confirmed && form.isConnected && !form.matches('[aria-busy="true"]')) leave();
  };
  if (tg?.showConfirm) {
    form.dataset.confirming = 'true';
    try {
      tg.showConfirm(prompt, finish);
      return;
    } catch { /* Older Telegram clients do not implement showConfirm. */ }
  }
  finish(window.confirm(prompt));
}

function returnFromStudio(saved, notice) {
  const { route, params, y } = studioOrigin;
  if (saved && notice && route === 'rules') setState({ rulesNotice: notice });
  if (saved && route === 'subscriptions') reportSubscriptionRuleResult(saved, notice);
  pendingScroll = { route, y };
  navigate(route, params);
  if (saved && route === 'dashboard') updateNotice(root.querySelector('#dashboard-rule-notice'), notice);
}

function goBack() {
  if (state.loading || closeThemePicker(true)) return;
  const systemDialog = root.querySelector('.system-dialog[open]');
  if (systemDialog) {
    systemDialog.querySelector('[data-dialog-cancel]').click();
    return;
  }
  if (state.route === 'subscriptions' && handleSubscriptionBack(root)) return;
  if (state.route === 'studio') leaveStudio(() => returnFromStudio());
  else navigate('dashboard');
}

function initTelegramShell() {
  if (!tg) return;
  tg.ready();
  tg.expand();
  tg.BackButton?.onClick(goBack);
}

const views = {
  dashboard: renderDashboard,
  rules: renderRules,
  studio: renderRuleStudio,
  logs: renderLogs,
  subscriptions: renderSubscriptions,
  system: renderSystem,
};

function render(current, patch) {
  const { route, loading } = current;
  if ('route' in patch || 'loading' in patch) {
    if ('route' in patch) {
      if (route === 'studio' && lastRoute.route !== 'studio') {
        studioOrigin = { ...lastRoute, y: window.scrollY };
      }
      lastRoute = { route, params: current.routeParams };
    }
    // Only navigation or bootstrap replaces the form and the rest of the page.
    const inner = loading
      ? '<section class="launch-screen"><h1>正在加载管理台…</h1></section>'
      : (views[route] || renderDashboard)(current);
    // The shell is replaced on navigation. Start at the last painted position,
    // including when another tab is tapped mid-animation.
    const previous = root.querySelector('.nav-slider')?.getBoundingClientRect();
    root.innerHTML = renderShell(inner, current);
    const slider = root.querySelector('.nav-slider');
    if (previous?.width && slider?.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const next = slider.getBoundingClientRect();
      if (next.width && (previous.x !== next.x || previous.y !== next.y)) {
        slider.animate([
          { transform: `translate(${previous.x - next.x}px, ${previous.y - next.y}px)` },
          { transform: 'translate(0, 0)' },
        ], { duration: 340, easing: 'cubic-bezier(.22, .88, .3, 1.07)' });
      }
    }
    if (route === 'dashboard') tg?.BackButton?.hide();
    else tg?.BackButton?.show();
    if (loading) return;
    const entered = 'route' in patch;
    mountPage(route, current, entered);
    if (entered) {
      // The rule grid and RSS list need to exist before restoring scrollY.
      window.scrollTo(0, pendingScroll?.route === route ? pendingScroll.y : 0);
      pendingScroll = null;
      if (route === 'system') focusSystemPlatform(root, current.routeParams.platform);
    }
    return;
  }
  if (loading) return;
  if (route === 'dashboard') updateDashboard(root, current, patch);
  if (route === 'rules') updateRules(root, current, patch);
  if (route === 'logs' && ('logs' in patch || 'logsLoading' in patch)) updateLogs(root, current);
  if (route === 'system' && ('status' in patch || 'statusError' in patch)) updateSystem(root, current);
  if (route === 'subscriptions' && Object.keys(patch).some((key) => key.startsWith('rss'))) {
    updateSubscriptions(root, current, patch);
  }
}

function mountPage(route, current, entered) {
  if (route === 'dashboard') {
    updateDashboard(root, current);
    if (entered) {
      refreshStatus();
      refreshRecentLogs();
    }
  } else if (route === 'rules') {
    bindRules(root);
    updateRules(root, current);
    refreshRules();
  } else if (route === 'studio') {
    bindRuleStudio(root, navigate, returnFromStudio);
    const form = root.querySelector('#rule-form');
    initialRuleFields.set(form, ruleFields(form));
  } else if (route === 'logs') {
    refreshLogs(current.routeParams.status);
  } else if (route === 'subscriptions') {
    bindSubscriptions(root, navigate);
  } else if (route === 'system') {
    bindSystem(root);
    updateSystem(root, current);
    if (entered) refreshStatus();
  }
}

async function togglePause(button) {
  if (state.pauseBusy || !state.status) return;
  const restoreFocus = document.activeElement === button;
  const paused = !state.status.forwarding_paused;
  setState({ pauseBusy: true, pauseNotice: null });
  try {
    const result = await api.pause(paused);
    applyPauseStatus(result.paused);
    setState({ pauseNotice: { text: result.paused ? '已暂停转发。' : '已恢复转发。' } });
    tg?.HapticFeedback?.notificationOccurred?.('success');
  } catch (error) {
    setState({ pauseNotice: { text: `操作失败：${error.message}`, error: true } });
    tg?.HapticFeedback?.notificationOccurred?.('error');
  } finally {
    setState({ pauseBusy: false });
    if (restoreFocus && button.isConnected && document.activeElement === document.body) {
      button.focus({ preventScroll: true });
    }
  }
}

root.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  const { route, action, status, platform } = button.dataset;
  if (route) {
    if (route === state.route && button.matches('.nav-item')) return;
    if (state.route === 'subscriptions' && root.querySelector('#rss-editor-slot[open]')) {
      handleSubscriptionBack(root);
      return;
    }
    const params = route === 'logs' ? { status } : route === 'system' ? { platform } : {};
    if (state.route === 'studio') leaveStudio(() => navigate(route, params));
    else navigate(route, params);
  } else if (!state.loading) {
    if (action === 'studio-back') goBack();
    if (action === 'pause') togglePause(button);
    if (action === 'logs-filter' || action === 'logs-refresh') refreshLogs(status);
  }
});

subscribe(render);
initTelegramShell();
initTheme(tg);
bootstrapData();
setInterval(() => {
  if (state.loading) return;
  if (state.route === 'subscriptions' && canRefreshSubscriptions(root)) refreshSubscriptions();
  if (state.route === 'dashboard' || state.route === 'system') refreshStatus();
  if (state.route === 'dashboard') refreshRecentLogs();
}, 15000);
