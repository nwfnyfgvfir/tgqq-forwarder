import { api } from './api.js?v=20261203-miniapp';

export const state = {
  route: 'dashboard',
  routeParams: {},
  me: null,
  status: null,
  statusError: null,
  pauseBusy: false,
  pauseNotice: null,
  rules: [],
  rulesError: null,
  rulesNotice: null,
  recentLogs: null,
  recentLogsError: null,
  logs: [],
  logsFilter: '',
  logsLoading: false,
  logsError: null,
  options: null,
  dialogs: [],
  qqTargets: [],
  rssSubscriptions: [],
  rssStatus: null,
  rssLoading: false,
  rssSubscriptionsError: null,
  rssStatusError: null,
  loading: false,
  error: null,
};

const listeners = new Set();

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setState(patch) {
  Object.assign(state, patch);
  listeners.forEach((listener) => listener(state, patch));
}

export async function bootstrapData() {
  setState({ loading: true, error: null });
  const rssRefresh = refreshSubscriptions();
  const recentRefresh = refreshRecentLogs();
  try {
    const [me, status, rules, options, qqTargets] = await Promise.all([
      api.me(),
      api.status(),
      api.rules(),
      api.options(),
      api.qqTargets(),
    ]);
    setState({ me, status, rules, options, qqTargets, loading: false });
  } catch (error) {
    setState({ error, loading: false });
  }
  await Promise.all([rssRefresh, recentRefresh]);
}

let subscriptionsRefresh = null;

export function refreshSubscriptions() {
  if (subscriptionsRefresh) return subscriptionsRefresh;
  setState({ rssLoading: true });
  subscriptionsRefresh = (async () => {
    const [subscriptions, status] = await Promise.allSettled([api.rssSubscriptions(), api.rssStatus()]);
    const patch = {
      rssLoading: false,
      rssSubscriptionsError: subscriptions.status === 'rejected' ? subscriptions.reason : null,
      rssStatusError: status.status === 'rejected' ? status.reason : null,
    };
    if (subscriptions.status === 'fulfilled') patch.rssSubscriptions = subscriptions.value;
    if (status.status === 'fulfilled') patch.rssStatus = status.value;
    setState(patch);
    return subscriptions.status === 'fulfilled' ? subscriptions.value : null;
  })().finally(() => { subscriptionsRefresh = null; });
  return subscriptionsRefresh;
}

let statusRequest = 0;

export async function refreshStatus() {
  const request = ++statusRequest;
  try {
    const status = await api.status();
    if (request === statusRequest) setState({ status, statusError: null });
    return status;
  } catch (error) {
    if (request === statusRequest) setState({ statusError: error });
    return null;
  }
}

export function applyPauseStatus(paused) {
  // Discard any status request that started before the pause change completed.
  statusRequest += 1;
  setState({ status: { ...state.status, forwarding_paused: paused }, statusError: null });
}

let rulesRequest = 0;

export async function refreshRules() {
  const request = ++rulesRequest;
  try {
    const rules = await api.rules();
    if (request === rulesRequest) setState({ rules, rulesError: null });
  } catch (error) {
    if (request === rulesRequest) setState({ rulesError: error });
  }
}

export function applyRuleChange(id, rule = null) {
  rulesRequest += 1;
  const rules = state.rules.filter((item) => item.id !== id);
  if (rule) {
    rules.push(rule);
    rules.sort((left, right) => right.priority - left.priority || left.id - right.id);
  }
  setState({ rules });
}

let recentLogsRefresh = null;

export function refreshRecentLogs() {
  if (recentLogsRefresh) return recentLogsRefresh;
  recentLogsRefresh = api.logs('', 30).then(
    (recentLogs) => setState({ recentLogs, recentLogsError: null }),
    (error) => setState({ recentLogsError: error }),
  ).finally(() => { recentLogsRefresh = null; });
  return recentLogsRefresh;
}

let logsRequest = 0;

export async function refreshLogs(statusFilter = state.logsFilter) {
  const request = ++logsRequest;
  const logs = statusFilter === state.logsFilter ? state.logs : [];
  setState({ logs, logsFilter: statusFilter, logsLoading: true, logsError: null });
  try {
    const results = await api.logs(statusFilter, 50);
    if (request === logsRequest) setState({ logs: results, logsLoading: false });
  } catch (error) {
    if (request === logsRequest) setState({ logsLoading: false, logsError: error });
  }
}

export function navigate(route, routeParams = {}) {
  setState({ route, routeParams, error: null });
}
