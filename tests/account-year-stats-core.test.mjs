import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addOperation,
  createYearStats,
  createYearReport,
  deriveYearStats,
  formatAmount,
  yearBounds,
} from '../site/js/account-year-stats-core.mjs';

const ACCOUNT = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BOB = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const CAROL = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const ISSUER = 'GIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIII';
const USD = { asset_code: 'USDC', asset_issuer: ISSUER, asset_type: 'credit_alphanum4' };
const EUR = { asset_code: 'EUR', asset_issuer: ISSUER, asset_type: 'credit_alphanum4' };
const NATIVE = { asset_type: 'native' };
let operationId = 0;

function operation(overrides = {}) {
  operationId += 1;
  return {
    id: String(operationId),
    created_at: '2026-06-15T12:00:00Z',
    transaction_successful: true,
    transaction_hash: `hash-${operationId}`,
    type: 'payment',
    ...overrides,
  };
}

function joinedFee(hash, feeCharged, payer = ACCOUNT) {
  return {
    hash,
    fee_charged: String(feeCharged),
    fee_account: payer,
    source_account: payer,
  };
}

test('year bounds use an inclusive start and exclusive end', () => {
  assert.deepEqual(yearBounds('2026'), {
    startTime: '2026-01-01T00:00:00Z',
    endTime: '2027-01-01T00:00:00Z',
  });
  assert.throws(() => yearBounds('26'), /Invalid year/);
});

test('formatAmount preserves decimal values and large integers', () => {
  assert.equal(formatAmount(100_000_000_000_000_000_000n), '10000000000000');
  assert.equal(formatAmount(-123_450_000n), '-12.345');
  assert.equal(formatAmount(1n), '0.0000001');
  assert.equal(formatAmount(0n), '0');
});

test('empty statistics contain all twelve months and neutral derived values', () => {
  const stats = createYearStats('2026', ACCOUNT);
  const derived = deriveYearStats(stats);
  assert.equal(stats.months.size, 12);
  assert.equal(derived.busiestMonth, null);
  assert.equal(derived.busiestDate, null);
  assert.equal(derived.activeDays, 0);
  assert.equal(derived.longestStreak, 0);
  assert.equal(derived.failureRate, 0);
  assert.equal(derived.feeComplete, true);
});

test('operations outside the selected year do not affect statistics', () => {
  const stats = createYearStats('2026', ACCOUNT);
  for (const created_at of ['2025-12-31T23:59:59Z', '2027-01-01T00:00:00Z']) {
    addOperation(stats, operation({ created_at }));
  }
  addOperation(stats, operation({ created_at: '2026-01-01T00:00:00Z' }));
  addOperation(stats, operation({ created_at: '2026-12-31T23:59:59Z' }));
  assert.equal(stats.total, 2);
  assert.equal(stats.months.get('2026-01'), 1);
  assert.equal(stats.months.get('2026-12'), 1);
});

test('payment and path-payment flows are exact and directional', () => {
  const stats = createYearStats('2026', ACCOUNT);
  addOperation(stats, operation({
    ...USD,
    from: ACCOUNT,
    to: BOB,
    amount: '0.1000000',
  }));
  addOperation(stats, operation({
    ...USD,
    from: BOB,
    to: ACCOUNT,
    amount: '0.2000000',
  }));
  addOperation(stats, operation({
    ...NATIVE,
    from: BOB,
    to: ACCOUNT,
    amount: '2.0000000',
  }));
  addOperation(stats, operation({
    type: 'path_payment_strict_send',
    ...USD,
    source_asset_code: USD.asset_code,
    source_asset_issuer: USD.asset_issuer,
    source_asset_type: USD.asset_type,
    source_amount: '3.2500000',
    asset_code: NATIVE.asset_code,
    asset_type: 'native',
    amount: '7.0000000',
    from: ACCOUNT,
    to: CAROL,
  }));
  addOperation(stats, operation({
    type: 'path_payment_strict_receive',
    ...USD,
    source_asset_code: EUR.asset_code,
    source_asset_issuer: EUR.asset_issuer,
    source_asset_type: EUR.asset_type,
    source_amount: '1.0000000',
    amount: '4.5000000',
    from: CAROL,
    to: ACCOUNT,
  }));
  addOperation(stats, operation({
    ...USD,
    from: ACCOUNT,
    to: ACCOUNT,
    amount: '1.0000000',
  }));

  const usd = stats.flowAssets.get(`USDC:${ISSUER}`);
  assert.equal(formatAmount(usd.sent), '4.35');
  assert.equal(formatAmount(usd.received), '5.7');
  assert.equal(formatAmount(usd.net), '1.35');
  assert.equal(usd.count, 5);
  assert.equal(formatAmount(stats.flowAssets.get('native').received), '2');
  assert.equal(stats.payments, 4);
  assert.equal(stats.swaps, 2);
  assert.equal(deriveYearStats(stats).uniqueCounterparties, 2);
  assert.equal(stats.counterparties.get(BOB).incoming, 2);
  assert.equal(stats.counterparties.get(BOB).outgoing, 1);
  assert.equal(stats.counterparties.get(CAROL).total, 2);
});

test('fees use the actual payer, include failed transactions and count each hash once', () => {
  const stats = createYearStats('2026', ACCOUNT);
  addOperation(stats, operation({
    transaction_hash: 'multi',
    transaction: joinedFee('multi', 100),
  }));
  addOperation(stats, operation({
    type: 'manage_data',
    transaction_hash: 'multi',
    transaction: joinedFee('multi', 100),
  }));
  addOperation(stats, operation({
    transaction_hash: 'failed',
    transaction_successful: false,
    transaction: joinedFee('failed', 50),
  }));
  addOperation(stats, operation({
    transaction_hash: 'other-payer',
    transaction: joinedFee('other-payer', 999, BOB),
  }));
  addOperation(stats, operation({ transaction_hash: 'joined-later', transaction: undefined }));
  addOperation(stats, operation({
    transaction_hash: 'joined-later',
    transaction: joinedFee('joined-later', 70),
  }));
  addOperation(stats, operation({ transaction_hash: undefined, transaction: undefined }));

  assert.equal(stats.feesStroops, 220n);
  assert.equal(stats.feePaidTransactions.size, 3);
  assert.equal(stats.transactionsSeen.size, 4);
  assert.equal(deriveYearStats(stats).feeComplete, false);
  assert.equal(stats.failed, 1);
});

test('offer lifecycle and unique swap pairs are aggregated only for successful operations', () => {
  const stats = createYearStats('2026', ACCOUNT);
  const base = { source_account: ACCOUNT, from: ACCOUNT, to: BOB };
  addOperation(stats, operation({ ...base, type: 'manage_sell_offer', offer_id: '0', amount: '5' }));
  addOperation(stats, operation({ ...base, type: 'manage_buy_offer', offer_id: '12', amount: '2' }));
  addOperation(stats, operation({ ...base, type: 'manage_sell_offer', offer_id: '12', amount: '0.0000000' }));
  addOperation(stats, operation({ ...base, type: 'create_passive_sell_offer', offer_id: '99', amount: '1' }));
  addOperation(stats, operation({
    ...base,
    type: 'path_payment_strict_send',
    ...USD,
    source_asset_code: USD.asset_code,
    source_asset_issuer: USD.asset_issuer,
    source_asset_type: USD.asset_type,
    asset_type: 'native',
    source_amount: '1',
    amount: '2',
  }));
  addOperation(stats, operation({
    ...base,
    type: 'path_payment_strict_receive',
    ...USD,
    source_asset_type: 'native',
    source_amount: '2',
    amount: '1',
  }));
  addOperation(stats, operation({ ...base, type: 'manage_sell_offer', offer_id: '0', amount: '5', transaction_successful: false }));

  assert.equal(stats.orders, 4);
  assert.equal(stats.offersCreated, 2);
  assert.equal(stats.offersUpdated, 1);
  assert.equal(stats.offersCancelled, 1);
  assert.equal(deriveYearStats(stats).uniqueSwapPairs, 2);
});

test('activity, operation types, failure rate and streaks use UTC dates', () => {
  const stats = createYearStats('2026', ACCOUNT);
  const dates = [
    '2026-01-01T23:30:00Z',
    '2026-01-02T00:15:00Z',
    '2026-01-02T23:59:59Z',
    '2026-01-03T00:00:00Z',
    '2026-02-01T12:00:00Z',
  ];
  dates.forEach((created_at, index) => addOperation(stats, operation({
    created_at,
    type: index % 2 ? 'manage_data' : 'payment',
    transaction_successful: index !== 4,
  })));
  const derived = deriveYearStats(stats);
  assert.deepEqual(derived.busiestMonth, { key: '2026-01', count: 4 });
  assert.deepEqual(derived.busiestDate, { key: '2026-01-02', count: 2 });
  assert.equal(derived.activeDays, 4);
  assert.equal(derived.longestStreak, 3);
  assert.equal(derived.failureRate, 20);
  assert.equal(stats.operationTypes.get('payment'), 3);
  assert.equal(stats.operationTypes.get('manage_data'), 2);
});

test('incoming payments do not extend personal streaks or change recipient rankings', () => {
  const report = createYearReport('2026', ACCOUNT);
  for (const day of [1, 2, 3]) {
    const from = day === 2 ? BOB : ACCOUNT;
    report.add(operation({ ...NATIVE, from, to: from === BOB ? ACCOUNT : CAROL,
      amount: '3', created_at: '2026-01-0' + day + 'T12:00:00Z' }));
  }
  assert.equal(deriveYearStats(report.own).longestStreak, 1);
  assert.equal(deriveYearStats(report.all).longestStreak, 3);
  assert.equal(report.incoming.total, 1);
  assert.equal(report.own.counterparties.has(BOB), false);
  assert.equal(report.all.flowAssets.get('native').sentCount, 2);
  assert.equal(report.all.flowAssets.get('native').receivedCount, 1);
});

test('self swaps are personal, failed receipts are not incoming, and operation source wins', () => {
  const report = createYearReport('2026', ACCOUNT);
  report.add(operation({ ...USD, type: 'path_payment_strict_send', source_asset_type: 'native',
    from: ACCOUNT, to: ACCOUNT, amount: '4', source_amount: '2' }));
  report.add(operation({ from: BOB, to: ACCOUNT, transaction_successful: false }));
  report.add(operation({ type: 'manage_data', source_account: ACCOUNT, transaction: joinedFee('x', 100, BOB) }));
  assert.equal(report.all.total, 3);
  assert.equal(report.own.total, 2);
  assert.equal(report.own.swaps, 1);
  assert.equal(report.incoming.total, 0);
  assert.equal(report.own.counterparties.size, 0);
});
