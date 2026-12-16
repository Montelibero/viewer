import { getHorizonURL, setPageTitle, shorten } from '../common.js';
import {
  addOperation,
  createYearStats,
  deriveYearStats,
  formatAmount,
  yearBounds
} from '../account-year-stats-core.mjs';

let currentSession = null;

function stopSession(session) {
  if (!session || !session.active) return;
  session.active = false;
  session.controller.abort();
  if (session.interval) clearInterval(session.interval);
}

export function cleanup() {
  stopSession(currentSession);
  currentSession = null;
}

export async function init(params, i18n, context = {}) {
  const { t } = i18n;
  const [accountId, year] = params;
  const { startTime, endTime } = yearBounds(year);

  stopSession(currentSession);
  const session = {
    active: true,
    controller: new AbortController(),
    interval: null,
  };
  currentSession = session;
  const { signal } = session.controller;
  const onExternalAbort = () => stopSession(session);
  if (context.signal) {
    if (context.signal.aborted) onExternalAbort();
    else context.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const isActive = () => session.active && !signal.aborted;

  const idEl = document.getElementById('account-id');
  const titleEl = document.getElementById('year-stats-title');
  const backLink = document.getElementById('back-link');
  const loadingMsgEl = document.getElementById('loading-message');
  const loadingStatusEl = document.getElementById('loading-status');
  const loadingContainer = document.getElementById('loading-container');

  if (idEl) idEl.textContent = accountId;
  if (titleEl) titleEl.textContent = t('title', { year });
  if (backLink) backLink.href = `/account/${encodeURIComponent(accountId)}`;
  setPageTitle(t('page-title', { year }));

  const stats = createYearStats(year, accountId);
  const startedAt = Date.now();
  const updateProgress = () => {
    if (!isActive()) return;
    const elapsed = Date.now() - startedAt;
    let key = 'loading-start';
    if (elapsed > 30000 || stats.total > 5000) key = 'loading-giant';
    else if (elapsed > 15000 || stats.total > 1000) key = 'loading-slow';
    else if (elapsed > 5000 || stats.total > 200) key = 'loading-many';
    if (loadingMsgEl) loadingMsgEl.textContent = t(key);
    if (loadingStatusEl) {
      loadingStatusEl.textContent = t('loading-status', {
        count: stats.total.toLocaleString(i18n.lang()),
      });
    }
  };

  updateProgress();
  session.interval = setInterval(updateProgress, 1000);

  try {
    await fetchOperations({ accountId, startTime, endTime, stats, signal, isActive, onProgress: updateProgress });
    if (isActive()) renderStats(stats, i18n);
  } catch (error) {
    if (isActive()) {
      console.error(error);
      if (loadingMsgEl) loadingMsgEl.textContent = t('error-fetch');
      if (loadingStatusEl) loadingStatusEl.textContent = error.message;
    }
  } finally {
    if (session.interval) clearInterval(session.interval);
    if (context.signal) context.signal.removeEventListener('abort', onExternalAbort);
    if (currentSession === session) currentSession = null;
  }

  async function fetchOperations({ accountId: id, startTime: start, endTime: end, stats: target, signal: abortSignal, isActive: active, onProgress }) {
    const horizonBase = getHorizonURL();
    const url = new URL(`${horizonBase}/accounts/${encodeURIComponent(id)}/operations`);
    url.searchParams.set('limit', '200');
    url.searchParams.set('order', 'desc');
    url.searchParams.set('include_failed', 'true');
    url.searchParams.set('join', 'transactions');

    let cursor = null;
    let reachedStart = false;
    while (active() && !reachedStart) {
      if (cursor) url.searchParams.set('cursor', cursor);
      const response = await fetch(url, { signal: abortSignal });
      if (!response.ok) throw new Error(`Horizon error: ${response.status}`);
      const data = await response.json();
      if (!active()) return;
      const records = data?._embedded?.records || [];
      if (!records.length) break;

      for (const op of records) {
        if (op.created_at >= end) continue;
        if (op.created_at < start) {
          reachedStart = true;
          break;
        }
        addOperation(target, op);
      }
      onProgress();
      if (reachedStart) break;

      const nextHref = data?._links?.next?.href;
      const nextCursor = nextHref ? new URL(nextHref, horizonBase).searchParams.get('cursor') : null;
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    }
  }
}

function renderStats(stats, i18n) {
  const { t } = i18n;
  const locale = i18n.lang();
  const derived = deriveYearStats(stats);
  const loadingContainer = document.getElementById('loading-container');
  const statsContainer = document.getElementById('stats-container');
  if (loadingContainer) loadingContainer.classList.add('is-hidden');
  if (statsContainer) statsContainer.classList.remove('is-hidden');

  const count = (value) => Number(value).toLocaleString(locale);
  const setText = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  };
  const percent = (value) => new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(value / 100);
  const monthName = (key) => new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${key}-01T00:00:00Z`));
  const dateName = (key) => new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${key}T00:00:00Z`));

  setText('stat-total-ops', count(stats.total));
  setText('stat-orders', count(stats.orders));
  setText('stat-swaps', count(stats.swaps));
  setText('stat-payments', count(stats.payments));
  setText('stat-trustlines', count(stats.trustlines));
  setText('stat-data', count(stats.data));
  setText('stat-fees', formatAmount(stats.feesStroops));
  setText('stat-failed', count(stats.failed));
  setText('stat-failure-rate', percent(derived.failureRate));
  setText('stat-month', derived.busiestMonth ? monthName(derived.busiestMonth.key) : '—');
  setText('stat-day', derived.favoriteDay ? t(`day-${derived.favoriteDay.key}`) : '—');
  setText('stat-streak', derived.longestStreak ? `${count(derived.longestStreak)} ${t('unit-days')}` : '—');
  setText('stat-active-days', count(derived.activeDays));
  setText('stat-unique-counterparties', count(derived.uniqueCounterparties));
  setText('stat-busiest-date', derived.busiestDate
    ? `${dateName(derived.busiestDate.key)} · ${count(derived.busiestDate.count)}`
    : '—');
  setText('stat-offers-created', count(stats.offersCreated));
  setText('stat-offers-updated', count(stats.offersUpdated));
  setText('stat-offers-cancelled', count(stats.offersCancelled));
  setText('stat-unique-pairs', count(derived.uniqueSwapPairs));

  const feeNote = document.getElementById('fee-data-note');
  if (feeNote) {
    feeNote.classList.toggle('is-hidden', derived.feeComplete);
    feeNote.textContent = derived.feeComplete ? '' : t('fee-data-incomplete');
  }

  renderPaymentAssets(stats, t, count);
  renderSwapPair(stats, t, count);
  renderCounterparties(stats, t, count);
  renderFlows(stats, t);
  renderOperationTypes(stats, t, count);
  renderMonthlyActivity(stats, t, count, monthName);
}

function emptyMessage(element, t) {
  element.replaceChildren();
  const message = document.createElement('p');
  message.className = 'has-text-grey has-text-centered';
  message.textContent = t('no-data');
  element.appendChild(message);
}

function assetLabel(asset) {
  return asset.issuer ? `${asset.code} · ${shorten(asset.issuer)}` : asset.code;
}

function renderPaymentAssets(stats, t, count) {
  const container = document.getElementById('top-payments-list');
  if (!container) return;
  const records = [...stats.paymentAssets.values()]
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, 3);
  if (!records.length) return emptyMessage(container, t);
  container.replaceChildren();
  for (const record of records) {
    const row = document.createElement('div');
    row.className = 'is-flex is-justify-content-space-between is-align-items-center mb-2';
    const asset = document.createElement('span');
    asset.className = 'tag is-info is-light';
    asset.textContent = assetLabel(record);
    if (record.issuer) asset.title = record.issuer;
    const value = document.createElement('span');
    value.className = 'is-size-7 has-text-right';
    value.textContent = `${count(record.count)} · ${formatAmount(record.amount)}`;
    row.append(asset, value);
    container.appendChild(row);
  }
}

function renderSwapPair(stats, t, count) {
  const container = document.getElementById('top-swaps-list');
  if (!container) return;
  const record = [...stats.swapPairs.values()]
    .sort((a, b) => b.count - a.count || a.source.key.localeCompare(b.source.key))[0];
  if (!record) return emptyMessage(container, t);
  container.replaceChildren();
  const pair = document.createElement('p');
  pair.className = 'title is-6 mb-1';
  pair.textContent = `${assetLabel(record.source)} → ${assetLabel(record.destination)}`;
  const operations = document.createElement('p');
  operations.className = 'subtitle is-6';
  operations.textContent = t('operations-count', { count: count(record.count) });
  container.append(pair, operations);
}

function renderCounterparties(stats, t, count) {
  const container = document.getElementById('top-counterparties-list');
  if (!container) return;
  const records = [...stats.counterparties.values()]
    .sort((a, b) => b.total - a.total || a.id.localeCompare(b.id))
    .slice(0, 5);
  if (!records.length) return emptyMessage(container, t);
  container.replaceChildren();
  for (const record of records) {
    const row = document.createElement('div');
    row.className = 'mb-2';
    const validAccount = /^G[A-Z2-7]{55}$/.test(record.id) || /^M[A-Z2-7]{68}$/.test(record.id);
    const label = validAccount ? document.createElement('a') : document.createElement('span');
    if (validAccount) label.href = `/account/${encodeURIComponent(record.id)}`;
    label.className = 'is-mono';
    label.textContent = shorten(record.id);
    label.title = record.id;
    const details = document.createElement('span');
    details.className = 'is-size-7 has-text-grey ml-2';
    details.textContent = t('counterparty-directions', {
      incoming: count(record.incoming),
      outgoing: count(record.outgoing),
    });
    row.append(label, details);
    container.appendChild(row);
  }
}

function signedAmount(value) {
  return value > 0n ? `+${formatAmount(value)}` : formatAmount(value);
}

function renderFlows(stats, t) {
  const body = document.getElementById('flow-assets-body');
  if (!body) return;
  const records = [...stats.flowAssets.values()]
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  body.replaceChildren();
  if (!records.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.className = 'has-text-grey has-text-centered';
    cell.textContent = t('no-data');
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }
  for (const record of records) {
    const row = document.createElement('tr');
    const values = [
      assetLabel(record),
      formatAmount(record.received),
      formatAmount(record.sent),
      signedAmount(record.net),
      String(record.count),
    ];
    values.forEach((value, index) => {
      const cell = document.createElement('td');
      cell.textContent = value;
      if (index > 0) cell.className = 'has-text-right is-mono';
      if (index === 3) cell.classList.add(record.net > 0n ? 'has-text-success' : record.net < 0n ? 'has-text-danger' : 'has-text-grey');
      row.appendChild(cell);
    });
    body.appendChild(row);
  }
}

function renderOperationTypes(stats, t, count) {
  const container = document.getElementById('operation-types-list');
  if (!container) return;
  const records = [...stats.operationTypes.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5);
  if (!records.length) return emptyMessage(container, t);
  container.replaceChildren();
  for (const [type, operations] of records) {
    const row = document.createElement('div');
    row.className = 'is-flex is-justify-content-space-between mb-2';
    const label = document.createElement('span');
    label.textContent = t(type, type);
    const value = document.createElement('strong');
    value.textContent = count(operations);
    row.append(label, value);
    container.appendChild(row);
  }
}

function renderMonthlyActivity(stats, t, count, monthName) {
  const container = document.getElementById('month-activity');
  if (!container) return;
  container.replaceChildren();
  const maximum = Math.max(1, ...stats.months.values());
  for (const [month, operations] of stats.months) {
    const localizedMonth = monthName(month);
    const row = document.createElement('div');
    row.className = 'is-flex is-align-items-center mb-2';
    const label = document.createElement('span');
    label.className = 'is-size-7 mr-3';
    label.style.minWidth = '9rem';
    label.textContent = localizedMonth;
    const progress = document.createElement('progress');
    progress.className = 'progress is-small is-info mb-0';
    progress.max = maximum;
    progress.value = operations;
    progress.setAttribute('aria-label', t('month-operation-count', {
      month: localizedMonth,
      count: count(operations),
    }));
    const value = document.createElement('span');
    value.className = 'is-size-7 has-text-right ml-3';
    value.style.minWidth = '4rem';
    value.textContent = count(operations);
    row.append(label, progress, value);
    container.appendChild(row);
  }
}
