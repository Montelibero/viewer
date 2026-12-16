// Isolated regression checks for safe rendering, SPA navigation, CSV downloads and pagination.
// Run against a locally built viewer; see scripts/e2e/lib.mjs for Playwright setup.
import { BASE, I, ONLY, log, failures, check, launch, newPage } from './lib.mjs';

const ACCOUNT = I;
const OTHER = 'GBVWH2E5S6ZT47XR33OVM6HC3WGNGLY5F6KPGOG77S5KFZGGBUE4LMIS';
const CONTRACT = `C${'A'.repeat(55)}`;
const PAYLOAD = '<img src=x onerror="window.__viewerXss=1">';
const json = (route, data) => route.fulfill({
  status: 200,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify(data),
});
const collection = (records, next = null) => ({
  _embedded: { records },
  _links: { next: { href: next } },
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const noPageErrors = (sink, name) => check(name, !sink.errors.some((error) => error.startsWith('pageerror')), sink.errors.filter((error) => error.startsWith('pageerror')).join(' || '));

const browser = await launch();

async function accountXss() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await page.route(`https://horizon.stellar.org/accounts/${ACCOUNT}`, (route) => json(route, {
    id: ACCOUNT,
    sequence: '1',
    subentry_count: 0,
    num_sponsoring: 0,
    num_sponsored: 0,
    balances: [],
    signers: [],
    thresholds: {},
    data: { [PAYLOAD]: Buffer.from('safe').toString('base64') },
  }));
  await page.route('https://horizon.stellar.org/assets?*', (route) => json(route, collection([])));
  await page.goto(`${BASE}/account/${ACCOUNT}`);
  await page.waitForSelector('#data .data-key');
  const result = await page.evaluate((payload) => ({
    executed: window.__viewerXss === 1,
    images: document.querySelectorAll('#data img').length,
    title: document.querySelector('#data .data-key')?.getAttribute('title'),
    text: document.getElementById('data')?.textContent,
  }), PAYLOAD);
  check('1 account data key is text, not executable markup', !result.executed && result.images === 0 && result.title === PAYLOAD && result.text.includes(PAYLOAD), JSON.stringify(result));
  noPageErrors(sink, '1 account page has no JavaScript errors');
  await ctx.close();
}

async function operationXss() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await page.route('https://horizon.stellar.org/operations/123', (route) => json(route, {
    id: '123',
    paging_token: '123',
    type: 'manage_data',
    created_at: '2026-01-01T00:00:00Z',
    transaction_successful: true,
    transaction_hash: 'a'.repeat(64),
    source_account: ACCOUNT,
    name: PAYLOAD,
    value: Buffer.from('safe').toString('base64'),
  }));
  await page.goto(`${BASE}/operation/123`);
  await page.waitForSelector('#op-details p');
  const result = await page.evaluate(() => ({
    executed: window.__viewerXss === 1,
    images: document.querySelectorAll('#op-details img').length,
    text: document.getElementById('op-details')?.textContent,
  }));
  check('2 manage-data name is escaped by the operation renderer', !result.executed && result.images === 0 && result.text.includes(PAYLOAD), JSON.stringify(result));
  noPageErrors(sink, '2 operation page has no JavaScript errors');
  await ctx.close();
}

async function contractXss() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  const decoded = {
    contract_data: {
      val: {
        contract_instance: {
          executable: 'wasm',
          storage: [
            {
              key: { symbol: 'METADATA' },
              val: { map: [{ key: { symbol: 'name' }, val: { string: PAYLOAD } }] },
            },
            { key: { symbol: PAYLOAD }, val: { string: PAYLOAD } },
          ],
        },
      },
    },
  };
  await page.route('https://soroban-rpc.mainnet.stellar.gateway.fm/', (route) => json(route, {
    jsonrpc: '2.0',
    id: 1,
    result: { entries: [{ xdr: 'AA', lastModifiedLedgerSeq: 1 }] },
  }));
  await page.route('https://esm.sh/@stellar/stellar-xdr-json*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript; charset=utf-8',
    body: `export default async function () {}; export function decode () { return ${JSON.stringify(decoded)}; }`,
  }));
  await page.goto(`${BASE}/contract/${CONTRACT}`);
  await page.waitForSelector('#contract-details pre');
  const result = await page.evaluate(() => ({
    executed: window.__viewerXss === 1,
    images: document.querySelectorAll('#contract-details img').length,
    text: document.getElementById('contract-details')?.textContent,
  }));
  check('3 contract metadata, storage and raw JSON are not executable markup', !result.executed && result.images === 0 && result.text.includes(PAYLOAD), JSON.stringify({ executed: result.executed, images: result.images, textLength: result.text.length }));
  noPageErrors(sink, '3 contract page has no JavaScript errors');
  await ctx.close();
}

async function routerRaceAndModifiedClick() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await page.goto(BASE);
  await page.waitForSelector('#search-input');
  await page.route('**/pages/account.html', async (route) => {
    await wait(250);
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<section><div id="account-id-display">late account</div></section>',
    }).catch(() => {});
  });
  await page.evaluate((account) => {
    const go = (href) => {
      const link = document.createElement('a');
      link.href = href;
      document.body.appendChild(link);
      link.click();
      link.remove();
    };
    go(`/account/${account}`);
    setTimeout(() => go('/'), 40);
  }, ACCOUNT);
  await page.waitForSelector('#search-input');
  await wait(400);
  const path = await page.evaluate(() => location.pathname);
  check('4a an older delayed template cannot replace the latest route', path === '/' && await page.locator('#search-input').count() === 1 && await page.locator('#account-id-display').count() === 0, path);

  const modifiedPrevented = await page.evaluate((account) => {
    const link = document.createElement('a');
    link.href = `/account/${account}`;
    document.body.appendChild(link);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, button: 0 });
    const notPrevented = link.dispatchEvent(event);
    link.remove();
    return !notPrevented;
  }, ACCOUNT);
  check('4b Ctrl-click keeps native browser behavior', modifiedPrevented === false, String(modifiedPrevented));
  noPageErrors(sink, '4 router checks have no JavaScript errors');
  await ctx.close();
}

async function csvDownload() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  const operation = {
    id: '1',
    paging_token: '1',
    type: 'payment',
    created_at: '2026-01-01T00:00:00Z',
    transaction_successful: true,
    transaction_hash: 'b'.repeat(64),
    source_account: ACCOUNT,
    from: ACCOUNT,
    to: OTHER,
    asset_type: 'native',
    amount: '1.0000000',
  };
  await page.route(`https://horizon.stellar.org/accounts/${ACCOUNT}/operations?*`, (route) => json(route, collection([operation])));
  await page.goto(`${BASE}/account/${ACCOUNT}/operations`);
  await page.waitForSelector('#btn-export-csv:not([disabled])');
  const pending = page.waitForEvent('download');
  await page.click('#btn-export-csv');
  const download = await pending;
  check('5 CSV blob download is not intercepted by the SPA router', download.suggestedFilename().endsWith('_operations.csv'), download.suggestedFilename());
  noPageErrors(sink, '5 CSV export has no JavaScript errors');
  await ctx.close();
}

async function paginationGuard() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  const offers = (start) => Array.from({ length: 50 }, (_, index) => ({
    id: String(start + index),
    paging_token: start + index === 50 ? 'cursor-1' : start + index === 100 ? 'cursor-2' : String(start + index),
    amount: '1.0000000',
    price: '1.0000000',
    selling: { asset_type: 'native' },
    buying: { asset_type: 'native' },
    last_modified_time: '2026-01-01T00:00:00Z',
  }));
  let olderRequests = 0;
  await page.route(`https://horizon.stellar.org/accounts/${ACCOUNT}/offers?*`, async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    if (!cursor) return json(route, collection(offers(1), 'https://horizon.stellar.org/next?cursor=cursor-1'));
    if (cursor === 'cursor-1') {
      olderRequests += 1;
      await wait(150);
      return json(route, collection(offers(51), 'https://horizon.stellar.org/next?cursor=cursor-2'));
    }
    return json(route, collection([]));
  });
  await page.goto(`${BASE}/account/${ACCOUNT}/offers`);
  await page.waitForSelector('#offers-tbody tr');
  await page.evaluate(() => {
    const button = document.getElementById('btn-load-more');
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelectorAll('#offers-tbody tr').length === 100);
  check('6 rapid pagination clicks request and append one batch only', olderRequests === 1 && await page.locator('#offers-tbody tr').count() === 100, `requests=${olderRequests}`);
  noPageErrors(sink, '6 pagination has no JavaScript errors');
  await ctx.close();
}

const tests = {
  '1': accountXss,
  '2': operationXss,
  '3': contractXss,
  '4': routerRaceAndModifiedClick,
  '5': csvDownload,
  '6': paginationGuard,
};
for (const [id, run] of Object.entries(tests)) {
  if (!ONLY || ONLY.includes(id)) await run();
}
await browser.close();
if (failures.length) {
  log('FAILURES:', failures.join(', '));
  process.exitCode = 1;
} else {
  log('All critical regression checks passed.');
}
