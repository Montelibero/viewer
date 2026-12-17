import { shorten, getHorizonURL, escapeHtml } from '../common.js';

const horizonBase = getHorizonURL();

function accountLink(acc) {
    return acc ? `/account/${encodeURIComponent(acc)}` : null;
}

function assetLabel(asset) {
    if (!asset) return '—';
    if (asset.asset_type === 'native') return 'XLM';
    const code = asset.asset_code || '—';
    const issuer = asset.asset_issuer || '';
    const text = `${code}`;
    const href = issuer ? `/asset/${encodeURIComponent(`${code}-${issuer}`)}` : null;
    return href ? `<a href="${href}">${escapeHtml(text)}</a>` : escapeHtml(text);
}

function getAssetCode(asset) {
    if (!asset) return '—';
    if (asset.asset_type === 'native') return 'XLM';
    return asset.asset_code || '—';
}

function formatDate(isoStr) {
    if (!isoStr) return '—';
    try {
        const d = new Date(isoStr);
        return d.toLocaleString();
    } catch (e) {
        return isoStr;
    }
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
    const [accountId] = params;
    const isActive = () => !context.signal?.aborted;
    
    // UI References
    const accountIdEl = document.getElementById('account-id');
    const statusLabel = document.getElementById('status-label');
    const errorBox = document.getElementById('error-box');
    const errorText = document.getElementById('error-text');
    const loader = document.getElementById('loader');
    const tbody = document.getElementById('offers-tbody');
    const emptyMsg = document.getElementById('offers-empty-msg');
    const loadMoreBtn = document.getElementById('btn-load-more');
    const query = get('market-search');

    if (accountIdEl) {
        accountIdEl.innerHTML = '';
        const a = document.createElement('a');
        a.href = `/account/${encodeURIComponent(accountId)}`;
        a.title = accountId;
        a.textContent = shorten(accountId);
        accountIdEl.appendChild(a);
    }

    let offers = [];
    let nextCursor = null;
    let isLoading = false;
    let currentSort = { column: null, direction: 'asc' }; // 'asc' or 'desc'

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

    async function fetchOffers(accId, { cursor = null, limit = 50 } = {}) {
        const url = new URL(`${horizonBase}/accounts/${accId}/offers`);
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

    function getSortValue(offer, column) {
        switch (column) {
            case 'id':
                return BigInt(offer.id);
            case 'sell_amount':
                // Sort by amount
                return parseFloat(offer.amount);
            case 'sell_asset':
                return getAssetCode(offer.selling).toUpperCase();
            case 'buy_amount':
                // Sort by buying amount
                const p = parseFloat(offer.price);
                const amt = parseFloat(offer.amount);
                return p * amt;
            case 'buy_asset':
                 return getAssetCode(offer.buying).toUpperCase();
            case 'price':
                return parseFloat(offer.price);
            case 'price_inv':
                return 1.0 / parseFloat(offer.price);
            case 'date':
                return new Date(offer.last_modified_time || 0).getTime();
            default:
                return 0;
        }
    }

    const assetKey = asset => asset.asset_issuer ? asset.asset_code + ':' + asset.asset_issuer : 'native';
    const pairKey = offer => [assetKey(offer.selling), assetKey(offer.buying)].sort().join('/');
    const label = asset => assetLabel(asset) + (asset.asset_issuer ? ' · ' + escapeHtml(shorten(asset.asset_issuer)) : '');

    function renderOffers() {
      tbody.replaceChildren();
      const term = query.value.trim().toLowerCase();
      const list = offers.filter(o => (o.id + ' ' + pairKey(o).replace('native', 'XLM')).toLowerCase().includes(term));
      emptyMsg.classList.toggle('is-hidden', list.length > 0);
      const totals = new Map();
      const assets = new Set();
      const pairs = new Set();
      for (const offer of list) {
        const key = assetKey(offer.selling);
        assets.add(key).add(assetKey(offer.buying));
        pairs.add(pairKey(offer));
        const total = totals.get(key) || { asset: offer.selling, units: 0n };
        const [whole, fraction = ''] = offer.amount.split('.');
        total.units += BigInt(whole + fraction.padEnd(7, '0'));
        totals.set(key, total);
      }
      get('m-orders').textContent = list.length;
      get('m-assets').textContent = assets.size;
      get('m-pairs').textContent = pairs.size;
      get('offer-totals').replaceChildren();
      for (const { asset, units } of totals.values()) {
        const line = document.createElement('div');
        line.className = 'market-line market-row';
        const digits = units.toString().padStart(8, '0');
        line.innerHTML = '<span>' + label(asset) + '</span><strong>' + digits.slice(0,-7) + '.' + digits.slice(-7) + '</strong>';
        get('offer-totals').append(line);
      }
      const { column, direction } = currentSort;
      const key = o => column ? getSortValue(o, column) : pairKey(o);
      list.sort((a, b) => {
        const x = key(a);
        const y = key(b);
        return (x < y ? -1 : x > y ? 1 : 0) * (direction === 'asc' ? 1 : -1);
      });
      let previous;
      for (const offer of list) {
        if (!column && previous !== pairKey(offer)) {
          previous = pairKey(offer);
          const heading = document.createElement('h3');
          heading.innerHTML = label(offer.selling) + ' / ' + label(offer.buying);
          tbody.append(heading);
        }
        const row = document.createElement('a');
        row.className = 'market-line market-row';
        row.href = '/offer/' + encodeURIComponent(offer.id);
        const price = Number(offer.price);
        const sell = getAssetCode(offer.selling);
        const buy = getAssetCode(offer.buying);
        row.innerHTML = '<span><b></b><small></small></span><span class="has-text-right"><b></b><small></small></span>';
        row.firstChild.firstChild.textContent = offer.amount + ' ' + sell + ' → ≈ ' + (Number(offer.amount) * price).toFixed(7) + ' ' + buy;
        row.firstChild.lastChild.textContent = '#' + offer.id + ' · ' + formatDate(offer.last_modified_time);
        row.lastChild.firstChild.textContent = offer.price + ' ' + buy + '/' + sell;
        row.lastChild.lastChild.textContent = (1 / price).toFixed(7) + ' ' + sell + '/' + buy;
        row.title = pairKey(offer);
        tbody.append(row);
      }
    }

    const loadBatch = async (opts = {}) => {
        if (isLoading || !isActive()) return;
        isLoading = true;
        if (loadMoreBtn) loadMoreBtn.disabled = true;
        clearError();
        showLoading(true);
        const limit = opts.limit || 50;
        try {
            const batch = await fetchOffers(accountId, { ...opts, limit });
            if (!isActive()) return;
            if (opts.cursor) {
                offers = offers.concat(batch);
            } else {
                offers = batch;
            }
            nextCursor = batch.length < limit ? null : batch[batch.length - 1].paging_token;
            renderOffers();
            setStatus('ok');
        } catch (e) {
            if (isActive()) {
                console.error(e);
                showError('error-load-offers', { detail: e.message || t('error-unknown') });
            }
        } finally {
            isLoading = false;
            showLoading(false);
            if (loadMoreBtn) loadMoreBtn.disabled = !nextCursor || !isActive();
        }
    };

    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', async () => {
            if (isLoading) return;
            if (!nextCursor) {
                loadMoreBtn.disabled = true;
                return;
            }
            await loadBatch({ cursor: nextCursor, limit: 50 });
        });
    }

    query.oninput = renderOffers;
    get('offer-sort').onchange = event => {
      currentSort.column = event.target.value;
      renderOffers();
    };
    get('sort-order').onclick = event => {
      currentSort.direction = currentSort.direction === 'asc' ? 'desc' : 'asc';
      event.currentTarget.textContent = currentSort.direction === 'asc' ? '↑' : '↓';
      renderOffers();
    };

    if (!accountId) {
        showError('error-no-account-id');
    } else {
        // Initial load
        await loadBatch({ limit: 50 });
    }
}
