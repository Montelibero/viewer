// Shared plumbing of the end-to-end checks (asset-charts.e2e.mjs, asset-orderbook.e2e.mjs)
// of the viewer against a built Docker image: a real browser, the real Horizon and GitHub.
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
// Every scenario file runs on its own: node scripts/e2e/<name>.e2e.mjs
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

export const OUT = path.join(os.tmpdir(), 'viewer-e2e'); // screenshots
fs.mkdirSync(OUT, { recursive: true });

export const BASE = process.env.VIEWER_URL || 'http://127.0.0.1:8089';
export const I = 'GACKTN5DAZGWXRWB2WLM6OPBDHAMT6SJNGLJZPQMEZBUR4JUGBX2UK7V';
export const REPO = 'https://github.com/Montelibero/MTLHistory';
export const ONLY = process.env.ONLY ? process.env.ONLY.split(' ') : null;
export const log = (...a) => console.log(...a);
export const failures = [];
export const check = (name, ok, detail = '') => { log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) failures.push(name); };
export const iso = (ms) => new Date(ms).toISOString();
export const launch = () => chromium.launch({ executablePath: findChromium(), headless: true });

// Requests a user action is expected to trigger (used to wait for its completion)
export const NETWORK = /trade_aggregations|order_book|paths\/strict-send|\/data\/trades\/|githubusercontent|jsdelivr\.net\/gh\//;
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
  page.on('pageerror', (e) => sink.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') sink.errors.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) sink.errors.push(`http ${r.status()} ${r.url()}`); });
  page.on('request', (r) => sink.requests.push(r.url()));
};
export { horizonCache, cacheLookups, watch };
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
const open = async (page, url, sink, ready = '#charts-container:not(.is-hidden), #orderbook-container:not(.is-hidden)') => {
  for (let attempt = 0; ; attempt++) {
    await page.goto(url);
    try { await page.waitForSelector(ready, { timeout: 30000 }); await waitSettled(page); return; }
    catch (e) {
      const err = await page.evaluate(() => document.getElementById('error-message').textContent);
      if (attempt < 2 && /HTTP 5\d\d/.test(err)) { console.log('upstream 5xx, retrying:', err); await page.waitForTimeout(5000); continue; }
      console.log('OPEN FAILED', url, JSON.stringify({ err, hasChart: await page.evaluate(() => !!window.Chart) }), sink ? sink.errors.join(' || ') : '');
      throw e;
    }
  }
};
export { waitSettled, click, open };

export const remoteOf = (sink) => sink.requests.filter((r) => /githubusercontent|jsdelivr\.net\/gh\//.test(r));
export const horizonCount = (sink, pattern = 'trade_aggregations') => sink.requests.filter((r) => r.includes(pattern)).length;

/** A fresh page with error/request tracking. `cacheLookups` (default) serves the repeated
 *  liquidity_pools / offers lookups of the pair selector from memory, as the app itself now does. */
export async function newPage(browser, { locale = 'ru-RU', width = 1200, height = 900, timezoneId, deviceScaleFactor, cacheLookups: useCache = true, initScript } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale, ...(timezoneId ? { timezoneId } : {}), ...(deviceScaleFactor ? { deviceScaleFactor } : {}) });
  if (initScript) await context.addInitScript(initScript);
  const page = await context.newPage();
  const sink = { errors: [], requests: [], context };
  watch(page, sink);
  if (useCache) page.route(/horizon\.stellar\.org\/(liquidity_pools|offers)\?/, cacheLookups);
  return { page, sink, ctx: context };
}
