import { renderOperationComponent } from '../operation-view.js';
import { getHorizonURL } from '../common.js';

const horizonBase = getHorizonURL();

function parseAmountFilter(value, t) {
    if (!value.trim()) return null;
    const re = /^([<>])?\s*(\d+(?:\.\d+)?)$/;
    const m = value.trim().match(re);
    if (!m) return { error: t('filter-amount-error') };
    return { op: m[1] || '=', value: parseFloat(m[2]) };
}

function matchesAmount(op, filter) {
    if (!filter) return true;
    let matched = false;
    const visit = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        Object.entries(obj).forEach(([key, val]) => {
            if (typeof val === 'object') {
                visit(val);
                return;
            }
            if (typeof val !== 'string') return;
            if (!/(amount|balance|limit|price|reserve)/i.test(key)) return;
            if (!/^\d+(?:\.\d+)?$/.test(val)) return;
            const num = parseFloat(val);
            if (filter.op === '>' && num > filter.value) matched = true;
            else if (filter.op === '<' && num < filter.value) matched = true;
            else if (filter.op === '=' && num === filter.value) matched = true;
        });
    };
    visit(op);
    return matched;
}

function matchesAsset(op, assetCode) {
    if (!assetCode) return true;
    const needle = assetCode.trim().toUpperCase();
    let found = false;
    const visit = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        Object.entries(obj).forEach(([key, val]) => {
            if (typeof val === 'object') {
                visit(val);
                return;
            }
            if (typeof val !== 'string') return;
            if (!/(asset|selling|buying)/i.test(key)) return;
            const upper = val.toUpperCase();
            if (upper.includes(needle)) found = true;
        });
    };
    visit(op);
    return found;
}

function matchesType(op, typeTokens) {
    if (!typeTokens || !typeTokens.length) return true;
    const opType = (op.type || '').toLowerCase();
    const plus = typeTokens.filter(t => t.startsWith('+')).map(t => t.slice(1).toLowerCase()).filter(Boolean);
    const minus = typeTokens.filter(t => t.startsWith('-')).map(t => t.slice(1).toLowerCase()).filter(Boolean);

    if (plus.length && !plus.some(t => opType.includes(t))) return false;
    if (minus.length && minus.some(t => opType.includes(t))) return false;
    return true;
}

function applyFilters(list, filters) {
    return list.filter(op =>
        matchesAmount(op, filters.amount) &&
        matchesAsset(op, filters.asset) &&
        matchesType(op, filters.types)
    );
}

function parseTypeTokens(raw) {
    if (!raw.trim()) return [];
    return raw.trim().split(/\s+/).filter(Boolean);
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
    const [poolId] = params;
    const isActive = () => !context.signal?.aborted;

    const poolEl = document.getElementById('pool-id');
    const filterErrorEl = document.getElementById('filter-error');
    const loadMoreBtn = document.getElementById('btn-load-more');
    const statusLabel = document.getElementById('status-label');
    const errorBox = document.getElementById('error-box');
    const errorText = document.getElementById('error-text');
    const loader = document.getElementById('loader');
    const container = document.getElementById('operations-container');

    if (poolEl) {
      const link = document.createElement('a');
      link.href = '/pool/' + encodeURIComponent(poolId);
      link.textContent = poolId.slice(0, 8) + '…' + poolId.slice(-8);
      link.title = poolId;
      poolEl.replaceChildren(link);
    }

    let operations = [];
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

    async function fetchOperations(pid, { cursor = null, limit = 50 } = {}) {
        const url = new URL(`${horizonBase}/liquidity_pools/${pid}/operations`);
        url.searchParams.set('order', 'desc');
        url.searchParams.set('limit', limit);
        url.searchParams.set('include_failed', 'true');
        url.searchParams.set('join', 'transactions');
        if (cursor) url.searchParams.set('cursor', cursor);

        const res = await fetch(url.toString(), { signal: context.signal });
        if (!res.ok) {
            throw new Error(`Horizon error ${res.status}`);
        }
        const data = await res.json();
        return data?._embedded?.records || [];
    }

    let kind = 'all';
    const search = get('market-search');
    const tabs = root.querySelectorAll('[data-filter]');
    function category(op) {
      if (op.type === 'liquidity_pool_deposit') return 'deposit';
      if (op.type === 'liquidity_pool_withdraw') return 'withdraw';
      if (op.type.startsWith('path_payment') || op.type.includes('offer')) return 'swap';
      return 'other';
    }

    function renderOperations(list) {
      container.replaceChildren();
      const term = search.value.trim().toLowerCase();
      for (const button of tabs) button.setAttribute('aria-pressed', String(button.dataset.filter === kind));
      let day;
      for (const op of list) {
        if (kind !== 'all' && category(op) !== kind) continue;
        const reserves = op.reserves_deposited || op.reserves_received || [];
        const amounts = reserves.map(r => r.amount + ' ' + (r.asset === 'native' ? 'XLM' : r.asset.split(':')[0]));
        const fields = [op.source_account, op.from, op.to, op.transaction_hash, op.type, op.transaction?.memo,
          ...Object.entries(op).filter(([key]) => key.includes('asset')).map(([, v]) => v === 'native' ? 'XLM' : v),
          ...reserves.map(r => r.asset), ...amounts];
        if (term && !fields.join(' ').toLowerCase().includes(term)) continue;
        const date = new Date(op.created_at);
        const label = date.toLocaleDateString(i18n.lang(), { dateStyle: 'long' });
        if (label !== day) {
          day = label;
          const heading = document.createElement('h3');
          heading.textContent = label;
          container.append(heading);
        }
        const item = document.createElement('details');
        const summary = document.createElement('summary');
        summary.innerHTML = '<span><b></b><small></small></span><strong></strong>';
        const failed = op.transaction_successful === false;
        summary.firstChild.firstChild.textContent = (failed ? t('status-failed') + ' · ' : '') + t(op.type, op.type);
        const source = op.source_account || '';
        summary.querySelector('small').textContent = source.slice(0,5) + '…' + source.slice(-5) + ' · ' +
          date.toLocaleTimeString(i18n.lang(), { timeStyle: 'short' });
        if (op.type.startsWith('path_payment')) {
          amounts.push(op.source_amount + ' ' + (op.source_asset_code || 'XLM'), op.amount + ' ' + (op.asset_code || 'XLM'));
        }
        summary.lastChild.textContent = amounts.join(op.type.startsWith('path_payment') ? ' → ' : ' · ');
        if (failed) summary.className = 'has-text-danger';
        item.append(summary);
        item.ontoggle = () => {
          if (item.open && item.children.length === 1) {
            item.append(renderOperationComponent(op, t, { showTransactionLink: true, showSource: true, allowLoadEffects: true }));
          }
        };
        container.append(item);
      }
      if (!container.children.length) container.textContent = t('ops-empty');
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
            asset: document.getElementById('filter-asset').value.trim().toUpperCase() || null,
            types: parseTypeTokens(document.getElementById('filter-type').value)
        };
        const list = applyFilters(operations, filters);
        renderOperations(list);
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
            const batch = await fetchOperations(poolId, { limit: 200 });
            if (!isActive()) return;
            operations = batch;
            nextCursor = batch.length < 200 ? null : batch[batch.length - 1].paging_token;
            applyAndRender();
        } catch (e) {
            if (isActive()) {
                console.error(e);
                showError('error-apply-filter', { detail: e.message || t('error-unknown') });
            }
        } finally {
            isLoading = false;
            showLoading(false);
            if (loadMoreBtn) loadMoreBtn.disabled = !nextCursor || !isActive();
        }
    };

    const loadInitial = async () => {
        if (isLoading || !isActive()) return;
        isLoading = true;
        if (loadMoreBtn) loadMoreBtn.disabled = true;
        clearError();
        showLoading(true);
        try {
            const batch = await fetchOperations(poolId, { limit: 50 });
            if (!isActive()) return;
            operations = batch;
            nextCursor = batch.length < 50 ? null : batch[batch.length - 1].paging_token;
            setStatus('ok');
            renderOperations(operations);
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
            if (isLoading) return;
            if (!nextCursor) {
                loadMoreBtn.disabled = true;
                return;
            }
            isLoading = true;
            loadMoreBtn.disabled = true;
            showLoading(true);
            try {
                const batch = await fetchOperations(poolId, { cursor: nextCursor, limit: 50 });
                if (!isActive()) return;
                operations = operations.concat(batch);
                nextCursor = batch.length < 50 ? null : batch[batch.length - 1].paging_token;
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
    for (const button of tabs) button.onclick = () => {
      kind = button.dataset.filter;
      applyAndRender();
    };

    const btnApply = document.getElementById('btn-apply-filter');
    if (btnApply) btnApply.addEventListener('click', applyFilterAndReload);

    const btnClear = document.getElementById('btn-clear-filter');
    if (btnClear) {
        btnClear.addEventListener('click', () => {
            if (isLoading) return;
            kind = 'all';
            search.value = '';
            document.getElementById('filter-amount').value = '';
            document.getElementById('filter-asset').value = '';
            document.getElementById('filter-type').value = '';
            applyAndRender();
        });
    }

    ['filter-amount', 'filter-asset', 'filter-type'].forEach(id => {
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

    if (!poolId) {
        showError('error-no-account');
    } else {
        await loadInitial();
    }
}
