import { initTheme } from './themes.js?v=20261213-v090';
import { api } from './api.js?v=20261213-v090';
import { renderShell } from './components.js?v=20261213-v090';
import {
  applyPauseStatus, bootstrapData, navigate, refreshLogs, refreshRecentLogs,
  refreshRules, refreshStatus, refreshSubscriptions, setState, state, subscribe,
} from './state.js?v=20261213-v090';
import { renderDashboard, updateDashboard } from './views/dashboard.js?v=20261213-v090';
import { renderLogs, updateLogs } from './views/logs.js?v=20261213-v090';
import { bindRules, renderRules, updateRules } from './views/rules.js?v=20261213-v090';
import { bindRuleStudio, renderRuleStudio } from './views/rule-studio.js?v=20261213-v090';
import { bindSystem, renderSystem, updateSystem } from './views/system.js?v=20261213-v090';
import { bindSubscriptions, canRefreshSubscriptions, renderSubscriptions, updateSubscriptions } from './views/subscriptions.js?v=20261213-v090';

const tg = window.Telegram?.WebApp;
const root = document.querySelector('#app');
let lastRoute = null;
let studioOrigin = { route: 'rules', params: {}, y: 0 };
let pendingScroll = null;

function returnFromStudio(saved, notice) {
  const { route, params, y } = studioOrigin;
  if (saved && notice && route === 'rules') setState({ rulesNotice: notice });
  pendingScroll = { route, y };
  navigate(route, params);
}

function initTelegramShell() {
  if (!tg) return;
  tg.ready();
  tg.expand();
  tg.BackButton?.onClick(() => {
    if (state.route === 'studio') returnFromStudio();
    else navigate('dashboard');
  });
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
      if (route === 'studio' && lastRoute && lastRoute.route !== 'studio') {
        studioOrigin = { ...lastRoute, y: window.scrollY };
      }
      lastRoute = { route, params: current.routeParams };
    }
    // Only navigation or bootstrap replaces the form and the rest of the page.
    const inner = loading
      ? '<section class="launch-screen"><h1>正在加载管理台…</h1></section>'
      : (views[route] || renderDashboard)(current);
    root.innerHTML = renderShell(inner, current);
    if ('route' in patch) {
      const y = pendingScroll?.route === route ? pendingScroll.y : 0;
      pendingScroll = null;
      window.scrollTo(0, y);
    }
    if (route === 'dashboard') tg?.BackButton?.hide();
    else tg?.BackButton?.show();
    if (loading) return;
    mountPage(route, current, 'route' in patch);
    return;
  }
  if (loading) return;
  if (route === 'dashboard') updateDashboard(root, current, patch);
  if (route === 'rules') updateRules(root, current, patch);
  if (route === 'logs' && ('logs' in patch || 'logsLoading' in patch)) updateLogs(root, current);
  if (route === 'system' && ('status' in patch || 'statusError' in patch)) updateSystem(root, current);
  if (route === 'subscriptions' && Object.keys(patch).some((key) => key.startsWith('rss'))) {
    updateSubscriptions(root, current);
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
  } else if (route === 'logs') {
    refreshLogs();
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
  const { route, action, status } = button.dataset;
  if (route) {
    if (route !== state.route || !button.matches('.nav-item')) navigate(route);
  } else if (!state.loading) {
    if (action === 'studio-back') returnFromStudio();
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
