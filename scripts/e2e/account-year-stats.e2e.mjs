// Browser checks for the parameterized New Year statistics page.
// All Horizon responses are local fixtures; no live API calls are made.
import { BASE, I, ONLY, log, failures, check, launch, newPage } from './lib.mjs';

const ACCOUNT = I;
const OTHER = 'GBVWH2E5S6ZT47XR33OVM6HC3WGNGLY5F6KPGOG77S5KFZGGBUE4LMIS';
const CUSTOM_HORIZON = 'https://horizon.test';
const PAYLOAD = '<img src=x onerror="window.__viewerXss=1">';
const json = (route, data) => route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(data) });
const collection = (records, next = null) => ({ _embedded: { records }, _links: { next: { href: next } } });
const text = (page, id) => page.locator(`#${id}`).textContent();
const noPageErrors = (sink, name) => check(name, !sink.errors.some((error) => error.startsWith('pageerror')), sink.errors.filter((error) => error.startsWith('pageerror')).join(' || '));
let sequence = 0;

function operation(type, createdAt, hash, fee, payer, fields = {}) {
  sequence += 1;
  return {
    id: String(sequence),
    paging_token: String(sequence),
    type,
    created_at: createdAt,
    transaction_hash: hash,
    transaction_successful: true,
    source_account: ACCOUNT,
    transaction: {
      hash,
      fee_charged: String(fee),
      fee_account: payer,
      source_account: payer,
    },
    ...fields,
  };
}

const USD = { asset_code: 'USDC', asset_issuer: OTHER, asset_type: 'credit_alphanum4' };
const NATIVE = { asset_type: 'native' };

function year2026Records() {
  return [
    operation('path_payment_strict_send', '2026-06-10T12:00:00Z', 'hash-a', 100, ACCOUNT, {
      ...NATIVE,
      from: ACCOUNT,
      to: OTHER,
      source_asset_type: 'native',
      source_amount: '2.0000000',
      ...USD,
      amount: '3.0000000',
    }),
    operation('manage_sell_offer', '2026-05-01T12:00:00Z', 'hash-b', 100, ACCOUNT, {
      offer_id: '0',
      amount: '1.0000000',
      selling: NATIVE,
      buying: USD,
      price: '1.0000000',
    }),
    operation('manage_data', '2026-02-01T12:00:00Z', 'hash-c', 50, ACCOUNT, {
      name: 'failed',
      value: null,
      transaction_successful: false,
    }),
    operation('payment', '2026-01-02T12:00:00Z', 'hash-d', 200, OTHER, {
      ...USD,
      from: OTHER,
      to: ACCOUNT,
      amount: '4.5000000',
    }),
    operation('payment', '2026-01-03T12:00:00Z', 'hash-g', 100, ACCOUNT, {
      ...USD,
      from: ACCOUNT,
      to: OTHER,
      amount: '0.5000000',
    }),
    operation('payment', '2026-01-01T12:00:00Z', 'hash-e', 100, ACCOUNT, {
      asset_code: PAYLOAD,
      asset_issuer: OTHER,
      asset_type: 'credit_alphanum12',
      from: ACCOUNT,
      to: OTHER,
      amount: '0.1000000',
    }),
    operation('manage_data', '2026-01-01T12:00:00Z', 'hash-e', 100, ACCOUNT, {
      name: 'second-operation-in-fee-transaction',
      value: Buffer.from('safe').toString('base64'),
    }),
    operation('payment', '2025-12-31T23:59:59Z', 'hash-old', 999, ACCOUNT, {
      ...NATIVE,
      from: ACCOUNT,
      to: OTHER,
      amount: '999.0000000',
    }),
  ];
}

function mockAccount(page) {
  return page.route(`https://horizon.stellar.org/accounts/${ACCOUNT}`, (route) => json(route, {
    id: ACCOUNT,
    sequence: '1',
    subentry_count: 0,
    num_sponsoring: 0,
    num_sponsored: 0,
    balances: [],
    signers: [],
    thresholds: {},
    data: {},
  }));
}

const browser = await launch();

async function accountButton() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await mockAccount(page);
  await page.route('https://horizon.stellar.org/assets?*', (route) => json(route, collection([])));
  await page.goto(`${BASE}/account/${ACCOUNT}`);
  await page.waitForSelector('#btn-year-stats');
  const result = await page.locator('#btn-year-stats').evaluate((element) => ({ text: element.textContent, href: element.getAttribute('href') }));
  check('1 account button is labeled 2026 and links to /2026', result.text.includes('2026') && result.href === `/account/${ACCOUNT}/2026`, JSON.stringify(result));
  noPageErrors(sink, '1 account page has no JavaScript errors');
  await ctx.close();
}

async function statistics2026() {
  const { page, sink, ctx } = await newPage(browser, {
    cacheLookups: false,
    initScript: `localStorage.setItem('horizonURL', '${CUSTOM_HORIZON}');`,
  });
  const requests = [];
  await page.route(`${CUSTOM_HORIZON}/accounts/${ACCOUNT}/operations?*`, (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    return json(route, collection(year2026Records()));
  });
  await page.goto(`${BASE}/account/${ACCOUNT}/2026`);
  await page.waitForSelector('#stats-container:not(.is-hidden)');
  const result = await page.evaluate(() => ({
    title: document.getElementById('year-stats-title').textContent,
    total: document.getElementById('stat-total-ops').textContent,
    fees: document.getElementById('stat-fees').textContent,
    failed: document.getElementById('stat-failed').textContent,
    orders: document.getElementById('stat-orders').textContent,
    swaps: document.getElementById('stat-swaps').textContent,
    payments: document.getElementById('stat-payments').textContent,
    data: document.getElementById('stat-data').textContent,
    activeDays: document.getElementById('stat-active-days').textContent,
    streak: document.getElementById('stat-streak').textContent,
    offersCreated: document.getElementById('stat-offers-created').textContent,
    uniquePairs: document.getElementById('stat-unique-pairs').textContent,
    counterparties: document.getElementById('stat-unique-counterparties').textContent,
    months: document.querySelectorAll('#month-activity progress').length,
    june: [...document.querySelectorAll('#month-activity progress')][5]?.value,
    flows: [...document.querySelectorAll('#flow-assets-body tr')].map((row) => [...row.children].map((cell) => cell.textContent)),
    images: document.querySelectorAll('#stats-container img').length,
    executed: window.__viewerXss === 1,
    feeWarningHidden: document.getElementById('fee-data-note').classList.contains('is-hidden'),
  }));
  log('2026 DOM:', JSON.stringify(result));
  check('2 title, total and failed operation count are correct', result.title.includes('2026') && result.total === '7' && result.failed === '1', `${result.title} total=${result.total} failed=${result.failed}`);
  check('2 actual fees are deduplicated by hash and filtered by fee payer', result.fees === '0.000045' && result.feeWarningHidden, `fees=${result.fees}`);
  check('2 operation categories and trading aggregates are correct', result.orders === '1' && result.swaps === '1' && result.payments === '3' && result.data === '1' && result.offersCreated === '1' && result.uniquePairs === '1', JSON.stringify(result));
  check('2 activity and counterparty aggregates are correct', result.activeDays === '6' && result.streak.startsWith('3 ') && result.counterparties === '1' && result.months === 12 && result.june === 1, `days=${result.activeDays} streak=${result.streak} months=${result.months} june=${result.june}`);
  const usd = result.flows.find((row) => row[0].startsWith('USDC'));
  check('2 asset flow table shows exact received, sent and net values', Boolean(usd) && usd[1] === '4.5' && usd[2] === '0.5' && usd[3] === '+4', JSON.stringify(usd));
  check('2 malicious asset code remains inert text', !result.executed && result.images === 0 && result.flows.some((row) => row[0].includes(PAYLOAD)), `images=${result.images}`);
  check('2 every request uses joined transactions and includes failures', requests.length > 0 && requests.every((url) => url.searchParams.get('join') === 'transactions' && url.searchParams.get('include_failed') === 'true'), requests.map(String).join(' | '));
  check('2 custom Horizon URL is honored', requests.every((url) => url.origin === CUSTOM_HORIZON), requests.map(String).join(' | '));
  noPageErrors(sink, '2 statistics page has no JavaScript errors');
  await ctx.close();
}

async function legacyYearAndIncompleteFees() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  const record = operation('payment', '2025-05-01T00:00:00Z', 'legacy', 100, ACCOUNT, {
    ...NATIVE,
    from: ACCOUNT,
    to: OTHER,
    amount: '1.0000000',
  });
  delete record.transaction;
  await page.route(`https://horizon.stellar.org/accounts/${ACCOUNT}/operations?*`, (route) => json(route, collection([record])));
  await page.goto(`${BASE}/account/${ACCOUNT}/2025`);
  await page.waitForSelector('#stats-container:not(.is-hidden)');
  const result = await page.evaluate(() => ({
    title: document.getElementById('year-stats-title').textContent,
    total: document.getElementById('stat-total-ops').textContent,
    warningHidden: document.getElementById('fee-data-note').classList.contains('is-hidden'),
    warning: document.getElementById('fee-data-note').textContent,
  }));
  check('3 legacy /2025 route still renders and warns about incomplete fee data', result.title.includes('2025') && result.total === '1' && !result.warningHidden && result.warning.length > 0, JSON.stringify(result));
  noPageErrors(sink, '3 legacy year has no JavaScript errors');
  await ctx.close();
}

async function emptyYear() {
  const { page, sink, ctx } = await newPage(browser, { cacheLookups: false });
  await page.route(`https://horizon.stellar.org/accounts/${ACCOUNT}/operations?*`, (route) => json(route, collection([])));
  await page.goto(`${BASE}/account/${ACCOUNT}/2026`);
  await page.waitForSelector('#stats-container:not(.is-hidden)');
  const result = await page.evaluate(() => ({
    total: document.getElementById('stat-total-ops').textContent,
    months: document.querySelectorAll('#month-activity progress').length,
    nonzeroMonths: [...document.querySelectorAll('#month-activity progress')].filter((progress) => progress.value !== 0).length,
    flowText: document.getElementById('flow-assets-body').textContent,
  }));
  check('4 empty year renders neutral values instead of failing', result.total === '0' && result.months === 12 && result.nonzeroMonths === 0 && result.flowText.length > 0, JSON.stringify(result));
  noPageErrors(sink, '4 empty year has no JavaScript errors');
  await ctx.close();
}

const tests = { '1': accountButton, '2': statistics2026, '3': legacyYearAndIncompleteFees, '4': emptyYear };
for (const [id, run] of Object.entries(tests)) {
  if (!ONLY || ONLY.includes(id)) await run();
}
await browser.close();
if (failures.length) {
  log('FAILURES:', failures.join(', '));
  process.exitCode = 1;
} else {
  log('All year-statistics browser checks passed.');
}
