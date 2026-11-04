import { assetLabelFull, renderOperationComponent } from '../operation-view.js';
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

function isOutgoing(op, accountId) {
    return op.source_account === accountId || op.from === accountId;
}

function applyFilters(list, filters) {
    return list.filter(op =>
        matchesAmount(op, filters.amount) &&
        matchesAsset(op, filters.asset) &&
        matchesType(op, filters.types) &&
        (!filters.sourceOnly || isOutgoing(op, filters.accountId))
    );
}

function parseTypeTokens(raw) {
    if (!raw.trim()) return [];
    return raw.trim().split(/\s+/).filter(Boolean);
}

function exportToCsv(list, accountId) {
    const header = 'Transaction hash,Date,Operation,From,Token,Amount,To,Token 2,Amount 2,Successful';
    const rows = list.map(op => {
        let from = op.source_account || '';
        let to = '',
            token1 = '', amount1 = '',
            token2 = '', amount2 = '';

        if (op.type === 'payment' || op.type === 'path_payment_strict_receive' || op.type === 'path_payment_strict_send') {
            from = op.from || from;
            to = op.to || '';
            token1 = assetLabelFull(op.asset_code || op.asset_type, op.asset_issuer);
            amount1 = op.amount || '';
        } else if (op.type === 'create_account') {
            to = op.account || '';
            token1 = 'XLM';
            amount1 = op.starting_balance || '';
        } else if (op.type === 'manage_sell_offer' || op.type === 'manage_buy_offer' || op.type === 'create_passive_sell_offer') {
            token1 = assetLabelFull(op.selling_asset_code || op.selling_asset_type, op.selling_asset_issuer);
            amount1 = op.amount || '';
            token2 = assetLabelFull(op.buying_asset_code || op.buying_asset_type, op.buying_asset_issuer);
            amount2 = op.price ? (parseFloat(op.amount) * parseFloat(op.price)).toFixed(7) : '';
        }

        const fields = [
            op.transaction_hash || '',
            op.created_at || '',
            op.type || '',
            from,
            token1,
            amount1,
            to,
            token2,
            amount2,
            op.transaction_successful,
        ];
        return fields.map(field => `"${String(field ?? '').replace(/"/g, '""')}"`).join(',');
    });

    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${accountId}_operations.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    // Освобождаю blob-URL: браузер уже начал скачивание, ссылка больше не нужна.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let currentSessionId = 0;
// AbortController текущей сессии — на модульном уровне, cleanup() должен
// прерывать сетевые запросы после ухода со страницы.
let sessionAbort = null;

export async function init(params, i18n) {
    const sessionId = ++currentSessionId;
    const { t } = i18n;
    const [accountId] = params;

    const accountEl = document.getElementById('account-id');
    const filterErrorEl = document.getElementById('filter-error');
    const loadMoreBtn = document.getElementById('btn-load-more');
    const statusLabel = document.getElementById('status-label');
    const errorBox = document.getElementById('error-box');
    const errorText = document.getElementById('error-text');
    const loader = document.getElementById('loader');
    const container = document.getElementById('operations-container');

    if (accountEl) {
        accountEl.innerHTML = '';
        const a = document.createElement('a');
        a.href = `/account/${encodeURIComponent(accountId)}`;
        a.textContent = accountId;
        accountEl.appendChild(a);
    }

    let operations = [];
    let nextCursor = null;
    let isLoading = false;
    // Фильтры, зафиксированные на момент последней успешной загрузки operations.
    // loadMore/CSV рендерят и выгружают по ним, а не по «сырому» DOM-вводу.
    let activeFilters = null;
    // Сбой первого запроса фильтрации: на экране прежние безфильтровые операции,
    // «Загрузить ещё» блокируется до повторного «Фильтр» или «Сбросить».
    let filterLoadFailed = false;
    const MAX_FILTER_PAGES = 10;
    const btnApply = document.getElementById('btn-apply-filter');


    function setStatus(state, { page, shown, total } = {}) {
        if (!statusLabel) return;
        statusLabel.classList.remove('is-danger', 'is-success', 'is-info');
        const map = {
            ok: ['is-success', 'status-ok', {}],
            error: ['is-danger', 'status-error', {}],
            'deep-loading': ['is-info', 'status-deep-loading', { page }],
            filtered: ['is-info', 'status-filtered', { shown, total }],
            loading: ['is-info', 'status-loading', {}]
        };
        const [cls, key, params] = map[state] || ['is-info', 'status-loading', {}];
        statusLabel.classList.add(cls);
        statusLabel.textContent = t(key, params);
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

    async function fetchOperations(accId, { cursor = null, limit = 50, signal = null } = {}) {
        const url = new URL(`${horizonBase}/accounts/${accId}/operations`);
        url.searchParams.set('order', 'desc');
        url.searchParams.set('limit', limit);
        url.searchParams.set('include_failed', 'true');
        url.searchParams.set('join', 'transactions');
        if (cursor) url.searchParams.set('cursor', cursor);

        const res = await fetch(url.toString(), signal ? { signal } : undefined);
        if (!res.ok) {
            throw new Error(`Horizon error ${res.status}`);
        }
        const data = await res.json();
        return data?._embedded?.records || [];
    }

    function renderOperations(list) {
        if (!container) return;
        container.innerHTML = '';

        if (!list.length) {
            container.innerHTML = `<p class="has-text-grey">${t('ops-empty')}</p>`;
            return;
        }

        list.forEach(op => {
            const box = renderOperationComponent(op, t, {
                showTransactionLink: true,
                showSource: true,
                allowLoadEffects: true
            });
            container.appendChild(box);
        });
    }

    const getFilters = () => {
        const amountFilter = parseAmountFilter(document.getElementById('filter-amount')?.value ?? '', t);
        return {
            amount: amountFilter?.error ? null : amountFilter,
            amountError: amountFilter?.error || null,
            asset: (document.getElementById('filter-asset')?.value ?? '').trim().toUpperCase() || null,
            types: parseTypeTokens(document.getElementById('filter-type')?.value ?? ''),
            sourceOnly: document.getElementById('filter-source')?.checked || false,
            accountId
        };
    };

    // Фильтры по умолчанию: пока пользователь не нажал «Фильтр», loadMore и CSV
    // работают без фильтрации, а не по «сырому» DOM-вводу (который может быть
    // с опечаткой).
    const EMPTY_FILTERS = () => ({ amount: null, amountError: null, asset: null, types: [], sourceOnly: false, accountId });

    const hasActiveFilters = (filters) => !!(filters.amount || filters.asset ||
        filters.types.length || filters.sourceOnly);

    const showFilterError = (filters) => {
        if (filterErrorEl) {
            filterErrorEl.textContent = filters.amountError;
            filterErrorEl.classList.remove('is-hidden');
        }
    };

    const hideFilterError = () => {
        if (filterErrorEl) filterErrorEl.classList.add('is-hidden');
    };

    const applyAndRender = () => {
        // Рендер идёт по зафиксированным activeFilters (состояние последней
        // загрузки), не по текущему вводу в DOM — иначе «Загрузить ещё» при
        // опечатке в полях молча не отрисует новые операции.
        // amountError сюда попасть не может: activeFilters валидирован,
        // EMPTY_FILTERS() всегда amountError: null.
        const filters = activeFilters || EMPTY_FILTERS();
        hideFilterError();

        const list = applyFilters(operations, filters);
        renderOperations(list);
        if (hasActiveFilters(filters)) {
            setStatus('filtered', { shown: list.length, total: operations.length });
        } else {
            setStatus('ok');
        }
        if (loadMoreBtn) loadMoreBtn.disabled = !nextCursor;
    };

    const applyFilterAndReload = async () => {
        const filters = getFilters();
        if (filters.amountError) {
            showFilterError(filters);
            return;
        }
        hideFilterError();

        if (isLoading) return;
        isLoading = true;
        filterLoadFailed = false;
        setBusy(true);
        clearError();
        sessionAbort = new AbortController();
        const { signal } = sessionAbort;

        const hasActiveFilter = hasActiveFilters(filters);

        setStatus('loading');
        showLoading(true);
        // Аккумуляторы вне try: catch фиксирует частично загруженное.
        let loadedOps = [];
        let currentCursor = null;
        try {
            const batch = await fetchOperations(accountId, { limit: 200, signal });
            loadedOps = batch;
            currentCursor = batch.length < 200 ? null : batch[batch.length - 1].paging_token;

            let list = applyFilters(loadedOps, filters);
            // Автодогрузка: если фильтр активен и ничего не нашлось — идём вглубь
            // до MAX_FILTER_PAGES страниц (по 200 операций) или конца ленты.
            if (hasActiveFilter && !list.length) {
                for (let page = 2; page <= MAX_FILTER_PAGES && currentCursor; page++) {
                    if (sessionId !== currentSessionId) break;
                    setStatus('deep-loading', { page });
                    const more = await fetchOperations(accountId, { cursor: currentCursor, limit: 200, signal });
                    loadedOps = loadedOps.concat(more);
                    currentCursor = more.length < 200 ? null : more[more.length - 1].paging_token;
                    list = applyFilters(more, filters);
                    if (list.length || !currentCursor) break;
                }
            }

            // Фиксируем состояние только после успешного завершения всей загрузки.
            if (sessionId !== currentSessionId) return;
            operations = loadedOps;
            nextCursor = currentCursor;
            activeFilters = filters;
            filterLoadFailed = false;
            applyAndRender();
        } catch (e) {
            if (sessionId !== currentSessionId) return;
            console.error(e);
            // Частично загруженное не теряем: фиксируем то, что успели, курсор —
            // на хвост последней удавшейся пачки, чтобы «Загрузить ещё» продолжало ленту.
            // При сбое ПЕРВОГО запроса (ничего не успело загрузиться) сохраняю прежний
            // экран — иначе ошибка сети стёрла бы всю видимую историю.
            if (loadedOps.length > 0) {
                operations = loadedOps;
                nextCursor = currentCursor;
                activeFilters = hasActiveFilter ? filters : null;
                // Сначала рендер, потом ошибка: applyAndRender перезаписал бы статус.
                applyAndRender();
            } else {
                // Сбой первого запроса: на экране прежние (безфильтровые) операции,
                // курсор прежний, но фильтр так и не применён — блокирую «Загрузить
                // ещё», чтобы не подмешивать новые операции к неприменённому фильтру.
                filterLoadFailed = true;
            }
            showError('error-apply-filter', { detail: e.message || t('error-unknown') });
        } finally {
            if (sessionId === currentSessionId) {
                isLoading = false;
                setBusy(false);
                showLoading(false);
            }
        }
    };

    const loadInitial = async () => {
        if (isLoading) return;
        isLoading = true;
        setBusy(true);
        clearError();
        setStatus('loading');
        showLoading(true);
        try {
            sessionAbort = new AbortController();
            const batch = await fetchOperations(accountId, { limit: 50, signal: sessionAbort.signal });
            if (sessionId !== currentSessionId) return;
            operations = batch;
            nextCursor = batch.length < 50 ? null : batch[batch.length - 1].paging_token;
            activeFilters = null;
            setStatus('ok');
            renderOperations(operations);
        } catch (e) {
            if (sessionId !== currentSessionId) return;
            console.error(e);
            showError('error-load-ops', { detail: e.message || t('error-unknown') });
        } finally {
            if (sessionId === currentSessionId) {
                isLoading = false;
                setBusy(false);
                showLoading(false);
            }
        }
    };

    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', async () => {
            if (isLoading) return;
            if (!nextCursor) {
                loadMoreBtn.disabled = true;
                return;
            }
            // Фильтрация упала на первом запросе: курсор ведёт безфильтровую
            // ленту, подмешивать её к неприменённому фильтру нельзя.
            if (filterLoadFailed) return;
            isLoading = true;
            setBusy(true);
            clearError();
            sessionAbort = new AbortController();
            const { signal } = sessionAbort;
            showLoading(true);
            try {
                // При активном фильтре пачка 200: шаг 50 при разреженном фильтре
                // почти всегда пуст и заставляет кликать многократно.
                const limit = hasActiveFilters(activeFilters || EMPTY_FILTERS()) ? 200 : 50;
                const batch = await fetchOperations(accountId, { cursor: nextCursor, limit, signal });
                if (sessionId !== currentSessionId) return;
                if (!batch.length || batch.length < limit) {
                    nextCursor = null;
                } else {
                    nextCursor = batch[batch.length - 1].paging_token;
                }
                operations = operations.concat(batch);
                applyAndRender();
            } catch (e) {
                if (sessionId !== currentSessionId) return;
                console.error(e);
                showError('error-load-more', { detail: e.message || t('error-unknown') });
            } finally {
                if (sessionId === currentSessionId) {
                    isLoading = false;
                    setBusy(false);
                    showLoading(false);
                }
            }
        });
    }

    if (btnApply) btnApply.addEventListener('click', applyFilterAndReload);

    const btnClear = document.getElementById('btn-clear-filter');
    const btnExport = document.getElementById('btn-export-csv');
    // Визуальная блокировка вспомогательных кнопок на время загрузки: клики всё
    // равно игнорируются isLoading, но активный вид выглядит как зависание.
    const setBusy = (busy) => {
        if (btnApply) btnApply.disabled = busy;
        if (loadMoreBtn) loadMoreBtn.disabled = busy || !nextCursor || filterLoadFailed;
        if (btnClear) btnClear.disabled = busy;
        if (btnExport) btnExport.disabled = busy;
    };
    if (btnClear) {
        btnClear.addEventListener('click', () => {
            if (isLoading) return;
            clearError();
            ['filter-amount', 'filter-asset', 'filter-type', 'filter-source'].forEach(id => {
                const input = document.getElementById(id);
                if (input) {
                    if (input.type === 'checkbox') input.checked = false;
                    else input.value = '';
                }
            });
            activeFilters = null;
            filterLoadFailed = false;
            applyAndRender();
        });
    }

    ['filter-amount', 'filter-asset', 'filter-type', 'filter-source'].forEach(id => {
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

    if (btnExport) {
        btnExport.addEventListener('click', () => {
            if (isLoading) return;
            // Экспорт отражает то, что на экране: по зафиксированным activeFilters,
            // а не по сырым значениям полей, которые пользователь мог поменять.
            const filters = activeFilters || EMPTY_FILTERS();
            const list = applyFilters(operations, filters);
            exportToCsv(list, accountId);
        });
    }

    if (!accountId) {
        showError('error-no-account');
    } else {
        await loadInitial();
    }
}

export function cleanup() {
    currentSessionId++;
    if (sessionAbort) sessionAbort.abort();
    sessionAbort = null;
}
