import { getHorizonURL, shorten } from '../common.js';
import { mountPairBar } from '../pair-bar.js';

const horizonBase = getHorizonURL();

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTH = 30.44 * DAY; // average month, used only to pick tick units
const YEAR = 365.25 * DAY;
const PAGE_SIZE = 200;
const MAX_PAGES = 300; // safety cap for one Horizon range
const MAX_TICKS = 8;

// Extended trades archive: Montelibero/MTLHistory publishes 15-minute Horizon trade
// aggregations as one JSON file per pair per month (data/trades/<pair>/15m/YYYY-MM.json).
// The files are baked into the image at build time and served from /data/trades/;
// GitHub and its jsDelivr mirror are runtime fallbacks, tried in that order.
const ARCHIVE_REPO_URL = 'https://github.com/Montelibero/MTLHistory';
const ARCHIVE_SOURCES = [
    { name: 'image', base: '/data/trades/' },
    { name: 'github', base: 'https://raw.githubusercontent.com/Montelibero/MTLHistory/main/data/trades/' },
    { name: 'jsdelivr', base: 'https://cdn.jsdelivr.net/gh/Montelibero/MTLHistory@main/data/trades/' },
];
const ARCHIVE_STALE_AFTER = 2 * DAY; // the archive is refreshed daily
const ARCHIVE_PARALLEL = 6; // month files fetched at once
const ARCHIVE_EMPTY_RUN = 12; // months without data that mean "the archive starts here"
const ARCHIVE_PROBE_LIMIT = 120; // how far back to look when the archive start is unknown

// Tick units for the time axis, from the finest to the coarsest.
const TICK_UNITS = [
    { ms: MINUTE, steps: [15, 30] },
    { ms: HOUR, steps: [1, 3, 6, 12] },
    { ms: DAY, steps: [1, 2, 7, 14] },
    { ms: MONTH, steps: [1, 2, 3, 6, 12] },
    { ms: YEAR, steps: [1, 2, 5, 10, 20] },
];

let alive = true;
let liveCharts = []; // created by the current view, destroyed on cleanup
let runId = 0; // generation of the latest load; shared by all visits of this view, so that
// asynchronous work started by an earlier visit (before the router called cleanup) never resumes
let visitSeq = 0; // the current visit of this view (the pair bar keeps working across its loads)

/** Stops in-flight loads and frees the charts when the router swaps the view. */
export function cleanup() {
    alive = false;
    liveCharts.forEach((chart) => chart.destroy());
    liveCharts = [];
}

export async function init(params, i18n) {
    const { t } = i18n;
    const [assetParam] = params;

    let baseCode = '';
    let baseIssuer = '';
    if (assetParam === 'XLM' || assetParam === 'native') {
        baseCode = 'XLM';
    } else {
        const idx = assetParam.lastIndexOf('-');
        if (idx > 0) {
            baseCode = assetParam.slice(0, idx);
            baseIssuer = assetParam.slice(idx + 1);
        }
    }
    const baseAsset = { code: baseCode, issuer: baseIssuer || null };

    // UI Elements are already in DOM via router
    const btnBack = document.getElementById('btn-back');
    const baseCodeDisplay = document.getElementById('base-code-display');
    const pairBar = document.getElementById('pair-bar');
    const chartsContainer = document.getElementById('charts-container');
    const errorBox = document.getElementById('error-box');
    const errorMsg = document.getElementById('error-message');
    const root = document.querySelector('.charts-view');
    const get = id => root.querySelector('#' + id);
    const tabs = root.querySelectorAll('[data-res]');
    const periods = root.querySelectorAll('[data-days]');
    let days = null;
    let visible = [];
    let startTime = null;
    const loadMoreWrapper = document.getElementById('load-more-wrapper');
    const btnLoadMore = document.getElementById('btn-load-more');
    const volumeLogToggle = document.getElementById('volume-log-toggle');
    const archiveBanner = document.getElementById('archive-banner');
    const archiveBannerText = document.getElementById('archive-banner-text');
    const archiveControls = document.getElementById('archive-controls');
    const archiveButtons = document.getElementById('archive-buttons');
    const archiveStatus = document.getElementById('archive-status');
    const archiveNote = document.getElementById('archive-note');
    const archiveNoteText = document.getElementById('archive-note-text');
    const btnLoadMonth = document.getElementById('btn-load-month');
    const btnLoadYear = document.getElementById('btn-load-year');
    const btnLoadAll = document.getElementById('btn-load-all');

    alive = true;
    runId++; // invalidates whatever a previous visit left in flight
    const visit = ++visitSeq;

    // Init UI text
    if (btnBack) btnBack.href = `/asset/${encodeURIComponent(assetParam)}`;
    if (baseCodeDisplay) baseCodeDisplay.textContent = shorten(baseCode);

    // --- State ---
    let currentCounter = null; // { code, issuer, type }
    let currentResolution = HOUR;
    let rangeFrom = null; // start (ms) of the oldest bucket shown
    let horizonRecords = []; // Horizon buckets at currentResolution, oldest first
    const archiveRecords = new Map(); // 15m bucket start (ms) -> normalized record
    const loadedMonths = new Set(); // 'YYYY-MM' already requested from the archive
    const archive = {
        pair: null, // { id, inverted } once the current pair is found in the archive
        since: null, // ms, first bucket known for the pair
        earliest: null, // ms, start of the month of `since`
        oldestLoaded: null, // ms, start of the oldest month that had data
        failed: 0, // month files that could not be loaded on the last step
        used: false, // archive data is on the chart
        sources: ARCHIVE_SOURCES.map((s) => ({ ...s, meta: null, end: -Infinity })),
    };
    let noMoreData = false; // Horizon has nothing older (pairs without an archive)
    let priceChart = null;
    let volumeChart = null;
    let countChart = null;

    const isCurrent = (run) => alive && run === runId;

    function showError(msg) {
        if (errorMsg) errorMsg.textContent = msg;
        if (errorBox) errorBox.classList.remove('is-hidden');
    }

    function clearError() {
        if (errorBox) errorBox.classList.add('is-hidden');
    }

    async function loadChartJs() {
        if (window.Chart) return;
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://cdn.jsdelivr.net/npm/chart.js';
            script.onload = resolve;
            script.onerror = reject;
            document.head.appendChild(script);
        });
    }

    // Pair selector, manual input, swap and the page tabs; the URL is kept by the bar
    mountPairBar(pairBar, {
        baseCode,
        baseIssuer,
        page: 'charts',
        t,
        onChange: (counter) => {
            if (!alive || visit !== visitSeq) return; // the user already left this view
            selectPair(counter);
        },
    });

    function highlightControls() {
      for (const button of tabs) button.setAttribute('aria-pressed', String(+button.dataset.res === currentResolution));
      for (const button of periods) button.setAttribute('aria-pressed', String(+button.dataset.days === days));
    }

    function selectRange(nextDays, resolution) {
      if (resolution !== currentResolution && !archive.pair) resetRange();
      currentResolution = resolution;
      days = nextDays;
      highlightControls();
      loadData('reload');
    }

    for (const button of tabs) {
      button.onclick = () => {
        const resolution = +button.dataset.res;
        if (resolution !== currentResolution) selectRange(days === 1 && resolution === DAY ? 7 : days, resolution);
      };
    }
    for (const button of periods) {
      button.onclick = () => {
        const size = +button.dataset.days;
        selectRange(size, size === 1 && currentResolution === DAY ? HOUR : currentResolution);
      };
    }
    get('charts-theme').onclick = () => {
      const html = document.documentElement;
      const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      html.dataset.theme = dark ? 'light' : 'dark';
    };
    get('show-count').onchange = event => {
      get('count-chart').parentElement.hidden = !event.target.checked;
    };
    highlightControls();

    btnLoadMore.addEventListener('click', () => loadData('more'));
    btnLoadMonth.addEventListener('click', () => loadData('month'));
    btnLoadYear.addEventListener('click', () => loadData('year'));
    btnLoadAll.addEventListener('click', () => loadData('all'));

    if (volumeLogToggle) {
        volumeLogToggle.addEventListener('change', () => {
            if (!volumeChart) return;
            applyVolumeScale();
            volumeChart.update('none');
        });
    }

    // --- Flow ---

    async function selectPair(counter) {
        currentCounter = counter;
        chartsContainer.classList.add('is-hidden');
        baseCodeDisplay.textContent = baseCode + ' / ' + counter.code;
        get('price-unit').textContent = counter.code;
        get('volume-unit').textContent = baseCode;
        resetRange();
        resetArchive();
        updateControls();
        // Reserved before the first await: a load still in flight for the previous pair is stale now
        const run = ++runId;
        await ensureArchiveMeta();
        if (!isCurrent(run)) return;
        resolveArchivePair();
        updateArchiveBanner();
        updateControls();
        loadData('reload');
    }

    /** Forgets the loaded buckets of the current pair/resolution. */
    function resetRange() {
        rangeFrom = null;
        horizonRecords = [];
        archiveRecords.clear();
        loadedMonths.clear();
        archive.oldestLoaded = null;
        archive.failed = 0;
        archive.used = false;
        noMoreData = false;
        btnLoadMore.textContent = t('load-more');
        archiveStatus.textContent = '';
        archiveStatus.classList.remove('has-text-danger');
    }

    function resetArchive() {
        archive.pair = null;
        archive.since = null;
        archive.earliest = null;
        archive.used = false;
        updateArchiveBanner();
    }

    async function loadData(action = 'reload') {
        if (!currentCounter) return;
        const run = ++runId;
        if (action !== 'reload') days = null;
        startTime = days ? Math.floor(Date.now() / currentResolution) * currentResolution - days * DAY + currentResolution : null;
        highlightControls();
        setBusy(action);
        clearError();
        try {
            await loadChartJs();
            if (!isCurrent(run)) return;
            if (archive.pair) await loadWithArchive(run, action);
            else await loadFromHorizon(run, action);
        } catch (e) {
            console.error(e);
            if (!isCurrent(run)) return;
            archiveStatus.textContent = '';
            showError(e.message || t('fetch-failed'));
        } finally {
            if (isCurrent(run)) {
                setBusy(null);
                updateControls();
            }
        }
    }

    function setBusy(action) {
        for (const button of [...tabs, ...periods]) button.disabled = action !== null;
        chartsContainer.setAttribute('aria-busy', String(action !== null));
        get('charts-loading').hidden = action === null;
        const active = { more: btnLoadMore, month: btnLoadMonth, year: btnLoadYear, all: btnLoadAll }[action] || null;
        [btnLoadMore, btnLoadMonth, btnLoadYear, btnLoadAll].forEach((b) => {
            b.classList.toggle('is-loading', b === active);
            b.disabled = action !== null;
        });
    }

    // --- Horizon only (pairs without an archive): page back 200 buckets per click ---

    async function loadFromHorizon(run, action) {
        if (startTime !== null) {
          const rows = await fetchHorizonRange(startTime, run);
          if (!isCurrent(run)) return;
          horizonRecords = rows;
          rangeFrom = startTime;
          noMoreData = false;
          btnLoadMore.textContent = t('load-more');
          render();
          return;
        }
        const params = horizonParams({ order: 'desc' });
        if (action === 'more' && rangeFrom !== null) {
            // To page backwards: end_time = timestamp_of_oldest_record
            params.set('end_time', rangeFrom);
        }
        const records = await fetchHorizon(params);
        if (!isCurrent(run)) return;

        if (action !== 'more') horizonRecords = [];
        // When paging back Horizon returns the bucket at end_time once more: keep only the older ones
        const older = action === 'more' ? records.filter((r) => parseInt(r.timestamp, 10) < rangeFrom) : records;
        noMoreData = older.length === 0;
        btnLoadMore.textContent = noMoreData ? t('no-more-data') : t('load-more');
        if (!noMoreData) {
            // Records are desc (New -> Old)
            horizonRecords = [...older.reverse(), ...horizonRecords];
            rangeFrom = parseInt(horizonRecords[0].timestamp, 10);
        }
        render();
    }

    function horizonParams(extra) {
        const params = new URLSearchParams();

        function setAssetParams(prefix, code, issuer) {
            if (code === 'XLM') {
                params.set(`${prefix}_asset_type`, 'native');
            } else {
                params.set(`${prefix}_asset_code`, code);
                params.set(`${prefix}_asset_issuer`, issuer);
                params.set(`${prefix}_asset_type`, code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12');
            }
        }

        setAssetParams('base', baseCode, baseIssuer);
        setAssetParams('counter', currentCounter.code, currentCounter.issuer);
        params.set('resolution', currentResolution);
        params.set('limit', PAGE_SIZE);
        Object.entries(extra).forEach(([key, value]) => params.set(key, value));
        return params;
    }

    async function fetchHorizon(params) {
        const url = `${horizonBase}/trade_aggregations?${params.toString()}`;
        let res;
        try {
            res = await fetch(url);
        } catch (e) {
            // A network error or a response without CORS headers (e.g. Horizon's 429)
            throw new Error(t('fetch-failed'));
        }
        if (!res.ok) throw new Error(`${t('fetch-failed')} (HTTP ${res.status})`);
        const data = await res.json();
        return data._embedded?.records || [];
    }

    // --- Horizon + archive: the time range grows backwards by months ---

    async function loadWithArchive(run, action) {
        const now = Date.now();
        // Keep the original page size on first load. Extend from the selected range.
        let from = startTime ?? Math.min(rangeFrom ?? Infinity, now - PAGE_SIZE * currentResolution);
        const thisMonth = monthStart(rangeFrom ?? from);
        if (action === 'month') from = shiftMonths(thisMonth, -1);
        else if (action === 'year') from = shiftMonths(thisMonth, -12);
        else if (action === 'all') from = archive.earliest ?? shiftMonths(thisMonth, -ARCHIVE_PROBE_LIMIT);
        if (archive.earliest !== null) from = Math.max(from, archive.earliest);

        // The archive is complete up to its last update; Horizon serves everything after it.
        const archiveEnd = archiveEndTime();
        const fresh = await fetchHorizonRange(Math.max(from, archiveEnd), run);
        if (!isCurrent(run)) return;
        horizonRecords = fresh;
        rangeFrom = from;
        archive.used = false;

        let failed = 0;
        if (from < archiveEnd) {
            const probe = action === 'all' && archive.earliest === null;
            failed = await loadArchiveMonths(run, from, archiveEnd, probe);
            if (!isCurrent(run)) return;
            archive.failed = failed;
            if (probe && archive.oldestLoaded !== null) {
                archive.earliest = archive.oldestLoaded;
                rangeFrom = archive.oldestLoaded;
            }
        }
        render();
    }

    /**
     * Horizon buckets from `fromMs` to now, ascending, paged by start_time (Horizon ignores the cursor).
     * No end_time: it must be epoch milliseconds and Horizon rejects it as soon as the adjusted
     * end is not after the start (e.g. today's incomplete day on the 1d tab).
     */
    async function fetchHorizonRange(fromMs, run) {
        const now = Date.now();
        const rows = new Map();
        let start = Math.floor(fromMs / currentResolution) * currentResolution;
        for (let page = 0; isCurrent(run) && page < MAX_PAGES && start <= now; page++) {
            const records = await fetchHorizon(horizonParams({ start_time: start, order: 'asc' }));
            records.forEach((r) => rows.set(parseInt(r.timestamp, 10), r));
            if (records.length < PAGE_SIZE) break;
            start = parseInt(records[records.length - 1].timestamp, 10) + currentResolution;
        }
        return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
    }

    async function ensureArchiveMeta() {
        // The baked copy goes stale between builds: read the live metadata then.
        const [baked, ...live] = archive.sources;
        await loadArchiveMeta(baked);
        if (!Number.isFinite(baked.end) || baked.end < Date.now() - ARCHIVE_STALE_AFTER) {
            await Promise.all(live.map(loadArchiveMeta));
        }
    }

    async function loadArchiveMeta(src) {
        if (src.meta) return;
        const { status, data } = await fetchJson(`${src.base}meta.json`);
        if (status !== 'ok' || !data?.pairs) return;
        src.meta = data;
        src.end = Date.parse(data.window?.to || '') || -Infinity;
    }

    function resolveArchivePair() {
        resetArchive();
        const meta = archive.sources.map((s) => s.meta).find(Boolean);
        if (!meta) return;
        const counter = { code: currentCounter.code, issuer: currentCounter.type === 'native' ? null : currentCounter.issuer };
        for (const [id, p] of Object.entries(meta.pairs)) {
            const b = parseArchiveAsset(p.base);
            const c = parseArchiveAsset(p.counter);
            const direct = isSameAsset(b, baseAsset) && isSameAsset(c, counter);
            const reversed = isSameAsset(c, baseAsset) && isSameAsset(b, counter);
            if (direct || reversed) {
                archive.pair = { id, inverted: reversed };
                archive.since = archiveFirstTimestamp(meta, id);
                archive.earliest = archive.since === null ? null : monthStart(archive.since);
                break;
            }
        }
    }

    function archiveEndTime() {
        return Math.max(...archive.sources.map((s) => s.end));
    }

    async function loadArchiveMonths(run, fromMs, toMs, stopOnEmptyRun) {
        const pending = monthRange(fromMs, toMs).filter((key) => !loadedMonths.has(key)).sort().reverse();
        let failed = 0;
        let emptyRun = 0;
        for (let i = 0; i < pending.length && isCurrent(run); i += ARCHIVE_PARALLEL) {
            const chunk = pending.slice(i, i + ARCHIVE_PARALLEL);
            const results = await Promise.all(chunk.map((key) => loadMonth(key, run)));
            results.forEach((result, j) => {
                if (result === 'failed') failed++; // not marked as loaded, so the next step retries it
                else loadedMonths.add(chunk[j]);
                if (result === 'loaded') {
                    emptyRun = 0;
                    const start = keyToMonth(chunk[j]);
                    if (archive.oldestLoaded === null || start < archive.oldestLoaded) archive.oldestLoaded = start;
                } else if (result === 'empty') {
                    emptyRun++;
                }
            });
            if (!isCurrent(run)) break;
            archiveStatus.classList.remove('has-text-danger');
            archiveStatus.textContent = t('archive-progress', { done: Math.min(i + chunk.length, pending.length), total: pending.length });
            if (stopOnEmptyRun && emptyRun >= ARCHIVE_EMPTY_RUN) break;
        }
        return failed;
    }

    /** @returns 'loaded' | 'empty' | 'failed' */
    async function loadMonth(key, run) {
        const start = keyToMonth(key);
        const path = `${archive.pair.id}/15m/${key}.json`;
        // A complete copy wins (normally the baked one), then the freshest source that reached
        // the month, then the sources whose depth is not known yet (their metadata is not loaded).
        const complete = archive.sources.filter((s) => s.end >= shiftMonths(start, 1));
        const partial = archive.sources.filter((s) => Number.isFinite(s.end) && s.end >= start && !complete.includes(s))
            .sort((a, b) => b.end - a.end);
        const unknown = archive.sources.filter((s) => !Number.isFinite(s.end));
        let answered = false;
        for (const src of [...complete, ...partial, ...unknown]) {
            const result = await fetchJson(src.base + path);
            if (result.status === 'error') continue; // network error: try the next source
            if (result.status === 'ok') {
                if (isCurrent(run)) addArchiveRecords(result.data);
                return result.data.length ? 'loaded' : 'empty';
            }
            // Not here. Only GitHub's own 404 proves that the month has no trades: the baked
            // copy may simply be missing (a failed or stale build).
            if (src.name === 'github') answered = true;
        }
        return answered ? 'empty' : 'failed';
    }

    function addArchiveRecords(rows) {
        const inverted = archive.pair.inverted;
        for (const r of rows) {
            const bucket = normalizeRecord(r, inverted);
            if (bucket) archiveRecords.set(bucket.t, bucket);
        }
    }

    // --- UI ---

    function updateControls() {
        const hasArchive = Boolean(archive.pair);
        archiveNote.classList.toggle('is-hidden', !archive.used);
        if (!hasArchive) {
            loadMoreWrapper.classList.remove('is-hidden');
            archiveControls.classList.add('is-hidden');
            btnLoadMore.disabled = noMoreData;
            return;
        }

        loadMoreWrapper.classList.add('is-hidden');
        archiveControls.classList.remove('is-hidden');

        // A failed month keeps the buttons around: any click retries it
        const complete = archive.failed === 0 && archive.earliest !== null && rangeFrom !== null && rangeFrom <= archive.earliest;
        archiveButtons.classList.toggle('is-hidden', complete);
        [btnLoadMonth, btnLoadYear, btnLoadAll].forEach((b) => { b.disabled = complete; });
        archiveStatus.classList.toggle('has-text-danger', !complete && archive.failed > 0);
        archiveStatus.textContent = complete
            ? t('archive-complete', { since: formatDate(archive.since) })
            : (archive.failed > 0 ? t('archive-failed', { count: archive.failed }) : '');
    }

    function updateArchiveBanner() {
        archiveBanner.classList.toggle('is-hidden', !archive.pair);
        if (!archive.pair) return;
        archiveBannerText.textContent = archive.since === null
            ? t('archive-banner')
            : t('archive-banner-since', { since: formatDate(archive.since) });
        appendRepoLink(archiveBannerText, '.');
    }

    function readPoint(point, cursor) {
      const label = get('chart-readout');
      label.textContent = point ? [
        formatBucketTime(point.t, currentResolution),
        t('price') + ' ' + formatValue(point.avg) + ' ' + currentCounter.code,
        t('volume') + ' ' + formatValue(point.base) + ' ' + baseCode,
        t('trades-count') + ' ' + formatValue(point.count)
      ].join('  ·  ') : t('no-trades');
      for (const chart of [priceChart, volumeChart, countChart]) {
        const frame = chart.canvas.parentElement;
        frame.classList.toggle('tracking', Boolean(point && cursor));
        if (point && cursor) frame.style.setProperty('--cursor', chart.scales.x.getPixelForValue(point.t) + 'px');
      }
    }

    function track(chart, event) {
      if (!visible.length || chartsContainer.getAttribute('aria-busy') === 'true') return;
      const time = chart.scales.x.getValueForPixel(event.clientX - chart.canvas.getBoundingClientRect().left);
      let low = 0;
      let high = visible.length - 1;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (visible[mid].t < time) low = mid + 1;
        else high = mid;
      }
      if (low && time - visible[low - 1].t < visible[low].t - time) low--;
      readPoint(visible[low], true);
    }

    function updateSummary() {
      const first = visible[0];
      const last = visible.at(-1);
      const delta = visible.length > 1 && first.avg > 0 ? (last.avg / first.avg - 1) * 100 : NaN;
      get('last-price').textContent = formatValue(last?.avg);
      const change = get('change');
      change.textContent = Number.isFinite(delta) ? (delta > 0 ? '+' : '') + delta.toFixed(2) + '%' : '—';
      change.className = delta > 0 ? 'has-text-success' : delta < 0 ? 'has-text-danger' : '';
      let min = Infinity;
      let max = -Infinity;
      let volume = 0;
      let count = 0;
      for (const row of visible) {
        if (Number.isFinite(row.avg)) {
          min = Math.min(min, row.avg);
          max = Math.max(max, row.avg);
        }
        volume += row.base;
        count += row.count;
      }
      get('total-volume').textContent = formatValue(volume);
      get('total-count').textContent = formatValue(count);
      get('extremes').textContent = first ? t('min') + ' ' + formatValue(min) + ' · ' + t('max') + ' ' + formatValue(max) : '';
      get('chart-dates').textContent = first ? formatDate(first.t) + ' – ' + formatDate(last.t) : '';
      readPoint(last, false);
    }

    function render() {
        // Unhide first: Chart.js measures the container when a chart is created
        chartsContainer.classList.remove('is-hidden');
        if (!priceChart) createCharts();
        let buckets;
        if (archive.pair) {
            buckets = mergeBuckets();
        } else {
            buckets = horizonRecords.map((r) => toBucket(parseInt(r.timestamp, 10), r));
        }
        // Filter after merging: cached month files can extend outside a preset.
        const cutoff = startTime ?? (archive.pair && rangeFrom !== null ? monthStart(rangeFrom) : null);
        if (cutoff !== null) buckets = buckets.filter(b => b.t >= cutoff);
        visible = buckets;
        updateSummary();
        archive.used = buckets.some((b) => b.archived);
        archiveNoteText.textContent = t('archive-note');
        if (archive.used && !archiveNoteText.querySelector('a')) appendRepoLink(archiveNoteText, '.');

        priceChart.data.datasets[0].label = `${t('price')} (${currentCounter.code})`;
        priceChart.data.datasets[0].data = buckets.filter((b) => Number.isFinite(b.avg)).map((b) => ({ x: b.t, y: b.avg }));
        // Bars thinner than a pixel are invisible: sum neighbouring buckets into wider bars
        const maxBars = Math.max(60, Math.floor((volumeChart.width || 900) / 2));
        setBarData(volumeChart, `${t('volume')} (${baseCode})`, binForBars(buckets, 'base', maxBars, currentResolution));
        setBarData(countChart, t('trades-count'), binForBars(buckets, 'count', maxBars, currentResolution));
        const padding = volumeChart.$binSize / 2;
        for (const chart of [priceChart, volumeChart, countChart]) {
          const axis = chart.options.scales.x;
          axis.min = buckets.length ? Math.min(buckets[0].t, volumeChart.data.datasets[0].data[0].x) - padding : undefined;
          axis.max = buckets.length ? buckets.at(-1).t + padding : undefined;
          axis.offset = false;
        }
        applyVolumeScale();
        priceChart.update('none');
        volumeChart.update('none');
        countChart.update('none');
        updateControls();
    }

    function setBarData(chart, label, bins) {
        const dataset = chart.data.datasets[0];
        dataset.label = label;
        dataset.data = bins.points;
        if (bins.size > currentResolution) {
            dataset.barPercentage = dataset.categoryPercentage = 1; // summed bars touch each other
        } else {
            dataset.barPercentage = 0.9;
            dataset.categoryPercentage = 0.8;
        }
        chart.$binSize = bins.size;
    }

    /** Archive buckets (15m aggregated to the current resolution) under the fresher Horizon buckets. */
    function mergeBuckets() {
        const merged = new Map();
        for (const r of horizonRecords) {
            const bucketStart = parseInt(r.timestamp, 10);
            merged.set(bucketStart, toBucket(bucketStart, r));
        }
        const records = [...archiveRecords.values()].sort((a, b) => a.t - b.t);
        for (const rec of aggregate(records, currentResolution).values()) {
            if (!merged.has(rec.t)) {
                merged.set(rec.t, { t: rec.t, avg: rec.avg, base: rec.base, count: rec.count, archived: true });
            }
        }
        return [...merged.values()].sort((a, b) => a.t - b.t);
    }

    function applyVolumeScale() {
        const isLog = volumeLogToggle && volumeLogToggle.checked;
        volumeChart.options.scales.y.type = isLog ? 'logarithmic' : 'linear';
    }

    function createCharts() {
        // Dense histories combine multiple intervals in one bar. Keep the bin total available.
        const barTooltip = () => ({
          callbacks: {
            title: items => items.length ? formatBucketRange(items[0].parsed.x, items[0].chart.$binSize, currentResolution) : '',
            label: ctx => ctx.dataset.label + ' · ' + formatValue(ctx.parsed.y)
          }
        });
        const yTicks = () => ({ callback: formatAxisValue, maxTicksLimit: 5 });
        const yAxis = () => ({ ticks: yTicks(), afterFit: axis => { axis.width = 72; } });
        const linearAxis = () => ({ type: 'linear', display: false });
        const timeAxis = () => ({
            type: 'linear',
            afterBuildTicks: (scale) => {
                const { ticks, unit, step } = buildTimeTicks(scale.min, scale.max);
                scale._tickUnit = unit;
                scale._tickStep = step;
                scale.ticks = ticks.map((value) => ({ value }));
            },
            ticks: {
                maxRotation: 0,
                autoSkipPadding: 12,
                callback(value, index, ticks) { return formatTick(value, index, ticks, this._tickUnit, this._tickStep); },
            },
        });
        const common = { responsive: true, maintainAspectRatio: false, normalized: true, parsing: false };

        priceChart = new Chart(document.getElementById('price-chart'), {
            type: 'line',
            data: {
                datasets: [{
                    data: [],
                    borderColor: 'rgb(75, 192, 192)',
                    borderWidth: 1.5,
                    tension: 0.1,
                    pointRadius: 1.5,
                }],
            },
            options: {
                ...common,
                interaction: { intersect: false, mode: 'index' },
                plugins: { decimation: { enabled: true, algorithm: 'min-max' }, tooltip: { enabled: false }, legend: { display: false } },
                scales: { x: timeAxis(), y: yAxis() },
            },
        });

        volumeChart = new Chart(document.getElementById('volume-chart'), {
            type: 'bar',
            data: {
                datasets: [{
                    data: [],
                    backgroundColor: 'rgba(54, 162, 235, 0.5)',
                    borderWidth: 0,
                }],
            },
            options: {
                ...common,
                plugins: { tooltip: barTooltip(), legend: { display: false } },
                scales: { x: linearAxis(), y: yAxis() },
            },
        });

        countChart = new Chart(document.getElementById('count-chart'), {
            type: 'bar',
            data: {
                datasets: [{
                    data: [],
                    backgroundColor: 'rgba(143, 109, 221, 0.65)',
                    borderWidth: 0,
                }],
            },
            options: {
                ...common,
                plugins: { tooltip: barTooltip(), legend: { display: false } },
                scales: { x: timeAxis(), y: yAxis() },
            },
        });
        liveCharts = [priceChart, volumeChart, countChart];
        for (const chart of liveCharts) {
          chart.canvas.onpointermove = chart.canvas.onpointerdown = event => track(chart, event);
          chart.canvas.onpointerleave = () => readPoint(visible.at(-1), false);
        }
    }

    function appendRepoLink(parent, suffix) {
        parent.append(' ');
        const link = document.createElement('a');
        link.href = ARCHIVE_REPO_URL;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'Montelibero/MTLHistory';
        parent.append(link, suffix);
    }

    function formatDate(ms) {
        // A day is included so that Russian gets the genitive («с 2 января 2023», not «с январь 2023»)
        return new Intl.DateTimeFormat(i18n.lang(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
            .format(new Date(ms)).replace(/\s*г\.$/, '');
    }
}

// --- Pure helpers ---

/** @returns {{status: 'ok'|'missing'|'error', data?: any}} `missing` also covers the SPA shell served with 200. */
async function fetchJson(url) {
    let res;
    try {
        res = await fetch(url, { cache: 'no-cache' });
    } catch (e) {
        return { status: 'error' };
    }
    if (!res.ok) return { status: 'missing' };
    const text = (await res.text()).trimStart();
    if (!text.startsWith('[') && !text.startsWith('{')) return { status: 'missing' };
    try {
        return { status: 'ok', data: JSON.parse(text) };
    } catch (e) {
        return { status: 'missing' };
    }
}

function parseArchiveAsset(str) {
    if (!str || str === 'native') return { code: 'XLM', issuer: null };
    const [code, issuer] = str.split(':');
    return { code, issuer: issuer || null };
}

function isSameAsset(a, b) {
    return a.code === b.code && (a.issuer || null) === (b.issuer || null);
}

function archiveFirstTimestamp(meta, id) {
    const stamps = [];
    const collect = (section) => {
        const ts = Date.parse(section?.pairs?.[id]?.first_timestamp || '');
        if (Number.isFinite(ts)) stamps.push(ts);
    };
    collect(meta.backfill);
    Object.values(meta.imports || {}).forEach(collect);
    return stamps.length ? Math.min(...stamps) : null;
}

/** Horizon trade aggregation record -> {t, open, high, low, close, avg, base, counter, count}; inverts a reversed pair. */
function normalizeRecord(r, inverted) {
    const t = parseInt(r.timestamp, 10);
    if (!Number.isFinite(t)) return null;
    const open = parseFloat(r.open);
    const high = parseFloat(r.high);
    const low = parseFloat(r.low);
    const close = parseFloat(r.close);
    const base = parseFloat(r.base_volume);
    const counter = parseFloat(r.counter_volume);
    const count = parseInt(r.trade_count, 10);
    if ([open, high, low, close, base, counter, count].some((v) => !Number.isFinite(v))) return null;
    if (!inverted) return { t, open, high, low, close, base, counter, count };
    const inverse = (v) => (v > 0 ? 1 / v : 0);
    return { t, open: inverse(open), high: inverse(low), low: inverse(high), close: inverse(close), base: counter, counter: base, count };
}

/**
 * Folds 15m buckets into `resolution` buckets exactly like Horizon does:
 * open/close of the first/last bucket, max high, min low, summed volumes and count,
 * avg = counter_volume / base_volume.
 */
function aggregate(records, resolution) {
    const buckets = new Map();
    for (const r of records) {
        const t = r.t - (r.t % resolution);
        let b = buckets.get(t);
        if (!b) {
            b = { t, open: r.open, close: r.close, high: r.high, low: r.low, base: 0, counter: 0, count: 0 };
            buckets.set(t, b);
        }
        b.close = r.close;
        if (r.high > b.high) b.high = r.high;
        if (r.low < b.low) b.low = r.low;
        b.base += r.base;
        b.counter += r.counter;
        b.count += r.count;
    }
    for (const b of buckets.values()) {
        // Horizon prints avg with 7 decimal places
        b.avg = b.base > 0 ? Math.round((b.counter / b.base) * 1e7) / 1e7 : b.close;
    }
    return buckets;
}

function toBucket(t, r) {
    return { t, avg: parseFloat(r.avg), base: parseFloat(r.base_volume), count: parseInt(r.trade_count, 10) };
}

const pad2 = (n) => String(n).padStart(2, '0');

// Day and longer are shown in UTC (daily buckets are UTC days, like in Horizon), intraday in local time.
const utcDay = (d) => `${pad2(d.getUTCDate())}.${pad2(d.getUTCMonth() + 1)}`;
const utcDayWithYear = (d) => `${utcDay(d)}.${d.getUTCFullYear()}`;
const localDay = (d) => `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`;
const localTime = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

function formatBucketTime(ms, resolution) {
    const d = new Date(ms);
    if (resolution >= DAY) return utcDayWithYear(d);
    return `${localDay(d)}.${d.getFullYear()} ${localTime(d)}`;
}

/** Tooltip title: the bucket time, or the range of a summed bar (a single day reads as one date). */
function formatBucketRange(start, binSize, resolution) {
    if (!binSize || binSize <= resolution || binSize === DAY) return formatBucketTime(start, Math.max(binSize || 0, resolution));
    const end = binSize >= DAY ? formatBucketTime(start + binSize - 1, binSize) : formatBucketTime(start + binSize, binSize);
    return `${formatBucketTime(start, binSize)} – ${end}`;
}

const BAR_BINS = [HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY];

/** Points for a bar chart: raw buckets while they fit, then `value` summed over wider bars. */
function binForBars(buckets, value, maxBars, resolution) {
    if (buckets.length <= maxBars) {
        return { size: resolution, points: buckets.map((b) => ({ x: b.t, y: b[value] })) };
    }
    const span = buckets[buckets.length - 1].t - buckets[0].t + resolution;
    let size = BAR_BINS.find((s) => s >= resolution && span / s <= maxBars);
    for (size = size || 14 * DAY; span / size > maxBars; size *= 2) { /* double until it fits */ }
    const bins = new Map();
    for (const b of buckets) {
        const x = b.t - (b.t % size);
        bins.set(x, (bins.get(x) || 0) + b[value]);
    }
    return { size, points: [...bins.entries()].map(([x, y]) => ({ x, y })) };
}

function formatValue(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    return v.toLocaleString(undefined, { maximumSignificantDigits: 9 });
}

function formatAxisValue(v) {
    if (!Number.isFinite(v)) return '';
    if (v === 0) return '0';
    const digits = Math.abs(v) >= 10000 ? { notation: 'compact', maximumSignificantDigits: 3 } : { maximumSignificantDigits: 6 };
    return v.toLocaleString(undefined, digits);
}

function monthKey(ms) {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

function monthStart(ms) {
    const d = new Date(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function shiftMonths(ms, n) {
    const d = new Date(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1);
}

function keyToMonth(key) {
    const [y, m] = key.split('-').map(Number);
    return Date.UTC(y, m - 1, 1);
}

/** Keys of the months covering [from, to), ascending. */
function monthRange(fromMs, toMs) {
    const keys = [];
    for (let m = monthStart(fromMs); m < toMs && keys.length < 1200; m = shiftMonths(m, 1)) {
        keys.push(monthKey(m));
    }
    return keys;
}

/** Calendar-aligned ticks (at most MAX_TICKS + 1) for a time span. */
function buildTimeTicks(min, max) {
    const span = max - min;
    let unit = TICK_UNITS[TICK_UNITS.length - 1];
    let step = unit.steps[unit.steps.length - 1];
    for (const u of TICK_UNITS) {
        const s = u.steps.find((candidate) => span <= candidate * u.ms * MAX_TICKS);
        if (s) {
            unit = u;
            step = s;
            break;
        }
    }

    const first = new Date(min);
    let t;
    if (unit.ms === MONTH) t = Date.UTC(first.getUTCFullYear(), Math.ceil(first.getUTCMonth() / step) * step, 1);
    else if (unit.ms === YEAR) t = Date.UTC(Math.ceil(first.getUTCFullYear() / step) * step, 0, 1);
    else t = Math.ceil(min / (unit.ms * step)) * (unit.ms * step);

    const ticks = [];
    while (t <= max) {
        if (t >= min) ticks.push(t);
        const d = new Date(t);
        if (unit.ms === MONTH) t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + step, 1);
        else if (unit.ms === YEAR) t = Date.UTC(d.getUTCFullYear() + step, 0, 1);
        else t += unit.ms * step;
    }
    return { ticks, unit: unit.ms, step };
}

/** Tick label: time or date for the unit, plus the missing context (date, year) on the first tick and whenever it changes. */
function formatTick(ms, index, ticks, unit, step) {
    const d = new Date(ms);
    const prev = index > 0 ? new Date(ticks[index - 1].value) : null;
    if (unit === YEAR || (unit === MONTH && step === 12)) return String(d.getUTCFullYear());
    if (unit === MONTH) return `${pad2(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
    if (unit === DAY) {
        return (index === 0 || d.getUTCFullYear() !== prev.getUTCFullYear()) ? utcDayWithYear(d) : utcDay(d);
    }
    // Intraday ticks are labelled in local time: the date once per local day and on the first tick
    const time = localTime(d);
    if (time === '00:00') return localDay(d);
    const newDay = index === 0 || d.getDate() !== prev.getDate() || d.getMonth() !== prev.getMonth();
    return newDay ? `${localDay(d)} ${time}` : time;
}
