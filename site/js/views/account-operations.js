import { assetLabelFull, renderOperationComponent } from '../operation-view.js';
import { shorten, getHorizonURL } from '../common.js';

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
            if (num < filter.min || num > filter.max) return;
            if (!filter.op) matched = true;
            else if (filter.op === '>' && num > filter.value) matched = true;
            else if (filter.op === '<' && num < filter.value) matched = true;
            else if (filter.op === '=' && num === filter.value) matched = true;
        });
    };
    visit({ ...op, transaction: null });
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
            if (upper.split(':')[0] === needle || (upper === 'NATIVE' && needle === 'XLM')) found = true;
        });
    };
    visit({ ...op, transaction: null });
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

function category(op, id) {
  if (op.type.startsWith('path_payment')) return 'swap';
  if (op.type === 'payment' || op.type === 'create_account') {
    const from = op.from || op.funder || op.source_account;
    const to = op.to || op.account;
    if (to === id && from !== id) return 'in';
    if (from === id && to !== id) return 'out';
  }
  return 'other';
}

function matchesQuery(op, query) {
  if (!query) return true;
  const values = [op.transaction?.memo, op.transaction_hash, op.type];
  for (const [key, value] of Object.entries(op)) {
    if (typeof value === 'string' && /asset|account|from|^to|issuer|funder|trustee|trustor|destination|contract/.test(key)) {
      values.push(value === 'native' ? 'XLM' : value);
    }
  }
  return values.some(value => value && String(value).toLowerCase().includes(query));
}

function applyFilters(list, filters) {
    return list.filter(op =>
        (!filters.group || filters.group === category(op, filters.accountId)) &&
        (!filters.exact || filters.exact === op.type) &&
        matchesQuery(op, filters.query) &&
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
            if (op.type.startsWith('path_payment')) {
              token2 = assetLabelFull(op.source_asset_code || op.source_asset_type, op.source_asset_issuer);
              amount2 = op.source_amount || '';
            }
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
        a.textContent = shorten(accountId);
        a.title = accountId;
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

    const query = document.getElementById('ops-query');
    const tabs = document.querySelectorAll('.ops-tabs button');
    const panel = document.getElementById('ops-filters');
    const toggle = document.getElementById('ops-toggle');
    const exact = document.getElementById('ops-kind');
    const minimum = document.getElementById('ops-min');
    const maximum = document.getElementById('ops-max');
    let group = null;

    document.getElementById('ops-theme').onclick = () => {
      const html = document.documentElement;
      const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      html.dataset.theme = dark ? 'light' : 'dark';
    };
    toggle.onclick = () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
    };

    const types = new Set(['payment', 'create_account', 'path_payment_strict_send', 'path_payment_strict_receive',
      'manage_sell_offer', 'manage_buy_offer', 'change_trust', 'manage_data', 'invoke_host_function']);
    function addTypes() {
      for (const op of operations) types.add(op.type);
      const selected = exact.value;
      exact.length = 1;
      for (const type of types) exact.add(new Option(t(type, type), type));
      exact.value = selected;
    }

    function amountText(amount, asset) {
      if (!amount) return '';
      return String(amount).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') + ' ' + (asset || 'XLM');
    }

    function renderOperations(list) {
      container.replaceChildren();
      if (!list.length) {
        const empty = document.createElement('p');
        empty.className = 'p-5 has-text-centered';
        empty.textContent = t('ops-empty');
        container.append(empty);
        return;
      }

      const date = new Intl.DateTimeFormat(i18n.lang(), { dateStyle: 'long' });
      const time = new Intl.DateTimeFormat(i18n.lang(), { timeStyle: 'short' });
      const fragment = document.createDocumentFragment();
      let day;
      for (const op of list) {
        const created = new Date(op.created_at);
        const label = date.format(created);
        if (label !== day) {
          day = label;
          const heading = document.createElement('h2');
          heading.className = 'ops-day';
          heading.textContent = day;
          fragment.append(heading);
        }

        const kind = category(op, accountId);
        const failed = op.transaction_successful === false || op.transaction?.successful === false;
        const item = document.createElement('details');
        item.className = 'ops-row';
        const summary = document.createElement('summary');
        summary.className = failed ? 'failed' : kind;
        summary.innerHTML = '<time></time><span class="ops-icon"></span><span><b></b><small></small></span><strong></strong>';
        summary.querySelector('time').textContent = time.format(created);
        summary.querySelector('.ops-icon').textContent = failed ? '×' : { in: '↙', out: '↗', swap: '⇄', other: '◇' }[kind];
        const name = t(op.type, op.type);
        summary.querySelector('b').textContent = failed ? t('status-failed') + ' · ' + name : name;
        const target = kind === 'in' ? op.from || op.funder : op.to || op.account;
        summary.querySelector('small').textContent = shorten(target || op.asset_issuer || op.source_account);
        const amount = summary.querySelector('strong');
        if (kind === 'swap') {
          amount.textContent = amountText(op.source_amount, op.source_asset_code) + ' → ' + amountText(op.amount, op.asset_code);
        } else if (kind === 'in' || kind === 'out') {
          const sign = failed ? '' : kind === 'in' ? '+ ' : '− ';
          amount.textContent = sign + amountText(op.amount || op.starting_balance, op.asset_code);
        } else if (op.selling_asset_type) {
          amount.textContent = (op.selling_asset_code || 'XLM') + ' / ' + (op.buying_asset_code || 'XLM');
        } else {
          amount.textContent = op.asset_code || '';
        }

        item.append(summary);
        item.ontoggle = () => {
          if (!item.open || item.children.length > 1) return;
          item.append(renderOperationComponent(op, t, {
            showTransactionLink: true, showSource: true, allowLoadEffects: true
          }));
        };
        fragment.append(item);
      }
      container.append(fragment);
    }

    const quick = () => ({ group, query: query.value.trim().toLowerCase() });
    const getFilters = () => {
        const amountFilter = parseAmountFilter(document.getElementById('filter-amount').value, t);
        const min = minimum.value.trim().replace(',', '.');
        const max = maximum.value.trim().replace(',', '.');
        const invalid = [min, max].some(v => v && !/^\d+(?:\.\d+)?$/.test(v)) || (min && max && Number(min) > Number(max));
        return {
            ...quick(),
            exact: exact.value,
            amount: min || max ? { ...amountFilter, min: Number(min), max: max ? Number(max) : Infinity } : amountFilter,
            amountError: invalid ? t('range-error') : amountFilter?.error,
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

    const hasActiveFilters = (filters) => !!(filters.query || filters.group || filters.exact || filters.amount || filters.asset ||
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
        const filters = { ...(activeFilters || EMPTY_FILTERS()), ...quick() };
        hideFilterError();

        const list = applyFilters(operations, filters);
        renderOperations(list);
        setStatus('filtered', { shown: list.length, total: operations.length });
        if (loadMoreBtn) loadMoreBtn.disabled = !nextCursor || filterLoadFailed;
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
            applyAndRender();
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
                const limit = hasActiveFilters({ ...(activeFilters || EMPTY_FILTERS()), ...quick() }) ? 200 : 50;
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

    function selectGroup(value) {
      group = value === 'all' ? null : value;
      for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.kind === value));
    }
    tabs.forEach(tab => {
      tab.onclick = () => {
        selectGroup(tab.dataset.kind);
        applyAndRender();
      };
    });
    query.oninput = applyAndRender;

    const btnClear = document.getElementById('btn-clear-filter');
    const btnExport = document.getElementById('btn-export-csv');
    // Визуальная блокировка вспомогательных кнопок на время загрузки: клики всё
    // равно игнорируются isLoading, но активный вид выглядит как зависание.
    const setBusy = (busy) => {
        query.disabled = busy;
        tabs.forEach(tab => { tab.disabled = busy; });
        if (!busy) addTypes();
        if (btnApply) btnApply.disabled = busy;
        if (loadMoreBtn) loadMoreBtn.disabled = busy || !nextCursor || filterLoadFailed;
        if (btnClear) btnClear.disabled = busy;
        if (btnExport) btnExport.disabled = busy;
    };
    if (btnClear) {
        btnClear.addEventListener('click', () => {
            if (isLoading) return;
            clearError();
            selectGroup('all');
            query.value = minimum.value = maximum.value = exact.value = '';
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

    ['filter-amount', 'filter-asset', 'filter-type', 'filter-source', 'ops-min', 'ops-max', 'ops-query'].forEach(id => {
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
            const filters = { ...(activeFilters || EMPTY_FILTERS()), ...quick() };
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
