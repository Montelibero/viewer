import { shorten, getHorizonURL, escapeHtml } from '../common.js';
import { renderAsset } from '../operation-view.js';

const horizonBase = getHorizonURL();

function parseAmountFilter(value, t) {
    if (!value.trim()) return null;
    const re = /^([<>])?\s*(\d+(?:\.\d+)?)$/;
    const m = value.trim().match(re);
    if (!m) return { error: t('filter-amount-error') };
    return { op: m[1] || '=', value: parseFloat(m[2]) };
}

function matchesAmount(trade, filter) {
    if (!filter) return true;
    const amounts = [
        parseFloat(trade.base_amount),
        parseFloat(trade.counter_amount)
    ];
    let matched = false;
    amounts.forEach(num => {
        if (filter.op === '>' && num > filter.value) matched = true;
        else if (filter.op === '<' && num < filter.value) matched = true;
        else if (filter.op === '=' && num === filter.value) matched = true;
    });
    return matched;
}

function matchesAsset(trade, assetCode) {
    if (!assetCode) return true;
    const needle = assetCode.trim().toUpperCase();
    const assets = [
        trade.base_asset_code,
        trade.base_asset_issuer,
        trade.counter_asset_code,
        trade.counter_asset_issuer
    ].filter(Boolean).map(s => s.toUpperCase());

    // Also handle 'native' which might not be explicitly 'XLM' in some fields but 'native' type
    if (trade.base_asset_type === 'native') assets.push('XLM');
    if (trade.counter_asset_type === 'native') assets.push('XLM');

    return assets.some(val => val.includes(needle));
}

function applyFilters(list, filters) {
    return list.filter(trade =>
        matchesAmount(trade, filters.amount) &&
        matchesAsset(trade, filters.asset)
    );
}

function accountLink(acc) {
    if (!acc) return '—';
    return `<a href="/account/${encodeURIComponent(acc)}" class="is-mono" title="${escapeHtml(acc)}">${escapeHtml(shorten(acc))}</a>`;
}

function offerAsset(asset) {
    if (!asset) return null;
    return {
        asset_code: asset.asset_code,
        asset_issuer: asset.asset_issuer,
        native: asset.asset_type === 'native'
    };
}

function offerAssetCode(asset) {
    if (!asset) return '—';
    if (asset.asset_type === 'native') return 'XLM';
    return asset.asset_code || '—';
}

function renderOfferSummary(offer, t) {
    const sellerEl = document.getElementById('offer-seller');
    const remainingEl = document.getElementById('offer-remaining');
    const priceEl = document.getElementById('offer-price');
    const updatedEl = document.getElementById('offer-updated');
    const ledgerEl = document.getElementById('offer-ledger');

    if (!offer) {
        const unavailable = t('offer-summary-unavailable') || 'Offer details unavailable';
        [sellerEl, remainingEl, priceEl, updatedEl, ledgerEl].forEach(el => {
            if (el) el.textContent = unavailable;
        });
        return;
    }

    const sellingAsset = renderAsset(offerAsset(offer.selling));
    const buyingAsset = renderAsset(offerAsset(offer.buying));
    const sellingCode = offerAssetCode(offer.selling);
    const buyingCode = offerAssetCode(offer.buying);
    const amount = offer.amount || '—';
    const price = offer.price || (offer.price_r ? `${offer.price_r.n}/${offer.price_r.d}` : '—');
    const updatedAt = offer.last_modified_time
        ? new Date(offer.last_modified_time).toLocaleString()
        : '—';

    if (sellerEl) sellerEl.innerHTML = accountLink(offer.seller);
    if (remainingEl) {
        remainingEl.innerHTML = t('remaining-sell-amount', '{amount} {selling} left to sell')
            .replace('{amount}', `<span>${escapeHtml(amount)}</span>`)
            .replace('{selling}', sellingAsset);
    }
    if (priceEl) {
        priceEl.innerHTML = t('price-in-buying', '{price} {buying} per 1 {selling}')
            .replace('{price}', `<span>${escapeHtml(price)}</span>`)
            .replace('{buying}', buyingAsset)
            .replace('{selling}', escapeHtml(sellingCode));
    }
    if (updatedEl) updatedEl.textContent = updatedAt;
    if (ledgerEl) ledgerEl.textContent = offer.last_modified_ledger || '—';

    const offerIdEl = document.querySelector('#offer-id a');
    if (offerIdEl) {
        offerIdEl.textContent = `${offer.id || ''} · ${sellingCode} → ${buyingCode}`;
    }
}

function createTradeCard(trade, t) {
    const box = document.createElement('div');
    box.className = 'box mb-2 p-3';

    const dateStr = trade.ledger_close_time ? new Date(trade.ledger_close_time).toLocaleString() : '—';
    const baseAmount = trade.base_amount;
    const counterAmount = trade.counter_amount;
    const baseAsset = renderAsset({ asset_code: trade.base_asset_code, asset_issuer: trade.base_asset_issuer, native: trade.base_asset_type === 'native' });
    const counterAsset = renderAsset({ asset_code: trade.counter_asset_code, asset_issuer: trade.counter_asset_issuer, native: trade.counter_asset_type === 'native' });

    const priceN = trade.price?.n || trade.price;
    const priceD = trade.price?.d || 1;
    const price = (typeof trade.price === 'object') ? (priceN / priceD).toFixed(7) : trade.price;

    const partyLink = side => {
      const account = trade[side + '_account'];
      const pool = trade[side + '_liquidity_pool_id'];
      if (!account && !pool) return '—';
      const href = account ? '/account/' + encodeURIComponent(account) : '/pool/' + encodeURIComponent(pool);
      return '<a class="is-mono" href="' + href + '">' + escapeHtml(shorten(account || pool)) + '</a>';
    };
    const priceLabel = t('trade-price') || 'Price';
    const counterpartyLabel = t('trade-counterparty') || 'Counterparty';

    box.innerHTML = `
        <div class="level is-mobile mb-1">
             <div class="level-left">
                <span class="tag is-light is-info is-family-monospace mr-2">${escapeHtml(shorten(trade.id))}</span>
                <span class="is-size-7 has-text-grey">${escapeHtml(dateStr)}</span>
             </div>
             <div class="level-right">
                <span class="is-size-7">${priceLabel}: <span class="has-text-weight-semibold">${escapeHtml(price)}</span></span>
             </div>
        </div>
        <div class="columns is-mobile is-vcentered">
            <div class="column is-5 has-text-right">
                <div class="has-text-weight-bold">${escapeHtml(baseAmount)}</div>
                <div class="is-size-7">${baseAsset}</div>
            </div>
            <div class="column is-2 has-text-centered">
                <span class="icon has-text-grey-light">
                    <i class="fas fa-exchange-alt"></i> <!-- You might need fontawesome or just text -->
                    ↔
                </span>
            </div>
            <div class="column is-5">
                <div class="has-text-weight-bold">${escapeHtml(counterAmount)}</div>
                <div class="is-size-7">${counterAsset}</div>
            </div>
        </div>
        <div class="is-size-7 mt-1">
             <span class="has-text-grey">${counterpartyLabel}:</span>
             ${partyLink('counter')}
             <span class="has-text-grey mx-1">/</span>
             ${partyLink('base')}
        </div>
    `;

    return box;
}

export async function init(params, i18n, context = {}) {
    const root = document.querySelector('.market-view');
    const get = id => root.querySelector('#' + id);
    get('market-theme').onclick = () => {
      const html = document.documentElement;
      const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      html.dataset.theme = dark ? 'light' : 'dark';
    };
    const { t } = i18n;
    const [offerId] = params;
    const isActive = () => !context.signal?.aborted;

    const offerEl = document.getElementById('offer-id');
    const filterErrorEl = document.getElementById('filter-error');
    const loadMoreBtn = document.getElementById('btn-load-more');
    const statusLabel = document.getElementById('status-label');
    const errorBox = document.getElementById('error-box');
    const errorText = document.getElementById('error-text');
    const loader = document.getElementById('loader');
    const container = document.getElementById('trades-container');

    if (offerEl) offerEl.textContent = offerId;

    let trades = [];
    let offer = null;
    const search = get('market-search');
    const back = document.createElement('a');
    back.href = '/offer/' + offerId;
    back.textContent = '#' + offerId;
    offerEl.replaceChildren(back);
    let nextCursor = null;
    let isLoading = false;

    function setStatus(state) {
        if (!statusLabel) return;
        statusLabel.classList.remove('is-danger', 'is-success', 'is-info');
        let key = 'status-loading';
        if (state === 'ok') {
            statusLabel.classList.add('is-success');
            key = 'status-ok';
        } else if (state === 'error') {
            statusLabel.classList.add('is-danger');
            key = 'status-error';
        } else {
            statusLabel.classList.add('is-info');
        }
        statusLabel.textContent = t(key);
    }

    function showLoading(on) {
        if (loader) {
            loader.textContent = t('loader-text');
            loader.classList.toggle('is-hidden', !on);
        }
    }

    function showError(messageKey, { detail = '' } = {}) {
        if (!errorBox || !errorText) return;
        const base = messageKey ? t(messageKey) : '';
        const msg = detail ? `${base ? base + ': ' : ''}${detail}` : base;
        errorText.textContent = msg || detail || '';
        errorBox.classList.remove('is-hidden');
        setStatus('error');
    }

    function clearError() {
        if (errorBox) errorBox.classList.add('is-hidden');
    }

    async function fetchTrades(oid, { cursor = null, limit = 50 } = {}) {
        const url = new URL(`${horizonBase}/offers/${oid}/trades`);
        url.searchParams.set('order', 'desc');
        url.searchParams.set('limit', limit);
        if (cursor) url.searchParams.set('cursor', cursor);

        const res = await fetch(url.toString(), { signal: context.signal });
        if (!res.ok) {
            throw new Error(`Horizon error ${res.status}`);
        }
        const data = await res.json();
        return data?._embedded?.records || [];
    }

    async function fetchOffer(oid) {
        const res = await fetch(`${horizonBase}/offers/${encodeURIComponent(oid)}`, { signal: context.signal });
        if (!res.ok) {
            throw new Error(`Horizon error ${res.status}`);
        }
        return res.json();
    }

    // Keep both legs in stroops until the final price division.
    function units(value) {
      const [whole, fraction = ''] = String(value).split('.');
      return BigInt(whole + fraction.padEnd(7, '0'));
    }

    function decimal(value) {
      const digits = value.toString().padStart(8, '0');
      return digits.slice(0, -7) + '.' + digits.slice(-7);
    }

    function execution(trade) {
      let side;
      if (String(trade.base_offer_id) === offerId) side = 'base';
      else if (String(trade.counter_offer_id) === offerId) side = 'counter';
      else if (offer && trade.base_account !== trade.counter_account) {
        if (trade.base_account === offer.seller) side = 'base';
        if (trade.counter_account === offer.seller) side = 'counter';
      }
      if (!side) return null;
      const other = side === 'base' ? 'counter' : 'base';
      const asset = key => [trade[key + '_asset_code'] || 'XLM', trade[key + '_asset_issuer'] || ''].join(':');
      return {
        pair: asset(side) + '/' + asset(other),
        sold: units(trade[side + '_amount']),
        received: units(trade[other + '_amount']),
        base: trade[side + '_asset_code'] || 'XLM',
        counter: trade[other + '_asset_code'] || 'XLM',
        party: trade[other + '_account'] || trade[other + '_liquidity_pool_id']
      };
    }

    function plot(rows) {
      const chart = get('execution');
      chart.replaceChildren();
      get('m-count').textContent = rows.length;
      get('m-sold').textContent = get('m-weighted').textContent = '—';
      if (!rows.length) return;
      if (rows.some(row => !row || row.pair !== rows[0].pair || row.sold <= 0n)) {
        chart.textContent = t('unknown-side');
        return;
      }
      const sold = rows.reduce((sum, row) => sum + row.sold, 0n);
      const received = rows.reduce((sum, row) => sum + row.received, 0n);
      const { base, counter } = rows[0];
      get('m-sold').textContent = decimal(sold) + ' ' + base;
      get('m-weighted').textContent = decimal((received * 10000000n + sold / 2n) / sold) + ' ' + counter + '/' + base;
      const title = document.createElement('h3');
      title.textContent = t('cumulative') + ' · ' + base;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 600 110');
      let sum = 0n;
      let path = 'M 1 108';
      rows.slice().reverse().forEach((row, index) => {
        sum += row.sold;
        path += ' H ' + (1 + 597 * (index + 1) / rows.length) + ' V ' + (108 - 104 * Number(sum) / Number(sold));
      });
      svg.innerHTML = '<path d="' + path + '" fill="none" stroke="#00b69c" stroke-width="3"/>';
      chart.append(title, svg);
    }

    function renderTrades(list) {
      container.replaceChildren();
      const term = search.value.trim().toLowerCase();
      const rows = [];
      for (const trade of list) {
        const row = execution(trade);
        const key = [trade.base_account, trade.counter_account, trade.id, row?.party].join(' ');
        if (!key.toLowerCase().includes(term)) continue;
        rows.push(row);
        const item = document.createElement('details');
        const summary = document.createElement('summary');
        summary.innerHTML = '<span><b></b><small></small></span><strong></strong>';
        summary.querySelector('b').textContent = shorten(row?.party || trade.id);
        summary.querySelector('small').textContent = new Date(trade.ledger_close_time).toLocaleString(i18n.lang());
        summary.lastChild.textContent = row
          ? decimal(row.sold) + ' ' + row.base + ' → ' + decimal(row.received) + ' ' + row.counter
          : trade.base_amount + ' ' + (trade.base_asset_code || 'XLM') + ' ↔ ' + trade.counter_amount + ' ' + (trade.counter_asset_code || 'XLM');
        item.append(summary);
        item.ontoggle = () => {
          if (item.open && item.children.length === 1) item.append(createTradeCard(trade, t));
        };
        container.append(item);
      }
      plot(rows);
      if (!rows.length) container.textContent = t('trades-empty');
    }

    const applyAndRender = (opts = {}) => {
        const amountVal = document.getElementById('filter-amount').value;
        const amountFilter = parseAmountFilter(amountVal, t);

        if (amountFilter?.error) {
            if (filterErrorEl) {
                filterErrorEl.textContent = amountFilter.error;
                filterErrorEl.classList.remove('is-hidden');
            }
            return;
        }
        if (filterErrorEl) filterErrorEl.classList.add('is-hidden');

        const filters = {
            amount: amountFilter,
            asset: document.getElementById('filter-asset').value.trim().toUpperCase() || null
        };
        const list = applyFilters(trades, filters);
        renderTrades(list);
        if (opts.resetCursor !== undefined && loadMoreBtn) {
            loadMoreBtn.disabled = !nextCursor;
        }
    };

    const applyFilterAndReload = async () => {
        const amountVal = document.getElementById('filter-amount').value;
        const amountFilter = parseAmountFilter(amountVal, t);

        if (amountFilter?.error) {
            if (filterErrorEl) {
                filterErrorEl.textContent = amountFilter.error;
                filterErrorEl.classList.remove('is-hidden');
            }
            return;
        }
        if (filterErrorEl) filterErrorEl.classList.add('is-hidden');

        if (isLoading || !isActive()) return;
        isLoading = true;
        if (loadMoreBtn) loadMoreBtn.disabled = true;
        showLoading(true);
        try {
            const batch = await fetchTrades(offerId, { limit: 200 });
            if (!isActive()) return;
            trades = batch;
            nextCursor = batch.length < 200 ? null : batch[batch.length - 1].paging_token;
            applyAndRender();
        } catch (e) {
            if (isActive()) showError('error-apply-filter', { detail: e.message || t('error-unknown') });
        } finally {
            isLoading = false;
            showLoading(false);
            if (loadMoreBtn) loadMoreBtn.disabled = !nextCursor;
        }
    };

    const loadInitial = async () => {
        if (isLoading || !isActive()) return;
        isLoading = true;
        clearError();
        showLoading(true);
        if (loadMoreBtn) loadMoreBtn.disabled = true;
        try {
            const [offerResult, tradesResult] = await Promise.allSettled([
                fetchOffer(offerId),
                fetchTrades(offerId, { limit: 50 })
            ]);
            if (!isActive()) return;

            if (offerResult.status === 'fulfilled') {
                offer = offerResult.value;
                renderOfferSummary(offer, t);
            } else {
                console.warn(offerResult.reason);
                renderOfferSummary(null, t);
            }
            if (tradesResult.status === 'rejected') throw tradesResult.reason;

            const batch = tradesResult.value;
            trades = batch;
            nextCursor = batch.length < 50 ? null : batch[batch.length - 1]?.paging_token || null;
            setStatus('ok');
            renderTrades(trades);
            if (loadMoreBtn) loadMoreBtn.disabled = !nextCursor;
        } catch (e) {
            if (isActive()) {
                console.error(e);
                showError('error-load-ops', { detail: e.message || t('error-unknown') });
            }
        } finally {
            isLoading = false;
            showLoading(false);
            if (loadMoreBtn) loadMoreBtn.disabled = !nextCursor || !isActive();
        }
    };

    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', async () => {
            if (isLoading || !nextCursor || !isActive()) return;
            isLoading = true;
            loadMoreBtn.disabled = true;
            showLoading(true);
            try {
                const batch = await fetchTrades(offerId, { cursor: nextCursor, limit: 50 });
                if (!isActive()) return;
                trades = trades.concat(batch);
                nextCursor = batch.length < 50 ? null : batch[batch.length - 1]?.paging_token || null;
                applyAndRender();
            } catch (e) {
                if (isActive()) {
                    console.error(e);
                    showError('error-load-more', { detail: e.message || t('error-unknown') });
                }
            } finally {
                isLoading = false;
                showLoading(false);
                loadMoreBtn.disabled = !nextCursor || !isActive();
            }
        });
    }

    search.oninput = () => applyAndRender();
    const btnApply = document.getElementById('btn-apply-filter');
    if (btnApply) btnApply.addEventListener('click', applyFilterAndReload);

    const btnClear = document.getElementById('btn-clear-filter');
    if (btnClear) {
        btnClear.addEventListener('click', () => {
            if (isLoading) return;
            search.value = '';
            document.getElementById('filter-amount').value = '';
            document.getElementById('filter-asset').value = '';
            applyAndRender();
        });
    }

    ['filter-amount', 'filter-asset'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    applyFilterAndReload();
                }
            });
        }
    });

    if (!offerId) {
        showError('error-no-offer-id'); // Reusing or need new key
    } else {
        await loadInitial();
    }
}
