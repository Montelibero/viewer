// End-to-end checks of /asset/<asset>/orderbook: the shared pair bar (selector, swap, page
// tabs), the short client-side cache of Horizon answers with the "Refresh" button, and the
// stale-data fallback when Horizon fails. How to run: see scripts/e2e/lib.mjs.
import { BASE, I, ONLY, OUT, log, failures, check, launch, newPage, waitSettled, click, open } from './lib.mjs';
import path from 'node:path';

const browser = await launch();
const PAIR = `/asset/MTLRECT-${I}/orderbook?counter=EURMTL-${I}`;
const count = (sink, pattern) => sink.requests.filter((r) => r.includes(pattern)).length;
const LOOKUP = 'reserves=MTLRECT:'; // the pair lookup (an unencoded colon); the pool box asks for an encoded pair
const snapshot = (sink) => ({ lookup: count(sink, LOOKUP), offers: count(sink, '/offers?selling='), book: count(sink, '/order_book?'), quotes: count(sink, '/paths/strict-send'), pool: count(sink, 'reserves=MTLRECT%3A') });
const delta = (before, after) => Object.fromEntries(Object.keys(after).map((k) => [k, after[k] - before[k]]));
const ready = '#orderbook-container:not(.is-hidden)';

const state = (page) => page.evaluate(() => ({
  url: location.pathname + location.search,
  title: document.querySelector('h1 .has-text-grey-light')?.textContent,
  activeTab: document.querySelector('#pair-tabs li.is-active')?.dataset.page,
  tabLinks: Object.fromEntries([...document.querySelectorAll('#pair-tabs li')].map((li) => [li.dataset.page, li.querySelector('a').getAttribute('href')])),
  selected: document.getElementById('counter-select')?.selectedOptions[0]?.textContent,
  swapDisabled: document.getElementById('btn-swap-pair')?.disabled,
  asks: document.querySelectorAll('#asks-body tr').length,
  bids: document.querySelectorAll('#bids-body tr').length,
  quotes: document.querySelectorAll('#swap-sell-body tr').length + document.querySelectorAll('#swap-buy-body tr').length,
  noPathRows: [...document.querySelectorAll('#swap-sell-body td, #swap-buy-body td')].filter((td) => /Путь для свапа не найден/.test(td.textContent)).length,
  poolBox: !document.getElementById('pool-box')?.classList.contains('is-hidden'),
  asOf: document.getElementById('data-as-of')?.textContent,
  spread: document.getElementById('spread-price')?.textContent,
  asOfDanger: document.getElementById('data-as-of')?.classList.contains('has-text-danger'),
  barError: document.getElementById('pair-bar-error')?.classList.contains('is-hidden') ? null : document.getElementById('pair-bar-error')?.textContent,
  error: document.getElementById('error-box')?.classList.contains('is-hidden') ? null : document.getElementById('error-message')?.textContent,
}));
/** A tab of the pair bar navigates within the SPA; the target page may answer from the cache (no network). */
const goTab = async (page, target) => {
  await Promise.all([page.waitForLoadState('networkidle'), page.click(`#pair-tabs li[data-page="${target}"] a`)]);
  await page.waitForFunction(() => document.querySelector('#charts-container:not(.is-hidden), #orderbook-container:not(.is-hidden)'));
  await waitSettled(page);
};
const chartsState = (page) => page.evaluate(() => ({
  url: location.pathname + location.search,
  activeTab: document.querySelector('#pair-tabs li.is-active')?.dataset.page,
  points: Chart.getChart('price-chart')?.data.datasets[0].data.length,
  banner: document.getElementById('archive-banner').classList.contains('is-hidden') ? null : document.getElementById('archive-banner-text').textContent,
}));

// ---------- 1. first load through the pair bar, without the harness lookup cache ----------
async function test1() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await open(page, `${BASE}${PAIR}`, sink, ready);
  let s = await state(page);
  const used = snapshot(sink);
  log('1a first load:', JSON.stringify({ url: s.url, title: s.title, activeTab: s.activeTab, selected: s.selected, asks: s.asks, bids: s.bids, quotes: s.quotes, poolBox: s.poolBox, asOf: s.asOf }), '| Horizon requests:', JSON.stringify(used));
  check('1a pair bar: the orderbook tab is active, both tabs keep the pair, swap is enabled', s.activeTab === 'orderbook' && /EURMTL \(GACK…UK7V\)/.test(s.selected) && s.swapDisabled === false && s.tabLinks.charts === `/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}` && s.tabLinks.orderbook === `/asset/MTLRECT-${I}/orderbook?counter=EURMTL-${I}`, JSON.stringify(s.tabLinks));
  check('1a orderbook, swap quotes and pool box are rendered with the data time', s.asks >= 5 && s.bids >= 5 && s.quotes === 8 && s.poolBox && /^Данные на \d\d:\d\d:\d\d$/.test(s.asOf) && !s.error, `${s.asks}/${s.bids}/${s.quotes} ${s.asOf} ${s.error || ''}`);
  check('1a Horizon requests: pair lookup 2 (one page each), order book 1, quotes 8, pool 1', used.lookup === 1 && used.offers === 1 && used.book === 1 && used.quotes === 8 && used.pool === 1, JSON.stringify(used));
  check('1 no errors', sink.errors.length === 0, sink.errors.join(' || '));
  await page.screenshot({ path: path.join(OUT, 'orderbook-desktop.png') });
  await ctx.close();
}

// ---------- 2. the cache: coming back to the orderbook costs no Horizon requests ----------
async function test2() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await open(page, `${BASE}${PAIR}`, sink, ready);
  const asOfFirst = (await state(page)).asOf;
  let before = snapshot(sink);
  await goTab(page, 'charts'); // the charts page of the same pair
  const c = await chartsState(page);
  await goTab(page, 'orderbook');
  let s = await state(page);
  const d1 = delta(before, snapshot(sink));
  log('2a via the tabs:', JSON.stringify({ chartsUrl: c.url, chartsPoints: c.points, backUrl: s.url, asOf: s.asOf, requests: d1 }));
  check('2a charts page opened from the tab with the same pair', c.activeTab === 'charts' && c.url === `/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}` && c.points > 100, c.url);
  check('2a back to the orderbook: 0 requests, the same data time', s.activeTab === 'orderbook' && s.asks >= 5 && s.asOf === asOfFirst && Object.values(d1).every((v) => v === 0), JSON.stringify(d1));
  before = snapshot(sink);
  await page.reload();
  await page.waitForSelector(ready, { timeout: 20000 }); await waitSettled(page);
  s = await state(page);
  const d2 = delta(before, snapshot(sink));
  log('2b full reload:', JSON.stringify({ asOf: s.asOf, requests: d2 }));
  check('2b a full reload within the cache lifetime: 0 Horizon requests (sessionStorage)', s.asks >= 5 && s.asOf === asOfFirst && Object.values(d2).every((v) => v === 0), JSON.stringify(d2));
  check('2 no errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 3. "Refresh" asks Horizon again ----------
async function test3() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await open(page, `${BASE}${PAIR}`, sink, ready);
  const first = await state(page);
  const before = snapshot(sink);
  await page.waitForTimeout(1100); // the data time has second resolution
  await Promise.all([page.waitForResponse((r) => r.url().includes('/order_book?')), page.click('#btn-refresh')]);
  await waitSettled(page);
  const s = await state(page);
  const d = delta(before, snapshot(sink));
  log('3 after "Refresh":', JSON.stringify({ asOfBefore: first.asOf, asOfAfter: s.asOf, requests: d }));
  check('3 "Refresh" bypasses the cache for the book, the quotes and the pool, the data time advances', d.book === 1 && d.quotes === 8 && d.pool === 1 && s.asOf !== first.asOf && /^Данные на \d\d:\d\d:\d\d$/.test(s.asOf) && !s.asOfDanger, JSON.stringify(d));
  check('3 no errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 4. Horizon down: the last data is kept with a warning, and it recovers ----------
async function test4() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await open(page, `${BASE}${PAIR}`, sink, ready);
  const first = await state(page);
  const down = (url) => /order_book\?|paths\/strict-send|liquidity_pools\?reserves=MTLRECT%3A/.test(url.href);
  await page.route(down, (route) => route.abort());
  await Promise.all([page.waitForLoadState('networkidle'), page.click('#btn-refresh')]);
  await page.waitForFunction(() => !document.getElementById('btn-refresh').classList.contains('is-loading'));
  await page.waitForTimeout(400);
  let s = await state(page);
  log('4a Horizon down after "Refresh":', JSON.stringify({ asOf: s.asOf, danger: s.asOfDanger, asks: s.asks, quotes: s.quotes, error: s.error }));
  check('4a stale data is shown with the warning instead of an error', s.asks >= 5 && s.quotes === 8 && s.noPathRows === 0 && s.asOfDanger && /^Не удалось обновить, показаны данные на \d\d:\d\d:\d\d$/.test(s.asOf) && !s.error, s.asOf);
  await page.unroute(down);
  await page.waitForTimeout(1100);
  await Promise.all([page.waitForResponse((r) => r.url().includes('/order_book?')), page.click('#btn-refresh')]);
  await waitSettled(page);
  s = await state(page);
  check('4b it recovers on the next "Refresh"', !s.asOfDanger && s.asOf !== first.asOf && s.asks >= 5, s.asOf);
  check('4 no page errors (network errors are expected while Horizon is "down")', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.filter((e) => e.startsWith('pageerror')).join(' || '));
  await ctx.close();
}

// ---------- 5. swap pair, tabs on the charts page, manual input validation ----------
async function test5() {
  const { page, sink, ctx } = await newPage(browser);
  await open(page, `${BASE}${PAIR}`, sink, ready);
  await Promise.all([page.waitForLoadState('networkidle'), page.click('#btn-swap-pair')]);
  await page.waitForFunction(() => document.querySelector('#charts-container:not(.is-hidden), #orderbook-container:not(.is-hidden)'));
  await waitSettled(page);
  let s = await state(page);
  log('5a after "Поменять местами":', JSON.stringify({ url: s.url, title: s.title, selected: s.selected, chartsTab: s.tabLinks.charts }));
  check('5a the swapped pair on the same page (EURMTL -> MTLRECT), the tab keeps it', s.url === `/asset/EURMTL-${I}/orderbook?counter=MTLRECT-${I}` && s.title === 'EURMTL' && /MTLRECT \(GACK…UK7V\)/.test(s.selected) && s.tabLinks.charts === `/asset/EURMTL-${I}/charts?counter=MTLRECT-${I}` && !s.error, s.url);
  await goTab(page, 'charts');
  let c = await chartsState(page);
  log('5b charts via the tab:', JSON.stringify({ url: c.url, points: c.points, banner: c.banner }));
  check('5b the charts page of the swapped pair, archive recognised', c.url === `/asset/EURMTL-${I}/charts?counter=MTLRECT-${I}` && c.activeTab === 'charts' && c.points > 50 && /2 января 2023/.test(c.banner || ''), c.url);
  await Promise.all([page.waitForLoadState('networkidle'), page.click('#btn-swap-pair')]);
  await page.waitForFunction(() => document.querySelector('#charts-container:not(.is-hidden)'));
  await waitSettled(page);
  c = await chartsState(page);
  check('5c swap on the charts page too', c.url === `/asset/MTLRECT-${I}/charts?counter=EURMTL-${I}` && c.points > 50, c.url);
  await page.fill('#manual-input', 'MTLRECT');
  await page.click('#btn-show');
  s = await state(page);
  check('5d an invalid manual pair is explained under the input', s.barError === 'Неверный формат. Используйте CODE-ISSUER' && c.url === await page.evaluate(() => location.pathname + location.search), JSON.stringify(s.barError));
  check('5 no errors', sink.errors.length === 0, sink.errors.join(' || '));
  await ctx.close();
}

// ---------- 6. mobile layout of the pair bar and the orderbook header ----------
async function test6() {
  const { page, sink, ctx } = await newPage(browser, { width: 360, height: 740, deviceScaleFactor: 2 });
  await open(page, `${BASE}${PAIR}`, sink, ready);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const visible = await page.evaluate(() => [...document.querySelectorAll('#pair-tabs a, #btn-refresh, #btn-swap-pair')].every((el) => el.offsetParent !== null));
  log('6 mobile: no horizontal scroll:', fits, '| tabs, refresh and swap visible:', visible);
  check('6 mobile: the pair bar and the orderbook header fit', fits && visible);
  await page.screenshot({ path: path.join(OUT, 'orderbook-mobile.png'), fullPage: true });
  await ctx.close();
}

// ---------- 7. the pair list when Horizon fails: yesterday's list, or the pair from the URL ----------
async function test7() {
  const lookups = (url) => /liquidity_pools\?reserves=MTLRECT:|\/offers\?selling=MTLRECT:/.test(url.href);
  const pairs = (page) => page.evaluate(() => ({ options: [...document.querySelectorAll('#counter-select option')].map((o) => o.textContent), stored: (sessionStorage.getItem(Object.keys(sessionStorage).find((k) => k.startsWith('viewerCache:pairs|')) || '') || '').length, asks: document.querySelectorAll('#asks-body tr').length }));
  { // cold cache: the lookup fails, the pair from the URL still loads, the list reports the error
    const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
    await page.route(lookups, (route) => route.abort());
    await open(page, `${BASE}${PAIR}`, sink, ready); await page.waitForTimeout(300);
    const st = await pairs(page);
    log('7a cold cache, lookups down:', JSON.stringify(st));
    check('7a the pair from the URL loads without the list; the list reports the error and is not cached as empty', st.asks >= 5 && st.options.length === 1 && st.options[0] === 'Ошибка загрузки пар' && st.stored === 0, JSON.stringify(st.options));
    await ctx.close();
  }
  { // warm cache: the lookup fails later, yesterday's list is served
    const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
    await open(page, `${BASE}${PAIR}`, sink, ready);
    await page.route(lookups, (route) => route.abort());
    await page.reload(); await page.waitForSelector(ready, { timeout: 20000 }); await waitSettled(page); await page.waitForTimeout(300);
    const st = await pairs(page);
    const selected = await page.evaluate(() => document.getElementById('counter-select').selectedOptions[0]?.textContent);
    log('7b warm cache, lookups down:', JSON.stringify({ options: st.options.length, first: st.options.slice(0, 3), selected, stored: st.stored }));
    check('7b the stale list is served and the pair is selected', st.options.length > 1 && /EURMTL \(GACK…UK7V\)/.test(selected) && st.asks >= 5, selected);
    check('7 no page errors', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.filter((e) => e.startsWith('pageerror')).join(' || '));
    await ctx.close();
  }
}

// ---------- 8. races: a slow answer of the previous pair, two refreshes, leaving and returning ----------
async function test8() {
  const { page, sink, ctx } = await newPage(browser);
  await open(page, `${BASE}${PAIR}`, sink, ready);
  let release = null; let holdNext = false;
  await page.route((url) => url.href.includes('/order_book?'), async (route) => {
    if (holdNext) { holdNext = false; await new Promise((r) => { release = r; }); }
    await route.continue();
  });
  const eurmtl = await state(page);
  const beforeSwitch = snapshot(sink);
  holdNext = true;
  await page.fill('#manual-input', 'XLM'); await page.click('#btn-show'); // pair A (XLM): its book is on hold
  await page.waitForFunction(() => document.querySelector('#manual-input').value === 'XLM');
  await page.waitForTimeout(300);
  await page.fill('#manual-input', `EURMTL-${I}`); await page.click('#btn-show'); // pair B loads from the cache
  await waitSettled(page);
  release(); // the late answer of pair A arrives
  await page.waitForTimeout(600);
  let s = await state(page);
  log('8a late answer of the previous pair:', JSON.stringify({ counter: s.selected, spread: s.spread, quotes: s.quotes, asOf: s.asOf }), '| EURMTL spread was', eurmtl.spread);
  const sameBook = delta(beforeSwitch, snapshot(sink)).book === 0; // EURMTL came back from the cache: the book must be the very same
  check('8a the late answer of the previous pair is ignored', /EURMTL/.test(s.selected) && s.quotes === 8 && s.url.endsWith(`counter=EURMTL-${I}`) && (!sameBook || s.spread === eurmtl.spread), `${s.spread} vs ${eurmtl.spread}`);
  // two overlapping refreshes (the first one is held by the route): one set of quote rows, no duplicates
  holdNext = true; release = null;
  await Promise.all([page.waitForLoadState('networkidle'), page.click('#btn-refresh')]);
  await page.waitForFunction(() => document.getElementById('btn-refresh').classList.contains('is-loading'));
  await page.waitForTimeout(300); // the first refresh is now waiting for its held order book
  // Bulma blocks pointer events on a loading button, so a second click cannot come from the user;
  // a programmatic one still can and must not produce duplicate rows
  await page.evaluate(() => document.getElementById('btn-refresh').click());
  await page.waitForTimeout(300);
  if (release) release();
  await waitSettled(page);
  await page.waitForFunction(() => document.querySelectorAll('#swap-sell-body tr').length >= 4, null, { timeout: 15000 });
  s = await state(page);
  check('8b two overlapping refreshes leave one set of rows', s.quotes === 8 && !s.error, `${s.quotes} rows`);
  // leaving while a refresh is on hold and coming back
  holdNext = true; release = null;
  await page.click('#btn-refresh');
  await page.waitForFunction(() => document.getElementById('btn-refresh').classList.contains('is-loading'));
  await page.waitForTimeout(300);
  await page.click('#btn-back'); // SPA navigation away
  await page.waitForFunction(() => /\/asset\/MTLRECT-[A-Z0-9]+$/.test(location.pathname));
  await page.goBack();
  await page.waitForSelector(ready, { timeout: 20000 }); await waitSettled(page);
  if (release) release();
  await page.waitForTimeout(800);
  s = await state(page);
  log('8c after leaving and returning during a refresh:', JSON.stringify({ quotes: s.quotes, asOf: s.asOf, asks: s.asks, error: s.error }));
  check('8c the old visit does not touch the new one', s.quotes === 8 && s.asks >= 5 && !s.error && !s.asOfDanger, s.asOf);
  check('8 no page errors', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.filter((e) => e.startsWith('pageerror')).join(' || '));
  await ctx.close();
}

// ---------- 9. storage limits and TTL boundaries ----------
async function test9() {
  // A small fake quota: the viewer's cache may hold at most 15000 characters in sessionStorage.
  // The first page load starts with an old bulky entry (12000), which has to make room for real answers.
  const initScript = () => {
    const LIMIT = 15000;
    const setItem = Storage.prototype.setItem;
    if (!Object.keys(sessionStorage).length) {
      setItem.call(sessionStorage, 'viewerCache:dummy', JSON.stringify({ data: 'x'.repeat(12000), time: Date.now() - 3600 * 1000 }));
    }
    Storage.prototype.setItem = function (key, value) {
      if (this === sessionStorage && String(key).startsWith('viewerCache:')) {
        const used = Object.keys(sessionStorage).filter((k) => k !== key && k.startsWith('viewerCache:')).reduce((sum, k) => sum + sessionStorage.getItem(k).length, 0);
        if (used + String(value).length > LIMIT) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
      }
      return setItem.call(this, key, value);
    };
  };
  const storedKeys = (page) => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('viewerCache:')).map((k) => k.replace('viewerCache:https://horizon.stellar.org', '').slice(0, 60)));
  {
    const { page, sink, ctx } = await newPage(browser, { initScript, cacheLookups: false });
    await open(page, `${BASE}${PAIR}`, sink, ready);
    let s = await state(page);
    const keys = await storedKeys(page);
    log('9a under a 15k quota with a 12k stale entry:', JSON.stringify({ quotes: s.quotes, asks: s.asks, keys: keys.map((k) => k.slice(0, 40)) }));
    check('9a the page works under quota; the oldest entry made room, the book is cached', s.quotes === 8 && s.asks >= 5 && !s.error && !keys.includes('dummy') && keys.some((k) => k.includes('/order_book?')), JSON.stringify(keys));
    const before = snapshot(sink);
    await page.reload(); await page.waitForSelector(ready, { timeout: 20000 }); await waitSettled(page);
    s = await state(page);
    const d = delta(before, snapshot(sink));
    check('9a the book survives the reload from the cache', s.asks >= 5 && d.book === 0, JSON.stringify(d));
    check('9 no page errors', !sink.errors.some((e) => e.startsWith('pageerror')), sink.errors.filter((e) => e.startsWith('pageerror')).join(' || '));
    await ctx.close();
  }
  { // TTL boundaries: the book expires after 30 s, the quotes (60 s) and the pool (5 min) stay
    const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
    await open(page, `${BASE}${PAIR}`, sink, ready);
    await page.evaluate(() => {
      for (const k of Object.keys(sessionStorage)) {
        if (!k.startsWith('viewerCache:')) continue;
        const entry = JSON.parse(sessionStorage.getItem(k));
        if (k.includes('/order_book?')) entry.time = Date.now() - 31000; // older than its 30 s TTL, younger than the 10 min fallback
        sessionStorage.setItem(k, JSON.stringify(entry));
      }
    });
    const before = snapshot(sink);
    await page.reload(); await page.waitForSelector(ready, { timeout: 20000 }); await waitSettled(page);
    const s = await state(page);
    const d = delta(before, snapshot(sink));
    log('9b book entry made 31 s old:', JSON.stringify(d), '| asOf:', s.asOf);
    check('9b only the expired order book is requested again', d.book === 1 && d.quotes === 0 && d.pool === 0 && d.lookup === 0 && !s.error, JSON.stringify(d));
    await ctx.close();
  }
}

const tests = { 1: test1, 2: test2, 3: test3, 4: test4, 5: test5, 6: test6, 7: test7, 8: test8, 9: test9 };
for (const [name, fn] of Object.entries(tests)) {
  if (ONLY && !ONLY.includes(name)) continue;
  console.log(`\n=== ${name} ===`);
  try { await fn(); } catch (e) { failures.push(`${name} crashed`); console.log('CRASH', name, String(e.message).split('\n')[0]); }
}
await browser.close();
log(failures.length ? `\nFAILED (${failures.length}): ${failures.join('; ')}` : '\nALL CHECKS PASSED');
process.exit(failures.length ? 1 : 0);
