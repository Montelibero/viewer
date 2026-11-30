// End-to-end checks of /asset/<asset>/charts (the extended-history archive, see
// site/js/views/asset-charts.js) against a built Docker image. They drive a real browser,
// the real Horizon and the real GitHub archive.
//
// The repository has no npm dependencies, so Playwright is looked up outside of it.
//
//   docker build -t stellar_viewer:e2e . && docker run -d --rm --name viewer-e2e -p 127.0.0.1:8089:80 stellar_viewer:e2e
//   npm install --prefix /tmp/pw playwright && (cd /tmp/pw && npx playwright install chromium)   # once
//   PLAYWRIGHT_DIR=/tmp/pw/node_modules node scripts/e2e/asset-charts.e2e.mjs
//   ONLY="1 3e 6" node scripts/e2e/asset-charts.e2e.mjs           # selected scenarios
//   docker rm -f viewer-e2e
//
// Environment: VIEWER_URL (default http://127.0.0.1:8089), PLAYWRIGHT_DIR (a directory to resolve
// playwright or playwright-core from), CHROMIUM (executable path; by default the newest Playwright
// headless shell in ~/.cache/ms-playwright, or whatever the installed Playwright knows).
//
// Horizon allows 100 requests per 5 minutes per IP: do not run the full suite more often.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const loadPlaywright = () => {
    const dirs = [process.env.PLAYWRIGHT_DIR, process.cwd(), path.join(os.homedir(), 'node_modules')].filter(Boolean);
    for (const dir of dirs) {
        for (const name of ['playwright', 'playwright-core']) {
            try { return require(require.resolve(name, { paths: [dir] })); } catch (e) { /* try the next location */ }
        }
    }
    throw new Error('Playwright is not installed: npm install --prefix /tmp/pw playwright && (cd /tmp/pw && npx playwright install chromium), then PLAYWRIGHT_DIR=/tmp/pw/node_modules');
};
const { chromium } = loadPlaywright();

const findChromium = () => {
    if (process.env.CHROMIUM) return process.env.CHROMIUM;
    const root = path.join(os.homedir(), '.cache', 'ms-playwright');
    const shells = fs.existsSync(root) ? fs.readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')) : [];
    shells.sort((a, b) => parseInt(b.split('-').pop(), 10) - parseInt(a.split('-').pop(), 10));
    for (const dir of shells) {
        const exe = path.join(root, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
        if (fs.existsSync(exe)) return exe;
    }
    return undefined;
};
const OUT = path.join(os.tmpdir(), 'viewer-e2e'); // screenshots
fs.mkdirSync(OUT, { recursive: true });

const BASE = process.env.VIEWER_URL || 'http://127.0.0.1:8089';
const I = 'GACKTN5DAZGWXRWB2WLM6OPBDHAMT6SJNGLJZPQMEZBUR4JUGBX2UK7V';
const REPO = 'https://github.com/Montelibero/MTLHistory';
const ONLY = process.env.ONLY ? process.env.ONLY.split(' ') : null;

const log = (...a) => console.log(...a);
const failures = [];
const check = (name, ok, detail = '') => { log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures.push(name); };
const iso = (ms) => new Date(ms).toISOString();
const browser = await chromium.launch({ executablePath: findChromium(), headless: true });

const horizonCache = new Map(); // liquidity_pools / offers lookups are the same in every scenario
const cacheLookups = async (route) => {
  const url = route.request().url();
  if (horizonCache.has(url)) return route.fulfill(horizonCache.get(url));
  const response = await route.fetch();
  const entry = { status: response.status(), headers: response.headers(), body: await response.body() };
  if (response.status() === 200) horizonCache.set(url, entry);
  await route.fulfill(entry);
};
const watch = (page, sink) => {
  page.route(/horizon\.stellar\.org\/(liquidity_pools|offers)\?/, cacheLookups);
  page.on('pageerror', (e) => sink.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') sink.errors.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) sink.errors.push(`http ${r.status()} ${r.url()}`); });
  page.on('request', (r) => sink.requests.push(r.url()));
};
const desktop = (locale = 'ru-RU') => browser.newContext({ viewport: { width: 1200, height: 900 }, locale });
const state = (page) => page.evaluate(() => {
  const pts = (id) => { const c = Chart.getChart(id); const ds = c.data.datasets[0]; return { chart: c, pts: ds._data || ds.data }; };
  const p = pts('price-chart'), v = pts('volume-chart'), n = pts('count-chart');
  const x = p.chart.scales.x;
  return {
    n: p.pts.length, first: p.pts[0]?.x, last: p.pts[p.pts.length - 1]?.x,
    xTicks: x.ticks.map((t, i) => x.options.ticks.callback.call(x, t.value, i, x.ticks)),
    volumeBars: v.pts.length, volumeBin: v.chart.$binSize, barFill: [v.chart.data.datasets[0].barPercentage, v.chart.data.datasets[0].categoryPercentage],
    labels: { price: p.chart.data.datasets[0].label, volume: v.chart.data.datasets[0].label, count: n.chart.data.datasets[0].label },
  };
});
const ui = (page) => page.evaluate(() => ({
  banner: !document.getElementById('archive-banner').classList.contains('is-hidden') ? document.getElementById('archive-banner-text').textContent.trim() : null,
  bannerLink: document.querySelector('#archive-banner-text a')?.getAttribute('href') || null,
  note: !document.getElementById('archive-note').classList.contains('is-hidden') ? document.getElementById('archive-note-text').textContent.trim() : null,
  noteLink: document.querySelector('#archive-note-text a')?.getAttribute('href') || null,
  loadMoreVisible: !document.getElementById('load-more-wrapper').classList.contains('is-hidden'),
  loadMoreDisabled: document.getElementById('btn-load-more').disabled,
  loadMoreText: document.getElementById('btn-load-more').textContent,
  archiveControls: !document.getElementById('archive-controls').classList.contains('is-hidden'),
  archiveButtonsVisible: !document.getElementById('archive-buttons').classList.contains('is-hidden'),
  status: document.getElementById('archive-status').textContent,
  statusDanger: document.getElementById('archive-status').classList.contains('has-text-danger'),
  error: document.getElementById('error-box').classList.contains('is-hidden') ? null : document.getElementById('error-message').textContent,
  activeTab: document.querySelector('.tabs li.is-active')?.dataset.res,
  buttons: [...document.querySelectorAll('#archive-buttons button')].filter((b) => b.offsetParent !== null).map((b) => b.textContent),
}));
const NETWORK = /trade_aggregations|\/data\/trades\/|githubusercontent|jsdelivr\.net\/gh\//;
const waitSettled = async (page) => {
  await page.waitForFunction(() => !document.querySelector('#archive-controls .is-loading, #load-more-wrapper .is-loading'));
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
};
const click = async (page, selector) => {
  const first = page.waitForResponse((r) => NETWORK.test(r.url()));
  await Promise.all([first, page.click(selector)]);
  await waitSettled(page);
};
const open = async (page, url, sink) => {
  for (let attempt = 0; ; attempt++) {
    await page.goto(url);
    try { await page.waitForSelector('#charts-container:not(.is-hidden)', { timeout: 30000 }); await waitSettled(page); return; }
    catch (e) {
      const err = await page.evaluate(() => document.getElementById('error-message').textContent);
      if (attempt < 2 && /HTTP 5\d\d/.test(err)) { console.log('upstream 5xx, retrying:', err); await page.waitForTimeout(5000); continue; }
      console.log('OPEN FAILED', url, JSON.stringify({ err, hasChart: await page.evaluate(() => !!window.Chart) }), sink ? sink.errors.join(' || ') : '');
      throw e;
    }
  }
};
const remoteOf = (sink) => sink.requests.filter((r) => /githubusercontent|jsdelivr\.net\/gh\//.test(r));
const priceMap = async (page) => new Map(await page.evaluate(() => { const c = Chart.getChart('price-chart'); const ds = c.data.datasets[0]; return (ds._data || ds.data).map((q) => [q.x, q.y]); }));
const volMap = async (page) => new Map(await page.evaluate(() => { const c = Chart.getChart('volume-chart'); const ds = c.data.datasets[0]; return (ds._data || ds.data).map((q) => [q.x, q.y]); }));
const tooltipTitle = (page, chartId, x) => page.evaluate(([id, x]) => { const c = Chart.getChart(id); return c.options.plugins.tooltip.callbacks.title([{ parsed: { x }, chart: c }]); }, [chartId, x]);

// ---------- 1. archive pair, direct direction ----------
async function test1() {
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await open(page, `${BASE}/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}`, sink);
  let s = await state(page), u = await ui(page);
  log('1a initial 1h:', s.n, 'points', iso(s.first), '..', iso(s.last), '| x:', s.xTicks.join(' | '));
  check('1a banner (ru grammar, since date, repo link)', u.banner === `Для этой пары есть расширенный архив: история с 2 января 2023. Данные, которых уже нет в Horizon, берутся из открытого архива Montelibero/MTLHistory.` && u.bannerLink === REPO, JSON.stringify(u.banner));
  check('1a archive controls replace Load more; 1h is the active tab', u.archiveControls && !u.loadMoreVisible && u.archiveButtonsVisible && u.buttons.join(',') === '+ месяц,+ год,Вся история' && u.activeTab === '3600000');
  const local = sink.requests.filter((r) => r.includes('/data/trades/'));
  check('1a only baked files requested (meta + current month), nothing remote', local.includes(`${BASE}/data/trades/meta.json`) && local.includes(`${BASE}/data/trades/MTLRECT-EURMTL/15m/2026-11.json`) && remoteOf(sink).length === 0, `local: ${local.length}, remote: ${remoteOf(sink).length}`);
  check('1a bottom note shown with repo link', u.note === 'Часть данных на графике загружена из открытого архива Montelibero/MTLHistory.' && u.noteLink === REPO, JSON.stringify(u.note));
  check('1a raw bars while they fit', s.volumeBars === s.n && s.volumeBin === 3600000 && s.barFill.join() === '0.9,0.8');

  await click(page, '#btn-load-month'); s = await state(page);
  log('1b +month:', s.n, 'points', iso(s.first), '..', iso(s.last));
  check('1b +month reaches the previous month', iso(s.first).startsWith('2026-10-01') && s.n > 400);
  await click(page, '#btn-load-year'); s = await state(page); u = await ui(page);
  log('1c +year:', s.n, 'points', iso(s.first), '..', iso(s.last), '| bars:', s.volumeBars, 'bin(h):', s.volumeBin / 3600000, '| x:', s.xTicks.join(' | '), '| status:', JSON.stringify(u.status));
  check('1c +year goes 12 months back, progress line cleared', iso(s.first).startsWith('2025-10-01') && u.status === '' && !u.statusDanger, JSON.stringify(u.status));
  check('1c bars summed to fit (≤ ~450 bars, 1-day bins, full fill)', s.volumeBars <= 450 && s.volumeBin === 86400000 && s.barFill.join() === '1,1', `bars=${s.volumeBars} bin=${s.volumeBin}`);
  const tip = await tooltipTitle(page, 'volume-chart', Date.UTC(2026, 3, 10));
  check('1c tooltip shows the day of a summed bar', tip === '10.04.2026', tip);
  await click(page, '#btn-load-all'); s = await state(page); u = await ui(page);
  log('1d all:', s.n, 'points', iso(s.first), '..', iso(s.last), '| status:', JSON.stringify(u.status), '| bars:', s.volumeBars, 'bin(h):', s.volumeBin / 3600000, '| x:', s.xTicks.join(' | '));
  check('1d full history since the first archive bucket', iso(s.first) === '2023-01-02T09:00:00.000Z');
  check('1d controls replaced by the complete status', !u.archiveButtonsVisible && u.status === 'Вся история загружена (с 2 января 2023)', u.status);
  check('1d still no remote requests', remoteOf(sink).length === 0);

  // aggregation + binning vs the archive files (Horizon has nothing before 2025-10)
  const agg = await page.evaluate(async () => {
    const map = (id) => { const c = Chart.getChart(id); const ds = c.data.datasets[0]; return { size: c.$binSize, m: new Map((ds._data || ds.data).map((q) => [q.x, q.y])) }; };
    const price = map('price-chart').m, vol = map('volume-chart'), cnt = map('count-chart');
    let priceDiff = 0, compared = 0, binDiff = 0, bins = 0;
    for (const key of ['2023-01', '2024-06', '2025-03', '2026-10']) {
      const rows = await (await fetch(`/data/trades/MTLRECT-EURMTL/15m/${key}.json`)).json();
      const hourly = new Map();
      for (const r of rows) { const t = Math.floor(+r.timestamp / 3600000) * 3600000; const b = hourly.get(t) || { c: 0, b: 0 }; b.c += parseFloat(r.counter_volume); b.b += parseFloat(r.base_volume); hourly.set(t, b); }
      for (const [t, b] of hourly) { compared++; if (Math.abs(price.get(t) - b.c / b.b) > 5.1e-8) priceDiff++; }
      const m0 = Date.UTC(+key.slice(0, 4), +key.slice(5) - 1, 1), m1 = Date.UTC(+key.slice(0, 4), +key.slice(5), 1);
      const expVol = new Map(), expCnt = new Map();
      for (const r of rows) { const x = Math.floor(+r.timestamp / vol.size) * vol.size; if (x < m0 || x + vol.size > m1) continue; expVol.set(x, (expVol.get(x) || 0) + parseFloat(r.base_volume)); expCnt.set(x, (expCnt.get(x) || 0) + parseInt(r.trade_count)); }
      for (const [x, y] of expVol) { bins++; if (Math.abs(vol.m.get(x) - y) > 1e-6 || Math.abs(cnt.m.get(x) - expCnt.get(x)) > 1e-9) binDiff++; }
    }
    return { compared, priceDiff, bins, binDiff };
  });
  log('1e archive aggregation check:', JSON.stringify(agg));
  check('1e 1h prices equal the archive files (≤ Horizon 7-decimal rounding), bars are exact sums', agg.compared > 300 && agg.priceDiff === 0 && agg.bins >= 8 && agg.binDiff === 0);

  // seam: the last day, where archive data meets live Horizon data
  const price = await priceMap(page);
  const archiveEnd = Date.parse((await (await fetch(`${BASE}/data/trades/meta.json`)).json()).window.to);
  const from = Math.floor((archiveEnd - 26 * 3600000) / 3600000) * 3600000;
  const hz = (await (await fetch(`https://horizon.stellar.org/trade_aggregations?base_asset_code=MTLRECT&base_asset_issuer=${I}&base_asset_type=credit_alphanum12&counter_asset_code=EURMTL&counter_asset_issuer=${I}&counter_asset_type=credit_alphanum12&resolution=3600000&limit=200&order=asc&start_time=${from}`)).json())._embedded.records;
  let compared = 0, diff = 0, beforeEnd = 0;
  for (const r of hz) { const t = +r.timestamp; if (!price.has(t)) continue; compared++; if (t < archiveEnd) beforeEnd++; if (Math.abs(price.get(t) - parseFloat(r.avg)) > 1.1e-7) diff++; }
  log('1f seam:', JSON.stringify({ archiveEnd: iso(archiveEnd), horizon: hz.length, compared, diff, beforeEnd }));
  check('1f chart equals Horizon across the archive/Horizon seam', compared >= 5 && diff === 0 && beforeEnd > 0);

  await click(page, '.tabs li[data-res="86400000"]'); s = await state(page); u = await ui(page);
  log('1g 1d tab:', s.n, 'points', iso(s.first), '..', iso(s.last), '| bars:', s.volumeBars, 'bin(h):', s.volumeBin / 3600000, '| x:', s.xTicks.join(' | '), '| label:', s.labels.price);
  check('1g 1d keeps the range (4 years of daily data -> weekly bars), no error', iso(s.first) === '2023-01-02T00:00:00.000Z' && s.n > 900 && s.n < 1423 && s.volumeBin === 7 * 86400000 && !u.error, u.error || '');
  check('1g daily tooltip shows the UTC date', (await tooltipTitle(page, 'price-chart', Date.UTC(2024, 0, 5, 12))) === '05.01.2024');
  await page.screenshot({ path: path.join(OUT, 'full-1d.png'), fullPage: true });
  await click(page, '.tabs li[data-res="900000"]'); s = await state(page); u = await ui(page);
  log('1h 15m tab:', s.n, 'points', iso(s.first), '..', iso(s.last));
  check('1h 15m keeps the range', iso(s.first) === '2023-01-02T09:45:00.000Z' && s.n >= 8509 && !u.error, u.error || '');
  await click(page, '.tabs li[data-res="3600000"]'); s = await state(page); u = await ui(page);
  check('1i back to 1h keeps the range, note still there', iso(s.first) === '2023-01-02T09:00:00.000Z' && s.n >= 5708 && !!u.note);
  await page.screenshot({ path: path.join(OUT, 'full-1h.png'), fullPage: true });
  check('1 no page/console/http errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 2. reversed pair: EURMTL base, MTL counter ----------
async function test2() {
  const ctx = await desktop('en-US'); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await open(page, `${BASE}/asset/EURMTL-${I}/charts?counter=MTL-${I}`, sink);
  let s = await state(page); const u = await ui(page);
  log('2a reversed:', s.n, 'points', iso(s.first), '..', iso(s.last), '| banner:', u.banner, '| label:', s.labels.price);
  check('2a banner for the reversed pair (en)', u.banner === 'Extended archive available for this pair: history since July 3, 2021. Data no longer served by Horizon is loaded from the open archive Montelibero/MTLHistory.', JSON.stringify(u.banner));
  check('2a price labelled in MTL', s.labels.price === 'Price (MTL)');
  for (let i = 0; i < 3; i++) await click(page, '#btn-load-year');
  s = await state(page);
  const price = await priceMap(page), vol = await volMap(page);
  const archiveEnd = Date.parse((await (await fetch(`${BASE}/data/trades/meta.json`)).json()).window.to);
  const recs = (await (await fetch(`https://horizon.stellar.org/trade_aggregations?base_asset_code=EURMTL&base_asset_issuer=${I}&base_asset_type=credit_alphanum12&counter_asset_code=MTL&counter_asset_issuer=${I}&counter_asset_type=credit_alphanum12&resolution=3600000&limit=200&order=asc&start_time=${Date.now() - 3 * 86400000}`)).json())._embedded.records;
  let compared = 0, inverted = 0, maxRel = 0;
  for (const r of recs) { const m = price.get(+r.timestamp); if (m === undefined) continue; compared++; if (+r.timestamp < archiveEnd) inverted++; maxRel = Math.max(maxRel, Math.abs(m - parseFloat(r.avg)) / parseFloat(r.avg)); }
  log('2b inverted recent buckets vs Horizon reversed pair:', JSON.stringify({ compared, inverted, maxRel }));
  check('2b inverted recent buckets match the Horizon reversed pair (≤1e-6 relative)', compared > 20 && inverted > 10 && maxRel < 1e-6);
  const all = await (await fetch(`${BASE}/data/trades/MTL-EURMTL/15m/2024-05.json`)).json();
  const week = Date.UTC(2024, 4, 2); // Thursday: bars are summed per epoch week by now
  const rows = all.filter((r) => +r.timestamp >= week && +r.timestamp < week + 7 * 86400000);
  const t = Math.floor(+rows[0].timestamp / 3600000) * 3600000;
  const hour = rows.filter((r) => +r.timestamp < t + 3600000).reduce((a, r) => ({ base: a.base + parseFloat(r.base_volume), counter: a.counter + parseFloat(r.counter_volume) }), { base: 0, counter: 0 });
  const weekCounter = rows.reduce((a, r) => a + parseFloat(r.counter_volume), 0);
  log('2c old bucket:', JSON.stringify({ expectedPrice: hour.base / hour.counter, myPrice: price.get(t), expectedVol: weekCounter, myVol: vol.get(week) }));
  check('2c old bucket = 1/price (7 decimals) and swapped volume', Math.abs(hour.base / hour.counter - price.get(t)) < 1e-7 && Math.abs(weekCounter - vol.get(week)) < 1e-6);
  check('2 no errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 3. pair without an archive: EURMTL/XLM ----------
async function test3() {
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await open(page, `${BASE}/asset/EURMTL-${I}/charts?counter=XLM`, sink);
  let s = await state(page); let u = await ui(page);
  log('3a plain pair:', s.n, 'points', iso(s.first), '..', iso(s.last), '| loadMore:', u.loadMoreVisible, '| archiveControls:', u.archiveControls, '| banner:', u.banner);
  check('3a plain pair: Load more, no banner, no archive controls', u.loadMoreVisible && !u.loadMoreDisabled && !u.archiveControls && !u.banner && !u.note);
  check('3a only meta.json is read, no month files', sink.requests.some((r) => r.endsWith('/data/trades/meta.json')) && !sink.requests.some((r) => /\/data\/trades\/.*15m\//.test(r)));
  const n1 = s.n, f1 = s.first;
  await click(page, '#btn-load-more'); s = await state(page);
  check('3b Load more appends older buckets', s.n > n1 && s.first < f1);
  await click(page, '.tabs li[data-res="86400000"]'); s = await state(page); u = await ui(page);
  log('3c 1d tab:', s.n, 'points', iso(s.first), '..', iso(s.last), '| x:', s.xTicks.join(' | '), '| bars bin(h):', s.volumeBin / 3600000);
  check('3c plain pair resets on tab switch (old behaviour), includes today', s.n <= 200 && s.last >= Math.floor(Date.now() / 86400000) * 86400000 && u.activeTab === '86400000' && !u.error, u.error || '');
  for (let i = 0; i < 6 && !(await ui(page)).loadMoreDisabled; i++) await click(page, '#btn-load-more');
  s = await state(page); u = await ui(page);
  log('3d to the Horizon floor:', s.n, 'points', iso(s.first), '| button:', JSON.stringify(u.loadMoreText), u.loadMoreDisabled);
  check('3d "Данных больше нет" at the Horizon floor, button disabled', iso(s.first) >= '2025-10-18' && iso(s.first) < '2025-10-20' && u.loadMoreDisabled && u.loadMoreText === 'Данных больше нет');
  check('3 no errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 3e. a month file that fails to load ----------
async function test3e() {
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await open(page, `${BASE}/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}`, sink);
  const blocked = (url) => url.href.endsWith('/MTLRECT-EURMTL/15m/2024-05.json');
  await page.route(blocked, (route) => route.abort());
  const hasMay = async () => [...(await priceMap(page)).keys()].some((x) => x >= Date.UTC(2024, 4, 1) && x < Date.UTC(2024, 5, 1));
  await click(page, '#btn-load-all');
  let s = await state(page); let u = await ui(page); let may = await hasMay();
  log('3e blocked month:', s.n, 'points | status:', JSON.stringify(u.status), 'danger:', u.statusDanger, '| buttons visible:', u.archiveButtonsVisible, '| May 2024 present:', may, '| error:', u.error);
  check('3e a failed month is reported, the rest loads, buttons stay for a retry', s.n > 5600 && u.status === 'Не удалось загрузить месяцев архива: 1' && u.statusDanger && u.archiveButtonsVisible && !may && !u.error, u.error || '');
  await page.unroute(blocked);
  await click(page, '#btn-load-month');
  s = await state(page); u = await ui(page); may = await hasMay();
  log('3e after retry:', s.n, 'points | status:', JSON.stringify(u.status), '| May 2024 present:', may);
  check('3e the retry loads the month and reports completion', may && s.n >= 5708 && u.status === 'Вся история загружена (с 2 января 2023)' && !u.archiveButtonsVisible, u.status);
  check('3e no page errors', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 4. image built without data -> GitHub ----------
async function test4() {
  const ctx = await desktop('en-US'); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await page.route((url) => url.href.startsWith(`${BASE}/data/trades/`), (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!DOCTYPE html><html><body>spa</body></html>' }));
  await open(page, `${BASE}/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}`, sink);
  await page.waitForTimeout(500);
  let u = await ui(page);
  const gh = sink.requests.filter((r) => r.includes('raw.githubusercontent.com'));
  log('4a nothing baked:', JSON.stringify({ banner: u.banner, error: u.error }), '| gh requests:', gh.length, '| meta:', gh.some((r) => r.endsWith('meta.json')), '| month:', gh.some((r) => /15m\/\d{4}-\d{2}\.json/.test(r)));
  check('4a falls back to GitHub (meta + months), banner still shown', /since January 2, 2023/.test(u.banner || '') && gh.some((r) => r.endsWith('meta.json')) && gh.some((r) => /15m\/2026-11\.json/.test(r)) && !u.error, u.error || '');
  await click(page, '#btn-load-all');
  const s = await state(page); u = await ui(page);
  log('4b all via GitHub:', s.n, 'points', iso(s.first), '| status:', JSON.stringify(u.status), '| gh month requests:', sink.requests.filter((r) => /15m\/\d{4}-\d{2}\.json/.test(r)).length);
  check('4b full history via GitHub', iso(s.first).startsWith('2023-01-02') && !u.archiveButtonsVisible && !u.error, u.error || '');
  check('4 no page errors', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 5. stale image ----------
const staleMetaRoute = async (page) => {
  const realMeta = await (await fetch(`${BASE}/data/trades/meta.json`)).json();
  const staleTo = new Date(Date.now() - 45 * 86400000).toISOString();
  await page.route((url) => url.href === `${BASE}/data/trades/meta.json`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...realMeta, date: staleTo.slice(0, 10), window: { from: realMeta.window.from, to: staleTo } }) }));
};
const kindsOf = (sink) => sink.requests.filter((r) => /\/trades\/.*\.json/.test(r)).map((r) => `${r.includes('raw.githubusercontent') ? 'gh' : r.includes('jsdelivr') ? 'jsd' : r.includes('/data/') ? 'img' : 'hz'}:${r.split('/').pop()}`);
const horizonCount = (sink) => sink.requests.filter((r) => r.includes('trade_aggregations')).length;

async function test5a() { // live metadata available -> months missing from the image come from GitHub
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await staleMetaRoute(page);
  await open(page, `${BASE}/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}`, sink);
  await click(page, '#btn-load-year');
  const kinds = kindsOf(sink); const s = await state(page); const u = await ui(page);
  log('5a stale image + GitHub:', kinds.join(' '), '| horizon requests:', horizonCount(sink), '|', s.n, 'points from', iso(s.first), '| error:', u.error);
  check('5a stale image: live meta + incomplete months from GitHub, complete months from the image, Horizon only for the fresh tail',
    kinds.includes('img:meta.json') && kinds.includes('gh:meta.json') && kinds.includes('gh:2026-11.json') && kinds.includes('gh:2026-10.json') && kinds.includes('img:2026-09.json') && horizonCount(sink) <= 2 && !u.error, u.error || '');
  check('5a no page errors', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.join(' || '));
  await ctx.close();
}

async function test5b() { // GitHub blocked -> Horizon fills the gap after the stale archive
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await staleMetaRoute(page);
  await page.route((url) => /githubusercontent|jsdelivr\.net\/gh\//.test(url.href), (route) => route.abort());
  await open(page, `${BASE}/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}`, sink);
  await click(page, '#btn-load-year');
  const kinds = kindsOf(sink); const s = await state(page); const u = await ui(page);
  const price = await priceMap(page);
  const hz = (await (await fetch(`https://horizon.stellar.org/trade_aggregations?base_asset_code=MTLRECT&base_asset_issuer=${I}&base_asset_type=credit_alphanum12&counter_asset_code=EURMTL&counter_asset_issuer=${I}&counter_asset_type=credit_alphanum12&resolution=3600000&limit=200&order=asc&start_time=${Date.UTC(2026, 9, 20)}`)).json())._embedded.records;
  let compared = 0, diff = 0;
  for (const r of hz) { if (price.has(+r.timestamp)) { compared++; if (Math.abs(price.get(+r.timestamp) - parseFloat(r.avg)) > 1.1e-7) diff++; } }
  log('5b stale image, GitHub blocked:', kinds.join(' '), '| horizon requests:', horizonCount(sink), '|', s.n, 'points from', iso(s.first), '| gap check:', JSON.stringify({ compared, diff }), '| error:', u.error);
  check('5b stale image + no GitHub: archive months from the image, the gap served by Horizon, no gaps in the chart',
    kinds.filter((k) => k.startsWith('img:2026-0') || k.startsWith('img:2025-')).length >= 11 && horizonCount(sink) >= 3 && compared > 100 && diff === 0 && iso(s.first).startsWith('2025-11-') && !u.error, u.error || '');
  check('5b no page errors', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 6. mobile layout ----------
async function test6() {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: 'ru-RU', deviceScaleFactor: 2 });
  const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await open(page, `${BASE}/asset/MTL-${I}/charts?counter=EURMTL-${I}`, sink);
  let s = await state(page);
  const maxBars = await page.evaluate(() => Math.floor(Chart.getChart('volume-chart').width / 2));
  log('6a mobile initial:', s.n, 'points | bars:', s.volumeBars, '(max', maxBars, ') bin(h):', s.volumeBin / 3600000);
  check('6a bars are sized for the real mobile width', s.volumeBars <= maxBars, `bars=${s.volumeBars} max=${maxBars}`);
  await click(page, '#btn-load-year');
  s = await state(page); const u = await ui(page);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  log('6b mobile +year:', s.n, 'points | x:', s.xTicks.join(' | '), '| bars:', s.volumeBars, '| buttons:', u.buttons.join(','), '| no horizontal scroll:', fits, '| status:', JSON.stringify(u.status));
  check('6b mobile: buttons visible, no horizontal overflow, progress cleared', u.buttons.length === 3 && fits && u.status === '' && !u.error, u.error || '');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, 'mobile.png'), fullPage: true });
  check('6 no errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 7. native asset as the base: /asset/XLM/charts (pairs MTL-XLM / MTLRECT-XLM reversed) ----------
async function test7() {
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await open(page, `${BASE}/asset/XLM/charts?counter=MTL-${I}`, sink);
  let s = await state(page); let u = await ui(page);
  log('7a XLM base:', s.n, 'points', iso(s.first), '..', iso(s.last), '| banner:', u.banner, '| label:', s.labels.price, '/', s.labels.volume);
  check('7a /asset/XLM/charts?counter=MTL loads, pair MTL-XLM is recognised (reversed)', s.n > 50 && /18 октября 2025/.test(u.banner || '') && u.archiveControls && s.labels.price === 'Цена (MTL)' && s.labels.volume === 'Объём (XLM)' && !u.error, u.error || '');
  // /asset/XLM/charts without a counter: the dropdown is built from pools with a native reserve
  // /asset/XLM/charts without a counter: the form waits for a choice (the dropdown lists only the first
  // pages of native pools, so the pair is typed in)
  await page.goto(`${BASE}/asset/XLM/charts`);
  await page.waitForSelector('#btn-show', { timeout: 20000 });
  await page.fill('#manual-input', `MTLRECT-${I}`);
  const first = page.waitForResponse((r) => NETWORK.test(r.url()));
  await Promise.all([first, page.click('#btn-show')]);
  await page.waitForSelector('#charts-container:not(.is-hidden)', { timeout: 20000 }); await waitSettled(page);
  s = await state(page); u = await ui(page);
  log('7b /asset/XLM/charts -> manual MTLRECT:', s.n, 'points | banner:', u.banner, '| label:', s.labels.price, '/', s.labels.volume);
  check('7b XLM base with MTLRECT entered manually (MTLRECT-XLM reversed)', s.n > 50 && /18 октября 2025/.test(u.banner || '') && s.labels.price === 'Цена (MTLRECT)' && s.labels.volume === 'Объём (XLM)' && !u.error, u.error || '');
  await click(page, '#btn-load-all'); s = await state(page); u = await ui(page);
  check('7c full history for XLM->MTLRECT', iso(s.first).startsWith('2025-10-18') && u.status === 'Вся история загружена (с 18 октября 2025)', u.status);
  check('7 no errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 8. leaving the view during a load and coming back: no zombie work ----------
async function test8() {
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  let release = null; let holdNext = false; let archiveRequests = 0;
  await page.route((url) => url.href.includes('trade_aggregations'), async (route) => {
    if (holdNext) { holdNext = false; await new Promise((r) => { release = r; }); }
    await route.continue();
  });
  page.on('request', (r) => { if (r.url().includes('/data/trades/') && r.url().endsWith('.json') && !r.url().endsWith('meta.json')) archiveRequests++; });
  await open(page, `${BASE}/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}`, sink);
  await page.waitForFunction(() => !document.querySelector('#archive-buttons button:disabled'));
  holdNext = true;
  await page.click('#btn-load-all'); // visit 1: its Horizon tail is put on hold
  await page.waitForFunction(() => document.getElementById('btn-load-all').classList.contains('is-loading'));
  await page.waitForTimeout(500);
  await page.click('#btn-back'); // leave (cleanup)
  await page.waitForFunction(() => /\/asset\/MTLRECT-[A-Z0-9]+$/.test(location.pathname));
  await page.goBack(); // come back: a fresh view
  await page.waitForSelector('#charts-container:not(.is-hidden)', { timeout: 20000 }); await waitSettled(page);
  const before = archiveRequests;
  if (release) release();
  await page.waitForLoadState('networkidle'); await page.waitForTimeout(2000);
  const s = await state(page); const u = await ui(page);
  log('8 zombie check:', s.n, 'points | archive requests after release:', archiveRequests - before, '| status:', JSON.stringify(u.status), '| buttons:', u.archiveButtonsVisible);
  check('8 no zombie requests or errors after leaving and returning during "all history"', archiveRequests - before === 0 && u.archiveButtonsVisible && u.status === '' && !u.error, u.error || '');
  check('8 no page/console errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 3f. month files missing from the image and GitHub down: a failure, not a false "complete" ----------
async function test3f() {
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await page.route((url) => url.href.startsWith(`${BASE}/data/trades/`) && !url.href.endsWith('meta.json'), (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!DOCTYPE html><html></html>' }));
  await page.route((url) => /githubusercontent|jsdelivr\.net\/gh\//.test(url.href), (route) => route.abort());
  await open(page, `${BASE}/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}`, sink);
  await click(page, '#btn-load-all');
  const s = await state(page); const u = await ui(page);
  log('3f nothing baked + GitHub down:', s.n, 'points | status:', JSON.stringify(u.status), 'danger:', u.statusDanger, '| buttons visible:', u.archiveButtonsVisible);
  check('3f months are reported as failed (retryable), never as "loaded"', s.n < 300 && u.statusDanger && /^Не удалось загрузить месяцев архива: \d+$/.test(u.status) && u.archiveButtonsVisible && !u.error, u.error || '');
  check('3f no page errors', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 9. axis labels in time zones that are not multiples of the tick step ----------
async function test9() {
  for (const tz of ['Europe/Moscow', 'Asia/Kolkata', 'UTC']) {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, locale: 'ru-RU', timezoneId: tz });
    const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
    await open(page, `${BASE}/asset/EURMTL-${I}/charts?counter=XLM`, sink);
    await click(page, '.tabs li[data-res="900000"]');
    const s = await state(page);
    const dates = s.xTicks.filter((l) => /^\d\d\.\d\d( \d\d:\d\d)?$/.test(l)).length;
    const times = s.xTicks.filter((l) => /^\d\d:\d\d$/.test(l)).length;
    log(`9 ${tz} 15m (50h):`, s.xTicks.join(' | '));
    check(`9 ${tz}: intraday ticks carry the date once per local day`, dates >= 3 && times >= 3, s.xTicks.join(' | '));
    check(`9 ${tz}: no errors`, sink.errors.length === 0, sink.errors.join(' || '));
    await ctx.close();
  }
  const ctx = await desktop(); const page = await ctx.newPage(); const sink = { errors: [], requests: [] }; watch(page, sink);
  await open(page, `${BASE}/asset/EURMTL-${I}/charts?counter=XLM`, sink); // 1h default: 200 hours -> 2-day ticks
  const s = await state(page);
  log('9 1h (200h):', s.xTicks.join(' | '));
  check('9 the first day tick carries the year', /^\d\d\.\d\d\.\d{4}$/.test(s.xTicks[0]) && /^\d\d\.\d\d$/.test(s.xTicks[1]), s.xTicks.join(' | '));
  await ctx.close();
}
const tests = { 1: test1, 2: test2, 3: test3, '3e': test3e, '3f': test3f, 4: test4, 7: test7, 8: test8, 9: test9, '5a': test5a, '5b': test5b, 6: test6 };
for (const [name, fn] of Object.entries(tests)) {
  if (ONLY && !ONLY.includes(name)) continue;
  console.log(`\n=== ${name} ===`);
  try { await fn(); } catch (e) { failures.push(`${name} crashed`); console.log('CRASH', name, String(e.message).split('\n')[0]); }
}
await browser.close();
log(failures.length ? `\nFAILED (${failures.length}): ${failures.join('; ')}` : '\nALL CHECKS PASSED');
process.exit(failures.length ? 1 : 0);
