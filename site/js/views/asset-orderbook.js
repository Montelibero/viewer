import { getHorizonURL, shorten, cachedFetchJson } from '../common.js';
import { mountPairBar } from '../pair-bar.js';

const horizonBase = getHorizonURL();
// Horizon answers are reused for a while (the page shows their time and has a "Refresh" button)
const CACHE_MS = { book: 30 * 1000, quote: 60 * 1000, pool: 5 * 60 * 1000, maxAge: 10 * 60 * 1000 };

let alive = true;
let runId = 0; // generation of the latest load, shared by all visits of this view
let visitSeq = 0; // the current visit of this view (the pair bar keeps working across its loads)
let liveCharts = []; // created by the current view, destroyed on cleanup

/** Stops in-flight loads and frees the charts when the router swaps the view. */
export function cleanup() {
    alive = false;
    liveCharts.forEach((chart) => chart.destroy());
    liveCharts = [];
}

const FIAT_CODES = new Set(['USD', 'USDC', 'USDT', 'EUR', 'EURC', 'GBP', 'JPY', 'AUD', 'CHF', 'CAD', 'BRL', 'MXN', 'CNY', 'HKD']);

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

export async function init(params, i18n) {
    const { t } = i18n;
    const [assetParam] = params;
    alive = true;
    runId++; // invalidates whatever a previous visit left in flight
    const visit = ++visitSeq;
    const isCurrent = (run) => alive && run === runId;

    let baseCode = '';
    let baseIssuer = '';

    if (assetParam === 'XLM') {
        baseCode = 'XLM';
    } else {
        const idx = assetParam.lastIndexOf('-');
        if (idx > 0) {
            baseCode = assetParam.slice(0, idx);
            baseIssuer = assetParam.slice(idx + 1);
        }
    }

    const btnBack = document.getElementById('btn-back');
    const baseCodeDisplay = document.getElementById('base-code-display');
    const pairBar = document.getElementById('pair-bar');
    const btnRefresh = document.getElementById('btn-refresh');
    const dataAsOf = document.getElementById('data-as-of');
    const container = document.getElementById('orderbook-container');
    const errorBox = document.getElementById('error-box');
    const errorMsg = document.getElementById('error-message');
    const bidsBody = document.getElementById('bids-body');
    const asksBody = document.getElementById('asks-body');
    const spreadEl = document.getElementById('orderbook-spread');
    const spreadPriceEl = document.getElementById('spread-price');
    const spreadPercentEl = document.getElementById('spread-percent');
    const obBaseCode = document.getElementById('ob-base-code');
    const obCounterCode = document.getElementById('ob-counter-code');
    const obTotalCode = document.getElementById('ob-total-code');
    const priceStepSelect = document.getElementById('price-step-select');
    const swapBaseLabel = document.getElementById('swap-base-label');
    const swapCounterLabel = document.getElementById('swap-counter-label');
    const swapSellBody = document.getElementById('swap-sell-body');
    const swapBuyBody = document.getElementById('swap-buy-body');
    const swapNote = document.getElementById('swap-note');

    if (btnBack) btnBack.href = `/asset/${encodeURIComponent(assetParam)}`;
    if (baseCodeDisplay) baseCodeDisplay.textContent = shorten(baseCode);

    let currentCounter = null;
    let lastBids = [];
    let lastAsks = [];
    const TOP_LEVELS = 30;
    const LEVEL_BARS = 20;
    const LOG_EPS = 0.000001;
    const chartPalette = {
        bidLine: '#20b96b',
        bidFill: 'rgba(32, 185, 107, 0.2)',
        askLine: '#ff4f6d',
        askFill: 'rgba(255, 79, 109, 0.2)',
        bidBar: 'rgba(32, 185, 107, 0.55)',
        askBar: 'rgba(255, 79, 109, 0.55)'
    };
    const logToggles = {
        depth5: document.getElementById('depth-log-5')
    };
    const xBalanceToggle6 = document.getElementById('depth-x-balance-6');

    const root = document.querySelector('.book-view');
    const get = id => root.querySelector('#' + id);
    const tabs = root.querySelectorAll('[data-book]');
    const sides = root.querySelectorAll('[data-side]');
    let side = 'all';
    let chartLoad;
    const format = new Intl.NumberFormat(i18n.lang(), { maximumFractionDigits: 7 });

    get('book-theme').onclick = () => {
      const html = document.documentElement;
      const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      html.dataset.theme = dark ? 'light' : 'dark';
    };

    async function drawDepth(run = runId) {
      if (get('book-depth').hidden) return;
      const status = get('chart-status');
      if (!lastBids.length && !lastAsks.length) {
        destroyCharts();
        status.textContent = t('empty');
        return;
      }
      status.textContent = t('loading');
      try {
        chartLoad ??= loadChartJs();
        await chartLoad;
        if (!isCurrent(run) || get('book-depth').hidden) return;
        renderCharts(lastBids, lastAsks);
        status.textContent = '';
      } catch {
        chartLoad = null;
        status.textContent = t('chart-error');
      }
    }

    function showSide() {
      asksBody.parentElement.hidden = side === 'bids';
      bidsBody.parentElement.hidden = side === 'asks';
      get('book-empty').hidden = (side !== 'asks' && lastBids.length > 0) ||
        (side !== 'bids' && lastAsks.length > 0);
      get('level-info').textContent = '';
      const scroll = spreadEl.parentElement;
      scroll.scrollTop = spreadEl.offsetTop - (scroll.clientHeight - spreadEl.offsetHeight) / 2;
    }

    for (const tab of tabs) {
      tab.onclick = () => {
        for (const button of tabs) {
          button.setAttribute('aria-pressed', String(button === tab));
          get('book-' + button.dataset.book).hidden = button !== tab;
        }
        if (tab.dataset.book === 'depth') drawDepth();
        if (tab.dataset.book === 'levels') showSide();
      };
    }
    for (const button of sides) {
      button.onclick = () => {
        side = button.dataset.side;
        for (const other of sides) other.setAttribute('aria-pressed', String(other === button));
        showSide();
      };
    }

    function showError(msg) {
        if (errorMsg) errorMsg.textContent = msg;
        if (errorBox) errorBox.classList.remove('is-hidden');
    }

    function clearError() {
        if (errorBox) errorBox.classList.add('is-hidden');
    }

    // Pair selector, manual input, swap and the page tabs; the URL is kept by the bar
    mountPairBar(pairBar, {
        baseCode,
        baseIssuer,
        page: 'orderbook',
        t,
        onChange: (counter) => {
            if (!alive || visit !== visitSeq) return; // the user already left this view
            triggerLoad(counter);
        },
    });

    if (btnRefresh) {
        btnRefresh.addEventListener('click', () => loadData(true));
    }

    Object.values(logToggles).forEach(toggle => {
        if (!toggle) return;
        toggle.addEventListener('change', () => {
            if (lastBids.length || lastAsks.length) {
                drawDepth();
            }
        });
    });

    if (priceStepSelect) {
        priceStepSelect.addEventListener('change', () => {
            if (lastBids.length || lastAsks.length) {
                renderOrderbookTables(lastBids, lastAsks);
            }
        });
    }
    if (xBalanceToggle6) {
        xBalanceToggle6.addEventListener('change', () => {
            if (lastBids.length || lastAsks.length) {
                drawDepth();
            }
        });
    }

    function triggerLoad(counter) {
        currentCounter = counter;
        btnRefresh.disabled = false;
        baseCodeDisplay.textContent = baseCode + ' / ' + counter.code;
        container.classList.add('is-hidden');
        dataAsOf.textContent = t('loading');
        const assets = get('book-assets');
        assets.replaceChildren();
        for (const asset of [{ code: baseCode, issuer: baseIssuer }, counter]) {
          const line = document.createElement('p');
          line.textContent = asset.code;
          if (asset.issuer) {
            const issuer = document.createElement('a');
            issuer.href = '/account/' + encodeURIComponent(asset.issuer);
            issuer.textContent = asset.issuer;
            line.append(' · ', issuer);
          }
          assets.append(line);
        }
        loadData();
    }

    /** `force` bypasses the cache (the "Refresh" button). */
    async function loadData(force = false) {
        if (!currentCounter) return;
        const run = ++runId;
        clearError();
        if (btnRefresh) btnRefresh.classList.add('is-loading');

        try {

            const params = new URLSearchParams();
            if (baseCode === 'XLM') {
                params.set('selling_asset_type', 'native');
            } else {
                params.set('selling_asset_code', baseCode);
                params.set('selling_asset_issuer', baseIssuer);
                params.set('selling_asset_type', baseCode.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12');
            }

            if (currentCounter.code === 'XLM') {
                params.set('buying_asset_type', 'native');
            } else {
                params.set('buying_asset_code', currentCounter.code);
                params.set('buying_asset_issuer', currentCounter.issuer);
                params.set('buying_asset_type', currentCounter.code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12');
            }
            params.set('limit', 200);

            const url = `${horizonBase}/order_book?${params.toString()}`;
            const entry = await cachedFetchJson(url, { ttlMs: CACHE_MS.book, maxAgeMs: CACHE_MS.maxAge, force });
            if (!isCurrent(run)) return;
            const data = entry.data;
            container.classList.remove('is-hidden');
            renderDataAsOf(entry);

            // In Stellar, orderbook bids return the amount of the counter asset.
            // We convert it to base asset here so the rest of the UI can treat
            // bids and asks amounts identically (as base asset volume).
            const normalizedBids = (data.bids || []).map(bid => {
                const price = parseFloat(bid.price);
                const amount = parseFloat(bid.amount);
                const baseAmount = price > 0 ? (amount / price) : 0;
                return { ...bid, amount: baseAmount, value: amount };
            });

            renderOrderbook(normalizedBids, data.asks || [], force, run);

        } catch (e) {
            console.error(e);
            if (isCurrent(run)) {
              if (container.classList.contains('is-hidden')) dataAsOf.textContent = '';
              showError(t('error-load'));
            }
        } finally {
            if (isCurrent(run) && btnRefresh) btnRefresh.classList.remove('is-loading');
        }
    }

    function renderDataAsOf(entry) {
        if (!dataAsOf) return;
        const time = new Date(entry.time).toLocaleTimeString(i18n.lang(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        dataAsOf.textContent = entry.failed ? t('stale-data', { time }) : t('data-as-of', { time });
        dataAsOf.classList.toggle('has-text-danger', Boolean(entry.failed));
    }

    function renderOrderbook(bids, asks, force = false, run = runId) {
        lastBids = bids;
        lastAsks = asks;

        // Update column headers
        if (obBaseCode) obBaseCode.textContent = shorten(baseCode);
        if (obCounterCode) obCounterCode.textContent = currentCounter ? shorten(currentCounter.code) : '';
        if (obTotalCode) obTotalCode.textContent = currentCounter ? shorten(currentCounter.code) : '';

        renderOrderbookTables(bids, asks);
        drawDepth(run);
        renderSwapQuotes(bids, asks, force, run);
        renderPoolForPair(force, run);
    }

    async function renderPoolForPair(force = false, run = runId) {
        const box = document.getElementById('pool-box');
        const content = document.getElementById('pool-content');
        if (!box || !content || !currentCounter) return;
        box.classList.add('is-hidden');
        const poolStatus = get('pool-status');
        poolStatus.textContent = t('loading');

        const baseAsset = getAssetDetails(baseCode, baseIssuer);
        const counterAsset = getAssetDetails(currentCounter.code, currentCounter.issuer);
        const toReserveId = (a) => a.type === 'native' ? 'native' : `${a.code}:${a.issuer}`;
        const baseId = toReserveId(baseAsset);
        const counterId = toReserveId(counterAsset);

        try {
            const url = `${horizonBase}/liquidity_pools?reserves=${encodeURIComponent(`${baseId},${counterId}`)}&limit=5`;
            const entry = await cachedFetchJson(url, { ttlMs: CACHE_MS.pool, maxAgeMs: CACHE_MS.maxAge, force });
            if (!isCurrent(run)) return;
            const pools = entry.data?._embedded?.records || [];
            poolStatus.textContent = t('no-pool');
            if (!pools.length) return;

            // Pick the pool with the largest reserve of the base asset (the cached array stays as it is)
            const pool = [...pools].sort((a, b) => {
                const aRes = (a.reserves || []).find(r => r.asset === baseId);
                const bRes = (b.reserves || []).find(r => r.asset === baseId);
                return parseFloat(bRes?.amount || 0) - parseFloat(aRes?.amount || 0);
            })[0];
            const reserves = pool.reserves || [];
            const baseRes = reserves.find(r => r.asset === baseId);
            const counterRes = reserves.find(r => r.asset === counterId);
            if (!baseRes || !counterRes) return;

            const baseAmt = parseFloat(baseRes.amount);
            const counterAmt = parseFloat(counterRes.amount);
            const hasLiquidity = baseAmt > 0 && counterAmt > 0;

            const link = `<a class="is-mono" href="/pool/${pool.id}">${shorten(pool.id)}</a>`;
            const reservesHtml = `
                <div class="is-size-7">
                    ${formatNumber(baseAmt, { maximumFractionDigits: 7 })} ${baseAsset.code}
                    &nbsp;·&nbsp;
                    ${formatNumber(counterAmt, { maximumFractionDigits: 7 })} ${counterAsset.code}
                </div>
            `;
            const priceHtml = hasLiquidity ? `
                <div class="is-mono is-size-7 has-text-success mt-2">
                    1 ${baseAsset.code} = ${formatNumber(counterAmt / baseAmt, { maximumFractionDigits: 7 })} ${counterAsset.code}
                </div>
                <div class="is-mono is-size-7 has-text-danger">
                    1 ${counterAsset.code} = ${formatNumber(baseAmt / counterAmt, { maximumFractionDigits: 7 })} ${baseAsset.code}
                </div>
            ` : '';

            content.innerHTML = `
                <div><strong>${t('pool-label') || 'Pool'}:</strong> ${link}</div>
                ${reservesHtml}
                ${priceHtml}
            `;
            poolStatus.textContent = '';
            box.classList.remove('is-hidden');
        } catch (e) {
            if (isCurrent(run)) poolStatus.textContent = t('pool-error');
            console.warn('pool lookup failed', e);
        }
    }

    function getPriceStep() {
        if (!priceStepSelect) return 0;
        return parseFloat(priceStepSelect.value) || 0;
    }

    function calculateAutoStep(bids, asks) {
        // Get best bid and ask prices
        const bestBid = bids.length > 0 ? parseFloat(bids[0].price) : 0;
        const bestAsk = asks.length > 0 ? parseFloat(asks[0].price) : 0;
        const midPrice = (bestBid && bestAsk) ? (bestBid + bestAsk) / 2 : (bestBid || bestAsk);

        if (!midPrice) return 0.01;

        // Calculate step as ~0.5-1% of price, rounded to nice number
        const rawStep = midPrice * 0.005;
        const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
        const normalized = rawStep / magnitude;

        // Round to 1, 2, or 5
        let nice;
        if (normalized < 1.5) nice = 1;
        else if (normalized < 3.5) nice = 2;
        else if (normalized < 7.5) nice = 5;
        else nice = 10;

        return nice * magnitude;
    }

    function groupOrdersByPrice(list, step, isBid) {
        if (step <= 0 || list.length === 0) return list;

        const groups = new Map();

        list.forEach(item => {
            const price = parseFloat(item.price);
            const amount = parseFloat(item.amount);

            // Keep the original quote value even when the displayed price is grouped.
            const value = item.value ?? amount * price;
            // Round price to step
            // For bids: round down (floor) - buyer wants lower price
            // For asks: round up (ceil) - seller wants higher price
            let groupPrice;
            if (isBid) {
                groupPrice = Math.floor(price / step + 1e-9) * step;
            } else {
                groupPrice = Math.ceil(price / step - 1e-9) * step;
            }

            // A coarse step must not turn a positive bid into a zero price.
            if (groupPrice <= 0) groupPrice = price;
            const key = groupPrice.toFixed(10);
            if (groups.has(key)) {
                const existing = groups.get(key);
                existing.value += value;
                existing.amount = (parseFloat(existing.amount) + amount).toString();
            } else {
                groups.set(key, {
                    value,
                    price: groupPrice.toString(),
                    amount: amount.toString()
                });
            }
        });

        // Convert back to array and sort
        const result = Array.from(groups.values());
        if (isBid) {
            result.sort((a, b) => parseFloat(b.price) - parseFloat(a.price));
        } else {
            result.sort((a, b) => parseFloat(a.price) - parseFloat(b.price));
        }

        return result;
    }

    function renderOrderbookTables(bids, asks) {
        let step = getPriceStep();
        if (step === 0) {
            step = calculateAutoStep(bids, asks);
        }

        const groupedBids = groupOrdersByPrice(bids, step, true);
        const groupedAsks = groupOrdersByPrice(asks, step, false);

        // Calculate max totals for depth bars
        const bidTotals = calculateTotals(groupedBids);
        const askTotals = calculateTotals(groupedAsks);
        const maxBidTotal = bidTotals.length > 0 ? bidTotals[bidTotals.length - 1] : 0;
        const maxAskTotal = askTotals.length > 0 ? askTotals[askTotals.length - 1] : 0;
        const maxTotal = Math.max(maxBidTotal, maxAskTotal);

        // Render asks (reversed so best ask is at bottom, near spread)
        renderTable(groupedAsks, asksBody, false, maxTotal, true);
        // Render bids (normal order, best bid at top, near spread)
        renderTable(groupedBids, bidsBody, true, maxTotal, false);

        // Update spread display (use original data for accurate spread)
        renderSpread(bids, asks);
        const total = maxBidTotal + maxAskTotal;
        get('book-ratio').hidden = !total;
        if (total) {
          const buy = 100 * maxBidTotal / total;
          get('bid-share').textContent = t('bids') + ' ' + buy.toFixed(1) + '%';
          get('ask-share').textContent = t('asks') + ' ' + (100 - buy).toFixed(1) + '%';
          root.querySelector('.book-track div').style.width = buy + '%';
        }
        showSide();
    }

    function calculateTotals(list) {
        const totals = [];
        let sum = 0;
        list.forEach(item => {
            const amount = parseFloat(item.amount);
            const price = parseFloat(item.price);
            sum += item.value ?? amount * price;
            totals.push(sum);
        });
        return totals;
    }

    function renderSpread(bids, asks) {
        if (!spreadPriceEl || !spreadPercentEl) return;

        const bestBid = bids.length > 0 ? parseFloat(bids[0].price) : null;
        const bestAsk = asks.length > 0 ? parseFloat(asks[0].price) : null;

        get('best-bid').textContent = bestBid ? bestBid.toFixed(7) : '—';
        get('best-ask').textContent = bestAsk ? bestAsk.toFixed(7) : '—';
        if (bestBid && bestAsk) {
            const midPrice = (bestBid + bestAsk) / 2;
            const spreadPercent = ((bestAsk - bestBid) / midPrice) * 100;

            spreadPriceEl.textContent = midPrice.toFixed(7);
            spreadPercentEl.textContent = `${spreadPercent.toFixed(2)}%`;
        } else {
            spreadPriceEl.textContent = '—';
            spreadPercentEl.textContent = '—';
        }
        get('book-mid').textContent = spreadPriceEl.textContent;
        get('book-spread').textContent = spreadPercentEl.textContent;
    }

    function renderTable(list, tbody, isBid, maxTotal, reverse) {
        tbody.innerHTML = '';

        // Calculate per-row totals and cumulative for depth bars
        const rows = [];
        let cumSum = 0;
        list.forEach(item => {
            const amount = parseFloat(item.amount);
            const price = parseFloat(item.price);
            const total = item.value ?? amount * price;
            cumSum += total;
            rows.push({ amount, price, total, cumSum });
        });

        // Reverse for asks so best ask (lowest price) appears at bottom
        if (reverse) {
            rows.reverse();
        }

        rows.forEach(item => {
            const row = document.createElement('tr');
            row.className = 'orderbook-row';

            // Depth bar via CSS gradient background on the row
            const depthPercent = maxTotal > 0 ? (item.cumSum / maxTotal) * 100 : 0;
            const bgColor = isBid ? 'rgba(32, 185, 107, 0.15)' : 'rgba(255, 79, 109, 0.15)';
            row.style.background = `linear-gradient(to left, ${bgColor} ${depthPercent}%, transparent ${depthPercent}%)`;

            // Amount column
            const aCell = document.createElement('td');
            aCell.className = 'has-text-right is-mono';
            aCell.textContent = item.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 7 });

            // Price column (colored)
            const pCell = document.createElement('td');
            pCell.className = 'is-mono has-text-weight-semibold';
            pCell.classList.add(isBid ? 'has-text-success' : 'has-text-danger');
            pCell.textContent = item.price.toFixed(7);

            const tCell = document.createElement('td');
            tCell.className = 'has-text-right is-mono';
            tCell.textContent = format.format(item.cumSum);

            const priceButton = document.createElement('button');
            priceButton.textContent = pCell.textContent;
            pCell.replaceChildren(priceButton);
            row.onclick = () => {
              get('level-info').textContent = t('level-value') + ' · ' +
                format.format(item.amount) + ' ' + baseCode + ' / ' +
                format.format(item.total) + ' ' + currentCounter.code;
            };
            row.append(pCell, aCell, tCell);
            tbody.appendChild(row);
        });
    }

    function parseLevels(list) {
        return list.map(item => {
            const price = parseFloat(item.price);
            const amount = parseFloat(item.amount);
            if (Number.isNaN(price) || Number.isNaN(amount)) return null;
            return { price, amount, value: price * amount };
        }).filter(Boolean);
    }

    function sortLevels(levels, side) {
        const sorted = [...levels];
        if (side === 'bid') {
            sorted.sort((a, b) => b.price - a.price);
        } else {
            sorted.sort((a, b) => a.price - b.price);
        }
        return sorted;
    }

    function sliceLevels(levels, side, limit) {
        return sortLevels(levels, side).slice(0, limit);
    }

    function accumulate(levels, side) {
        const sorted = sortLevels(levels, side);
        let sum = 0;
        let sumValue = 0;
        return sorted.map(level => {
            sum += level.amount;
            sumValue += level.value;
            return { level, sum, sumValue };
        });
    }

    function toPoints(accum, xMapper, yMapper, sortByX = false) {
        const points = accum.map(item => {
            const x = xMapper(item);
            const y = yMapper(item);
            if (Number.isNaN(x) || Number.isNaN(y)) return null;
            return { x, y };
        }).filter(Boolean);
        if (sortByX) points.sort((a, b) => a.x - b.x);
        return points;
    }

    function isLogEnabled(toggle) {
        return Boolean(toggle && toggle.checked);
    }

    function clampLogValue(value) {
        if (!Number.isFinite(value)) return value;
        return value <= 0 ? LOG_EPS : value;
    }

    function clampLogSeries(values, isLog) {
        if (!isLog) return values;
        return values.map(value => clampLogValue(value));
    }

    function pickBestPrice(levels, side) {
        return levels.reduce((best, level) => {
            if (best === null) return level.price;
            return side === 'bid' ? Math.max(best, level.price) : Math.min(best, level.price);
        }, null);
    }

    function destroyCharts() {
        liveCharts.forEach(item => item.destroy());
        liveCharts = [];
    }

    function makeDepthDataset(label, points, color, fillColor, options = {}) {
        return {
            label,
            data: points,
            borderColor: color,
            backgroundColor: fillColor,
            fill: options.fill ?? true,
            stepped: options.stepped ?? false,
            tension: options.tension ?? 0,
            pointRadius: options.pointRadius ?? 0,
            borderWidth: 2
        };
    }

    function createLineChart(id, datasets, options = {}) {
        const ctx = document.getElementById(id);
        if (!ctx) return;
        const chart = new Chart(ctx, {
            type: 'line',
            data: { datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    intersect: false,
                    mode: 'index'
                },
                scales: {
                    x: {
                        type: options.xType || 'linear',
                        title: options.xTitle ? { display: true, text: options.xTitle } : undefined,
                        max: options.xMax
                    },
                    y: {
                        type: options.yType || 'linear',
                        title: options.yTitle ? { display: true, text: options.yTitle } : undefined,
                        suggestedMin: options.yMin,
                        suggestedMax: options.yMax
                    }
                },
                plugins: {
                    legend: { position: 'top' },
                    tooltip: {
                        callbacks: {
                            label: options.tooltipFormatter || ((ctx) => {
                                const value = ctx.parsed?.y;
                                return `${ctx.dataset.label}: ${formatNumber(value, { maximumFractionDigits: 6 })}`;
                            })
                        }
                    }
                }
            }
        });
        liveCharts.push(chart);
    }

    function createBarChart(id, labels, datasets, options = {}) {
        const ctx = document.getElementById(id);
        if (!ctx) return;
        const chart = new Chart(ctx, {
            type: 'bar',
            data: { labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: {
                        title: { display: true, text: 'Level' }
                    },
                    y: {
                        type: options.yType || 'linear',
                        beginAtZero: options.yType !== 'logarithmic',
                        title: options.yTitle ? { display: true, text: options.yTitle } : undefined
                    }
                },
                plugins: {
                    legend: { position: 'top' },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => `${ctx.dataset.label}: ${formatNumber(ctx.parsed.y, { maximumFractionDigits: 6 })}`
                        }
                    }
                }
            }
        });
        liveCharts.push(chart);
    }

    function renderCharts(bids, asks) {
        destroyCharts();

        const bidLevels = parseLevels(bids);
        const askLevels = parseLevels(asks);
        const topBids = sliceLevels(bidLevels, 'bid', TOP_LEVELS);
        const topAsks = sliceLevels(askLevels, 'ask', TOP_LEVELS);
        const bidAccum = accumulate(topBids, 'bid');
        const askAccum = accumulate(topAsks, 'ask');

        const bidsLabel = t('bids');
        const asksLabel = t('asks');
        const volumeLabel = `${t('amount')} (${baseCode})`;
        const logDepth5 = isLogEnabled(logToggles.depth5);

        const barBidLevels = sliceLevels(bidLevels, 'bid', LEVEL_BARS);
        const barAskLevels = sliceLevels(askLevels, 'ask', LEVEL_BARS);
        const barDepth = Math.max(barBidLevels.length, barAskLevels.length);
        const barLabels = [];
        for (let i = barDepth; i >= 1; i -= 1) barLabels.push(`-${i}`);
        barLabels.push('0');
        for (let i = 1; i <= barDepth; i += 1) barLabels.push(`${i}`);

        const barSize = barLabels.length || 1;
        const bidSeries = Array(barSize).fill(null);
        const askSeries = Array(barSize).fill(null);

        barBidLevels.forEach((level, idx) => {
            const position = barDepth - 1 - idx;
            if (position >= 0 && position < bidSeries.length) bidSeries[position] = level.amount;
        });
        barAskLevels.forEach((level, idx) => {
            const position = barDepth + 1 + idx;
            if (position >= 0 && position < askSeries.length) askSeries[position] = level.amount;
        });

        const barBidAmounts = clampLogSeries(bidSeries, logDepth5);
        const barAskAmounts = clampLogSeries(askSeries, logDepth5);
        createBarChart('depth-chart-5', barLabels, [
            {
                label: bidsLabel,
                data: barBidAmounts,
                backgroundColor: chartPalette.bidBar,
                borderRadius: 4
            },
            {
                label: asksLabel,
                data: barAskAmounts,
                backgroundColor: chartPalette.askBar,
                borderRadius: 4
            }
        ], { yTitle: volumeLabel, yType: logDepth5 ? 'logarithmic' : 'linear' });

        const impactBidPoints = toPoints(
            bidAccum,
            item => item.sum,
            item => (item.sum ? item.sumValue / item.sum : 0)
        );
        const impactAskPoints = toPoints(
            askAccum,
            item => item.sum,
            item => (item.sum ? item.sumValue / item.sum : 0)
        );
        let xMax = undefined;
        if (xBalanceToggle6 && xBalanceToggle6.checked) {
            const bidMaxVolume = bidAccum.length > 0 ? bidAccum[bidAccum.length - 1].sum : 0;
            const askMaxVolume = askAccum.length > 0 ? askAccum[askAccum.length - 1].sum : 0;
            const minVolume = Math.min(bidMaxVolume, askMaxVolume);
            if (minVolume > 0) {
                xMax = minVolume * 1.05;
            }
        }
        createLineChart('depth-chart-6', [
            makeDepthDataset(bidsLabel, impactBidPoints, chartPalette.bidLine, chartPalette.bidFill, { fill: false, tension: 0.2 }),
            makeDepthDataset(asksLabel, impactAskPoints, chartPalette.askLine, chartPalette.askFill, { fill: false, tension: 0.2 })
        ], {
            xTitle: `${t('amount')} (${baseCode})`,
            yTitle: `${t('avg-book-price')} (${currentCounter.code})`,
            xMax: xMax,
            tooltipFormatter: (ctx) => `${ctx.dataset.label}: ${formatNumber(ctx.parsed.y, { maximumFractionDigits: 7 })}`
        });
    }

    function getAssetDetails(code, issuer) {
        if (code === 'XLM') {
            return { code: 'XLM', issuer: null, type: 'native' };
        }
        const type = code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12';
        return { code, issuer, type };
    }

    function formatAssetIdentifier(asset) {
        if (asset.type === 'native') return 'native';
        return `${asset.code}:${asset.issuer}`;
    }

    function appendAssetParams(params, asset, prefix) {
        params.set(`${prefix}_asset_type`, asset.type);
        if (asset.type !== 'native') {
            params.set(`${prefix}_asset_code`, asset.code);
            params.set(`${prefix}_asset_issuer`, asset.issuer);
        }
    }

    function formatNumber(value, options = {}) {
        const safe = Number(value);
        if (Number.isNaN(safe)) return '-';
        return safe.toLocaleString(undefined, options);
    }

    function pickSwapAmounts(assetCode, priceHint) {
        const upper = (assetCode || '').toUpperCase();
        if (FIAT_CODES.has(upper)) {
            return [1, 10, 100, 1000];
        }
        if (priceHint && priceHint >= 100) {
            return [1, 0.1, 0.01, 0.001, 0.0001];
        }
        return [1, 10, 100, 1000];
    }

    async function fetchStrictSendQuote(sourceAsset, destinationAsset, amount, force = false) {
        const params = new URLSearchParams();
        appendAssetParams(params, sourceAsset, 'source');
        params.set('source_amount', amount.toString());
        params.set('destination_assets', formatAssetIdentifier(destinationAsset));
        params.set('limit', 1);

        const url = `${horizonBase}/paths/strict-send?${params.toString()}`;
        try {
            const entry = await cachedFetchJson(url, { ttlMs: CACHE_MS.quote, maxAgeMs: CACHE_MS.maxAge, force });
            const record = entry.data?._embedded?.records?.[0];
            return record ? parseFloat(record.destination_amount) : null;
        } catch (e) {
            return null;
        }
    }

    function renderAveragePrices(bids, asks, sellQuotes, buyQuotes) {
        const avgSwapEl = document.getElementById('avg-swap-price');
        const avgBookEl = document.getElementById('avg-book-price');
        if (!avgSwapEl || !avgBookEl) return;

        // Swap average: best (first) price from each swap direction.
        const firstSell = sellQuotes.find(q => q.received !== null && q.amount > 0);
        const firstBuy = buyQuotes.find(q => q.received !== null && q.received > 0);
        const sellPrice = firstSell ? firstSell.received / firstSell.amount : null;
        const buyPrice = firstBuy ? firstBuy.amount / firstBuy.received : null;
        if (sellPrice && buyPrice) {
            avgSwapEl.textContent = formatNumber((sellPrice + buyPrice) / 2, { maximumFractionDigits: 7 });
        } else if (sellPrice || buyPrice) {
            avgSwapEl.textContent = formatNumber(sellPrice || buyPrice, { maximumFractionDigits: 7 });
        } else {
            avgSwapEl.textContent = '—';
        }

        // Book average: midpoint of best bid and best ask.
        const bestBid = bids.length ? parseFloat(bids[0].price) : null;
        const bestAsk = asks.length ? parseFloat(asks[0].price) : null;
        if (bestBid && bestAsk) {
            avgBookEl.textContent = formatNumber((bestBid + bestAsk) / 2, { maximumFractionDigits: 7 });
        } else if (bestBid || bestAsk) {
            avgBookEl.textContent = formatNumber(bestBid || bestAsk, { maximumFractionDigits: 7 });
        } else {
            avgBookEl.textContent = '—';
        }
    }

    async function renderSwapQuotes(bids, asks, force = false, run = runId) {
        if (!swapSellBody || !swapBuyBody || !swapBaseLabel || !swapCounterLabel) return;
        get('avg-swap-price').textContent = '—';
        get('avg-book-price').textContent = '—';
        swapSellBody.innerHTML = '';
        swapBuyBody.innerHTML = '';
        if (swapNote) swapNote.classList.add('is-hidden');

        const baseAsset = getAssetDetails(baseCode, baseIssuer);
        const counterAsset = getAssetDetails(currentCounter.code, currentCounter.issuer);
        swapBaseLabel.textContent = baseAsset.code;
        swapCounterLabel.textContent = counterAsset.code;

        const bestBid = bids.length ? parseFloat(bids[0].price) : null;
        const bestAsk = asks.length ? parseFloat(asks[0].price) : null;
        const priceHint = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : bestBid || bestAsk || null;
        const baseAmounts = pickSwapAmounts(baseAsset.code, priceHint);
        const counterPriceHint = priceHint ? 1 / priceHint : null;
        const counterAmounts = pickSwapAmounts(counterAsset.code, counterPriceHint);

        const sellQuotes = await Promise.all(baseAmounts.map(async amount => {
            const received = await fetchStrictSendQuote(baseAsset, counterAsset, amount, force);
            return { amount, received };
        }));
        const buyQuotes = await Promise.all(counterAmounts.map(async amount => {
            const received = await fetchStrictSendQuote(counterAsset, baseAsset, amount, force);
            return { amount, received };
        }));
        if (!isCurrent(run)) return; // a newer pair or refresh owns the tables now

        let hasData = false;

        sellQuotes.forEach(quote => {
            const row = document.createElement('tr');
            const sendCell = document.createElement('td');
            sendCell.className = 'is-mono';
            sendCell.textContent = formatNumber(quote.amount, { maximumFractionDigits: 7 });

            const receiveCell = document.createElement('td');
            receiveCell.className = 'has-text-right is-mono';
            if (quote.received === null) {
                receiveCell.textContent = t('swap-no-path');
            } else {
                hasData = true;
                receiveCell.textContent = formatNumber(quote.received, { maximumFractionDigits: 7 });
            }

            const priceCell = document.createElement('td');
            priceCell.className = 'has-text-right is-mono has-text-success';
            if (quote.received === null) {
                priceCell.textContent = '-';
            } else {
                const price = quote.received / quote.amount;
                priceCell.textContent = formatNumber(price, { maximumFractionDigits: 7 });
            }

            row.appendChild(sendCell);
            row.appendChild(receiveCell);
            row.appendChild(priceCell);
            swapSellBody.appendChild(row);
        });

        buyQuotes.forEach(quote => {
            const row = document.createElement('tr');
            const sendCell = document.createElement('td');
            sendCell.className = 'is-mono';
            sendCell.textContent = formatNumber(quote.amount, { maximumFractionDigits: 7 });

            const receiveCell = document.createElement('td');
            receiveCell.className = 'has-text-right is-mono';
            if (quote.received === null) {
                receiveCell.textContent = t('swap-no-path');
            } else {
                hasData = true;
                receiveCell.textContent = formatNumber(quote.received, { maximumFractionDigits: 7 });
            }

            const priceCell = document.createElement('td');
            priceCell.className = 'has-text-right is-mono has-text-danger';
            if (quote.received === null) {
                priceCell.textContent = '-';
            } else {
                const price = quote.amount / quote.received;
                priceCell.textContent = formatNumber(price, { maximumFractionDigits: 7 });
            }

            row.appendChild(sendCell);
            row.appendChild(receiveCell);
            row.appendChild(priceCell);
            swapBuyBody.appendChild(row);
        });

        if (!hasData && swapNote) {
            swapNote.classList.remove('is-hidden');
        }

        renderAveragePrices(bids, asks, sellQuotes, buyQuotes);
    }
}
