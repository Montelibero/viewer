export const DEFAULT_STATS_YEAR = '2026';

const STROOP_SCALE = 10_000_000n;
const OFFER_TYPES = new Set(['manage_buy_offer', 'manage_sell_offer', 'create_passive_sell_offer']);
const SWAP_TYPES = new Set(['path_payment_strict_send', 'path_payment_strict_receive']);

export function yearBounds(year) {
  const value = String(year);
  if (!/^\d{4}$/.test(value)) throw new Error(`Invalid year: ${value}`);
  const numeric = Number(value);
  if (numeric < 1970 || numeric > 9998) throw new Error(`Invalid year: ${value}`);
  return {
    startTime: `${value}-01-01T00:00:00Z`,
    endTime: `${String(numeric + 1).padStart(4, '0')}-01-01T00:00:00Z`,
  };
}

function scaledAmount(value) {
  const text = String(value ?? '0').trim();
  const match = text.match(/^(-)?(\d+)(?:\.(\d{1,7}))?$/);
  if (!match) return 0n;
  const [, negative, integer, fraction = ''] = match;
  const scaled = BigInt(integer) * STROOP_SCALE + BigInt(fraction.padEnd(7, '0') || '0');
  return negative ? -scaled : scaled;
}

export function formatAmount(scaled) {
  let value = typeof scaled === 'bigint' ? scaled : scaledAmount(scaled);
  const negative = value < 0n;
  if (negative) value = -value;
  const integer = value / STROOP_SCALE;
  const fraction = (value % STROOP_SCALE).toString().padStart(7, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
}

function assetDetails(code, issuer, type) {
  if (type === 'native' || (!code && !issuer)) {
    return { key: 'native', code: 'XLM', issuer: null };
  }
  const normalizedCode = code || '?';
  const normalizedIssuer = issuer || '?';
  return {
    key: `${normalizedCode}:${normalizedIssuer}`,
    code: normalizedCode,
    issuer: normalizedIssuer,
  };
}

function operationAsset(op, prefix = '') {
  const suffix = prefix ? `${prefix}_` : '';
  return assetDetails(
    op[`${suffix}asset_code`],
    op[`${suffix}asset_issuer`],
    op[`${suffix}asset_type`],
  );
}

function increment(map, key, amount = 1) {
  map.set(key, (map.get(key) || 0) + amount);
}

function updateCounterparty(stats, id, direction) {
  if (!id || id === stats.accountId) return;
  const current = stats.counterparties.get(id) || { id, incoming: 0, outgoing: 0, total: 0 };
  current[direction] += 1;
  current.total += 1;
  stats.counterparties.set(id, current);
}

function updateFlow(stats, { from, to, sentAsset, sentAmount, receivedAsset, receivedAmount }) {
  const outgoing = from === stats.accountId;
  const incoming = to === stats.accountId;
  if (!outgoing && !incoming) return;

  const touchedAssets = new Map();
  if (outgoing) {
    const current = stats.flowAssets.get(sentAsset.key) || {
      ...sentAsset,
      count: 0,
      sent: 0n,
      received: 0n,
      net: 0n,
    };
    const amount = scaledAmount(sentAmount);
    current.sent += amount;
    current.sentCount = (current.sentCount || 0) + 1;
    current.net -= amount;
    touchedAssets.set(sentAsset.key, current);
    updateCounterparty(stats, to, 'outgoing');
  }
  if (incoming) {
    const current = touchedAssets.get(receivedAsset.key) || stats.flowAssets.get(receivedAsset.key) || {
      ...receivedAsset,
      count: 0,
      sent: 0n,
      received: 0n,
      net: 0n,
    };
    const amount = scaledAmount(receivedAmount);
    current.received += amount;
    current.receivedCount = (current.receivedCount || 0) + 1;
    current.net += amount;
    touchedAssets.set(receivedAsset.key, current);
    updateCounterparty(stats, from, 'incoming');
  }

  for (const [key, current] of touchedAssets) {
    current.count += 1;
    stats.flowAssets.set(key, current);
  }
}

function aggregateFee(stats, op) {
  const hash = op.transaction_hash || op.transaction?.hash;
  if (!hash) {
    stats.transactionsWithoutHash += 1;
    return;
  }
  stats.transactionsSeen.add(hash);
  // Another operation of the same transaction may carry the joined transaction
  // even when the first processed operation did not include it.
  if (stats.transactionsWithFeeData.has(hash)) return;

  const tx = op.transaction;
  const payer = tx?.fee_account || tx?.source_account;
  if (!tx || !/^\d+$/.test(String(tx.fee_charged ?? '')) || !payer) return;

  stats.transactionsWithFeeData.add(hash);
  if (payer === stats.accountId) {
    stats.feePaidTransactions.add(hash);
    stats.feesStroops += BigInt(tx.fee_charged);
  }
}

function aggregateOffer(stats, op) {
  stats.orders += 1;
  if (op.type === 'create_passive_sell_offer' || String(op.offer_id ?? '0') === '0') {
    stats.offersCreated += 1;
  } else if (scaledAmount(op.amount) === 0n) {
    stats.offersCancelled += 1;
  } else {
    stats.offersUpdated += 1;
  }
}

function aggregateSwap(stats, op) {
  stats.swaps += 1;
  const source = operationAsset(op, 'source');
  const destination = operationAsset(op);
  const key = `${source.key}->${destination.key}`;
  const current = stats.swapPairs.get(key) || { source, destination, count: 0 };
  current.count += 1;
  stats.swapPairs.set(key, current);
}

function aggregatePaymentAsset(stats, op) {
  const asset = operationAsset(op);
  const current = stats.paymentAssets.get(asset.key) || { ...asset, count: 0, amount: 0n };
  current.count += 1;
  current.amount += scaledAmount(op.amount);
  stats.paymentAssets.set(asset.key, current);
}

export function createYearStats(year, accountId) {
  yearBounds(year);
  const months = new Map();
  for (let month = 1; month <= 12; month++) {
    months.set(`${year}-${String(month).padStart(2, '0')}`, 0);
  }
  return {
    year: String(year),
    accountId,
    total: 0,
    failed: 0,
    orders: 0,
    swaps: 0,
    payments: 0,
    trustlines: 0,
    data: 0,
    offersCreated: 0,
    offersUpdated: 0,
    offersCancelled: 0,
    feesStroops: 0n,
    transactionsSeen: new Set(),
    transactionsWithFeeData: new Set(),
    feePaidTransactions: new Set(),
    transactionsWithoutHash: 0,
    months,
    dates: new Map(),
    daysOfWeek: new Map(),
    activeDates: new Set(),
    operationTypes: new Map(),
    counterparties: new Map(),
    paymentAssets: new Map(),
    flowAssets: new Map(),
    swapPairs: new Map(),
  };
}

export function addOperation(stats, op) {
  if (!op?.created_at) return;
  const date = op.created_at;
  const { startTime, endTime } = yearBounds(stats.year);
  if (date < startTime || date >= endTime) return;
  stats.total += 1;
  increment(stats.operationTypes, op.type || 'unknown');

  const month = date.slice(0, 7);
  const day = date.slice(0, 10);
  increment(stats.months, month);
  increment(stats.dates, day);
  const dayIndex = new Date(date).getUTCDay();
  increment(stats.daysOfWeek, dayIndex);
  stats.activeDates.add(day);

  aggregateFee(stats, op);

  if (op.transaction_successful === false) {
    stats.failed += 1;
    return;
  }

  if (OFFER_TYPES.has(op.type)) {
    aggregateOffer(stats, op);
    return;
  }

  if (SWAP_TYPES.has(op.type)) {
    aggregateSwap(stats, op);
    updateFlow(stats, {
      from: op.from || op.source_account,
      to: op.to,
      sentAsset: operationAsset(op, 'source'),
      sentAmount: op.source_amount,
      receivedAsset: operationAsset(op),
      receivedAmount: op.amount,
    });
    return;
  }

  if (op.type === 'payment') {
    stats.payments += 1;
    aggregatePaymentAsset(stats, op);
    const asset = operationAsset(op);
    updateFlow(stats, {
      from: op.from || op.source_account,
      to: op.to,
      sentAsset: asset,
      sentAmount: op.amount,
      receivedAsset: asset,
      receivedAmount: op.amount,
    });
    return;
  }

  if (op.type === 'change_trust') stats.trustlines += 1;
  if (op.type === 'manage_data') stats.data += 1;
}

function busiest(entries) {
  let result = null;
  for (const [key, count] of entries) {
    if (!result || count > result.count) result = { key, count };
  }
  return result?.count ? result : null;
}

function longestStreak(dates) {
  let longest = 0;
  let current = 0;
  let previous = null;
  for (const date of [...dates].sort()) {
    const time = Date.parse(`${date}T00:00:00Z`);
    current = previous !== null && time - previous === 86_400_000 ? current + 1 : 1;
    longest = Math.max(longest, current);
    previous = time;
  }
  return longest;
}

export function deriveYearStats(stats) {
  const feeComplete = stats.transactionsWithoutHash === 0
    && stats.transactionsWithFeeData.size === stats.transactionsSeen.size;
  return {
    busiestMonth: busiest(stats.months),
    busiestDate: busiest(stats.dates),
    favoriteDay: busiest(stats.daysOfWeek),
    activeDays: stats.activeDates.size,
    longestStreak: longestStreak(stats.activeDates),
    uniqueCounterparties: stats.counterparties.size,
    uniqueSwapPairs: stats.swapPairs.size,
    failureRate: stats.total ? (stats.failed / stats.total) * 100 : 0,
    feeComplete,
  };
}

// Aggregate as each page arrives, without retaining Horizon responses.
export function createYearReport(year, accountId) {
  const own = createYearStats(year, accountId);
  const incoming = createYearStats(year, accountId);
  const all = createYearStats(year, accountId);
  function add(op) {
    addOperation(all, op);
    const payment = op.type === 'payment' || SWAP_TYPES.has(op.type);
    const source = (payment && op.from) || op.source_account;
    if (source === accountId) {
      addOperation(own, op);
    } else if (payment && source && op.to === accountId && op.transaction_successful !== false) {
      addOperation(incoming, op);
    }
  }
  return { own, incoming, all, add };
}
