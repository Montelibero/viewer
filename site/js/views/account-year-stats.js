import { getHorizonURL, setPageTitle, shorten } from '../common.js';
import {
  createYearReport,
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
  document.getElementById('year-theme').onclick = () => {
    const html = document.documentElement;
    const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    html.dataset.theme = dark ? 'light' : 'dark';
  };

  if (idEl) idEl.textContent = accountId;
  if (titleEl) titleEl.textContent = t('title', { year });
  if (backLink) backLink.href = `/account/${encodeURIComponent(accountId)}`;
  setPageTitle(t('page-title', { year }));

  const report = createYearReport(year, accountId);
  const stats = report.all;
  const snapshot = year === '2026' ? loadBenchmark(signal) : null;
  let benchmark;
  let comparable = report;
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
    await fetchOperations({ accountId, startTime, endTime, signal, isActive, onProgress: updateProgress });
    if (isActive()) {
      mountReport(report, i18n);
      if (benchmark) renderBenchmark(benchmark, comparable, i18n);
    }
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

  async function fetchOperations({ accountId: id, startTime: start, endTime: end, signal: abortSignal, isActive: active, onProgress }) {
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


      // Horizon returns newest first. Only build a second report if the
      // account has activity after the snapshot, using the same pages.
      if (!cursor && snapshot) {
        benchmark = await snapshot;
        if (benchmark && records[0]?.created_at > benchmark.through) {
          comparable = createYearReport(year, accountId);
        }
      }
      if (!records.length) break;
      for (const op of records) {
        if (op.created_at >= end) continue;
        if (op.created_at < start) {
          reachedStart = true;
          break;
        }
        report.add(op);
        if (comparable !== report && op.created_at <= benchmark.through) comparable.add(op);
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

function mountReport(report, i18n) {
  const { t } = i18n;
  const get = id => document.getElementById(id);
  const modes = document.querySelectorAll('[data-mode]');
  const flows = document.querySelectorAll('[data-flow]');
  const feeComplete = deriveYearStats(report.all).feeComplete;
  const senders = [...report.all.counterparties.values()].filter(person => person.incoming);
  const mutual = senders.filter(person => person.outgoing).length;
  const once = senders.filter(person => person.incoming === 1).length;
  const counts = { mutual, once, repeat: senders.length - once, 'one-way': senders.length - mutual };
  for (const [id, value] of Object.entries(counts)) get(id).textContent = value.toLocaleString(i18n.lang());

  function showFlow(direction) {
    for (const button of flows) button.setAttribute('aria-pressed', String(button.dataset.flow === direction));
    renderFlows(report.all, t, direction);
  }

  function select(mode) {
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    const stats = report[mode];
    get('mode-label').textContent = t(mode);
    get('mode-info').textContent = t(mode + '-info');
    get('people-title').textContent = t(mode + '-people');
    get('mtla').hidden = mode !== 'own' || !get('mtla-result').textContent;
    get('year-trading').hidden = mode === 'incoming';
    get('sender-details').open = mode === 'incoming';
    const cards = mode === 'incoming'
      ? [['stat-payments', stats.payments], ['senders', senders.length], ['mutual', mutual], ['once', once]]
      : [['stat-payments', stats.payments], ['stat-swaps', stats.swaps], ['stat-orders', stats.orders],
        ['stat-unique-counterparties', stats.counterparties.size]];
    get('year-cards').replaceChildren();
    for (const [key, number] of cards) {
      const card = document.createElement('div');
      const value = document.createElement('strong');
      value.textContent = number.toLocaleString(i18n.lang());
      card.append(t(key), value);
      get('year-cards').append(card);
    }
    renderStats(stats, i18n, report, mode, feeComplete);
    showFlow({ own: 'sent', incoming: 'received', all: 'balance' }[mode]);
  }

  for (const button of flows) button.onclick = () => showFlow(button.dataset.flow);
  for (const button of modes) {
    const mode = button.dataset.mode;
    button.querySelector('small').textContent = report[mode].total.toLocaleString(i18n.lang());
    button.onclick = () => select(mode);
  }
  get('year-summary').hidden = false;
  select('own');
}

function renderStats(stats, i18n, report, mode, feeComplete) {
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
  setText('stat-trustlines', count(stats.trustlines));
  setText('stat-data', count(stats.data));
  setText('stat-fees', formatAmount(report.all.feesStroops));
  setText('stat-failed', count(stats.failed));
  setText('stat-failure-rate', percent(derived.failureRate));
  setText('stat-month', derived.busiestMonth ? monthName(derived.busiestMonth.key) : '—');
  setText('stat-day', derived.favoriteDay ? t(`day-${derived.favoriteDay.key}`) : '—');
  setText('stat-streak', count(derived.longestStreak));
  setText('stat-active-days', count(derived.activeDays));
  setText('stat-busiest-date', derived.busiestDate
    ? `${dateName(derived.busiestDate.key)} · ${count(derived.busiestDate.count)}`
    : '—');
  setText('stat-offers-created', count(stats.offersCreated));
  setText('stat-offers-updated', count(stats.offersUpdated));
  setText('stat-offers-cancelled', count(stats.offersCancelled));
  setText('stat-unique-pairs', count(derived.uniqueSwapPairs));

  const feeNote = document.getElementById('fee-data-note');
  if (feeNote) {
    feeNote.classList.toggle('is-hidden', feeComplete);
    feeNote.textContent = feeComplete ? '' : t('fee-data-incomplete');
  }

  renderPaymentAssets(stats, t, count);
  renderSwapPair(stats, t, count);
  setText('daily-average', derived.activeDays ? (stats.total / derived.activeDays).toLocaleString(locale, { maximumFractionDigits: 1 }) : '—');
  renderCounterparties(stats, t, count, mode);
  renderCalendar(stats, t, dateName);
  renderOperationTypes(stats, t, count);
  renderMonthlyActivity(stats, t, count, monthName, report, locale);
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

function renderCounterparties(stats, t, count, mode) {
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
    if (mode !== 'all') details.textContent = count(record.total);
    row.className = 'year-rank';
    row.append(label, details);
    addBar(row, record.total, records[0].total);
    container.appendChild(row);
  }
}

function signedAmount(value) {
  return value > 0n ? `+${formatAmount(value)}` : formatAmount(value);
}

function renderFlows(stats, t, direction) {
  const balance = direction === 'balance';
  const keys = balance ? ['flow-asset', 'flow-sent', 'flow-received', 'flow-net', 'flow-count']
    : ['flow-asset', 'flow-' + direction, 'flow-count', 'average'];
  const head = document.getElementById('flow-head');
  head.replaceChildren();
  for (const key of keys) {
    const th = document.createElement('th');
    th.textContent = t(key);
    head.append(th);
  }
  const frequency = row => balance ? row.count : row[direction + 'Count'] || 0;
  const body = document.getElementById('flow-assets-body');
  if (!body) return;
  const records = [...stats.flowAssets.values()].filter(frequency)
    .sort((a, b) => frequency(b) - frequency(a) || a.key.localeCompare(b.key));
  body.replaceChildren();
  if (!records.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = keys.length;
    cell.className = 'has-text-grey has-text-centered';
    cell.textContent = t('no-data');
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }
  for (const record of records) {
    const row = document.createElement('tr');
    const n = BigInt(frequency(record));
    const values = balance
      ? [assetLabel(record), formatAmount(record.sent), formatAmount(record.received), signedAmount(record.net), String(n)]
      : [assetLabel(record), formatAmount(record[direction]), String(n), formatAmount((record[direction] + n / 2n) / n)];
    values.forEach((value, index) => {
      const cell = document.createElement('td');
      cell.textContent = value;
      if (index > 0) cell.className = 'has-text-right is-mono';
      if (balance && index === 3) cell.classList.add(record.net > 0n ? 'has-text-success' : record.net < 0n ? 'has-text-danger' : 'has-text-grey');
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
    row.classList.add('is-flex-wrap-wrap');
    addBar(row, operations, stats.total);
    container.appendChild(row);
  }
}

function addBar(row, value, max) {
  const bar = document.createElement('progress');
  bar.value = value;
  bar.max = max;
  row.append(bar);
}

function renderMonthlyActivity(stats, t, count, monthName, report, locale) {
  const container = document.getElementById('month-activity');
  const info = document.getElementById('month-info');
  const short = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
  info.textContent = t('month-hint');
  container.replaceChildren();
  const max = Math.max(1, ...stats.months.values());
  for (const [month, n] of stats.months) {
    const button = document.createElement('button');
    const bar = document.createElement('i');
    bar.style.height = 100 * n / max + '%';
    button.title = t('month-operation-count', { month: monthName(month), count: count(n) });
    button.append(count(n), bar, short.format(new Date(month + '-01T00:00:00Z')));
    button.onclick = () => {
      info.textContent = [monthName(month), ...['own', 'incoming', 'all'].map(key =>
        t(key) + ' ' + count(report[key].months.get(month)))].join(' · ');
    };
    container.append(button);
  }
}

function renderCalendar(stats, t, dateName) {
  const grid = document.getElementById('year-days');
  const info = document.getElementById('day-info');
  const start = Date.UTC(+stats.year, 0, 1);
  const end = Math.min(Date.UTC(+stats.year + 1, 0, 1), Date.now() + 1);
  grid.replaceChildren();
  info.textContent = t('calendar-hint');
  for (let time = start; time < end; time += 86400000) {
    const date = new Date(time);
    const key = date.toISOString().slice(0, 10);
    const n = stats.dates.get(key) || 0;
    const cell = document.createElement('button');
    if (time === start) cell.style.gridRowStart = (date.getUTCDay() + 6) % 7 + 1;
    cell.title = dateName(key) + ' · ' + t('operations-count', { count: n });
    cell.setAttribute('aria-label', cell.title);
    cell.style.setProperty('--heat', n ? Math.min(1, .24 + Math.log2(n) * .2) : 0);
    cell.onclick = cell.onmouseenter = cell.onfocus = () => { info.textContent = cell.title; };
    grid.append(cell);
  }
}

async function loadBenchmark(signal) {
  try {
    const url = new URL('../../data/mtla-benchmark-2026.json', import.meta.url);
    const response = await fetch(url, { signal });
    if (!response.ok) return null;
    const data = await response.json();
    const valid = data.signers.every(row => ['tx', 'days', 'recipients', 'mutual', 'streak']
      .every(key => Number.isSafeInteger(row[key]) && row[key] >= 0));
    if (valid && data.signers.length > 1 && Number.isFinite(Date.parse(data.through))) return data;
  } catch (error) {
    if (!signal.aborted) console.warn('MTLA snapshot unavailable', error);
  }
  return null;
}

function renderBenchmark(snapshot, { own, incoming }, { t, lang }) {
  const get = id => document.getElementById('mtla-' + id);
  const peers = snapshot.signers.filter(row => row.key !== own.accountId);
  if (!peers.length || own.transactionsWithoutHash) return;
  const derived = deriveYearStats(own);
  const values = {
    tx: own.transactionsSeen.size,
    days: derived.activeDays,
    recipients: own.counterparties.size,
    mutual: [...own.counterparties.keys()].filter(id => incoming.counterparties.has(id)).length,
    streak: derived.longestStreak,
  };
  const locale = lang();
  const format = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  for (const [key, value] of Object.entries(values)) {
    const sorted = peers.map(row => row[key]).sort((a, b) => a - b);
    const n = sorted.length;
    const ahead = sorted.filter(other => other < value).length;
    const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
    const percent = format.format(ahead / n);
    const caption = t('mtla-values', {
      value: value.toLocaleString(locale), median: median.toLocaleString(locale),
    });
    if (key === 'tx') {
      get('percent').textContent = percent;
      get('result').textContent = t('mtla-result', { ahead, total: n });
      get('count').textContent = caption;
      for (let i = 0; i < n; i++) {
        const dot = document.createElement('span');
        if (i < ahead) dot.className = 'has-background-primary';
        get('dots').append(dot);
      }
    } else {
      const metric = document.createElement('div');
      const label = document.createElement('b');
      label.textContent = t('mtla-' + key);
      const rank = document.createElement('strong');
      rank.textContent = percent;
      const bar = document.createElement('progress');
      bar.className = 'progress is-primary is-small';
      bar.max = n;
      bar.value = ahead;
      bar.setAttribute('aria-label', label.textContent);
      const details = document.createElement('small');
      details.textContent = caption;
      metric.append(label, rank, bar, details);
      get('metrics').append(metric);
    }
    if (ahead === n) {
      const badge = document.createElement('span');
      badge.className = 'tag is-primary is-light';
      badge.textContent = '🏆 ' + t('mtla-record', { metric: t('mtla-' + key) });
      get('awards').hidden = false;
      get('awards').append(badge);
    }
  }
  get('period').textContent = t('mtla-period', {
    date: new Date(snapshot.through).toLocaleString(locale, { timeZone: 'UTC' }),
  });
  document.getElementById('mtla').hidden = false;
}
