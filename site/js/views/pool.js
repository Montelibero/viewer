import { shorten, getHorizonURL, setPageTitle } from '../common.js';

const horizonBase = getHorizonURL();

export async function init(params, i18n) {
    const root = document.querySelector('.market-view');
    const get = id => root.querySelector('#' + id);
    get('market-theme').onclick = () => {
      const html = document.documentElement;
      const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      html.dataset.theme = dark ? 'light' : 'dark';
    };
    const { t } = i18n;
    const [poolId] = params;

    setPageTitle('Pool ' + shorten(poolId));

    // UI References
    const statusLabel = document.getElementById('status-label');
    const errorBox = document.getElementById('error-box');
    const errorText = document.getElementById('error-text');
    const loader = document.getElementById('loader');
    const poolIdEl = document.getElementById('pool-id');
    const holdersBox = document.getElementById('holders-box');
    const holdersList = document.getElementById('holders-list');
    const holdersLoader = document.getElementById('holders-loader');

    let holdersData = null;
    let totalShares = 0;

    if (poolIdEl) poolIdEl.textContent = poolId;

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

    function renderReserves(reserves) {
        const listEl = document.getElementById('reserves');
        if (!listEl) return;
        listEl.innerHTML = '';

        if (!reserves?.length) {
            listEl.textContent = t('reserves-empty');
            return;
        }

        const codeOf = (asset) => asset === 'native' ? 'XLM' : asset.split(':')[0];

        reserves.forEach(r => {
            const li = document.createElement('li');
            li.className = 'mb-2';

            let assetLabelStr = '';
            if (r.asset === 'native') {
                assetLabelStr = 'XLM';
            } else {
                const [code, issuer] = r.asset.split(':');
                const display = `${code || '—'} · ${issuer ? shorten(issuer) : '—'}`;
                assetLabelStr = display;
                if (code && issuer) {
                    const link = document.createElement('a');
                    link.href = `/asset/${encodeURIComponent(`${code}-${issuer}`)}`;
                    link.textContent = display;
                    link.className = 'has-text-weight-semibold';
                    li.appendChild(link);
                }
            }

            if (!li.childNodes.length) {
                const strong = document.createElement('strong');
                strong.textContent = assetLabelStr;
                li.appendChild(strong);
            }

            const amount = document.createElement('div');
            amount.innerHTML = `${t('amount-label')}: <span class="has-text-weight-semibold">${r.amount}</span>`;
            li.appendChild(amount);

            listEl.appendChild(li);
        });

        if (reserves.length === 2) {
            const a = reserves[0];
            const b = reserves[1];
            const amA = parseFloat(a.amount);
            const amB = parseFloat(b.amount);
            const toUrlAsset = (asset) => asset === 'native' ? 'XLM' : asset.replace(':', '-');

            if (amA > 0 && amB > 0) {
                const codeA = codeOf(a.asset);
                const codeB = codeOf(b.asset);
                const fmt = (v) => v.toLocaleString(undefined, { maximumFractionDigits: 7 });
                const priceBox = document.createElement('li');
                priceBox.className = 'mt-3';
                priceBox.style.listStyle = 'none';
                priceBox.innerHTML = `
                    <div class="has-text-weight-semibold mb-1">${t('fair-price-label')}</div>
                    <div class="is-mono is-size-7 has-text-success">1 ${codeA} = ${fmt(amB / amA)} ${codeB}</div>
                    <div class="is-mono is-size-7 has-text-danger">1 ${codeB} = ${fmt(amA / amB)} ${codeA}</div>
                `;
                listEl.appendChild(priceBox);
            }

            const obLi = document.createElement('li');
            obLi.className = 'mt-2';
            obLi.style.listStyle = 'none';
            const base = toUrlAsset(a.asset);
            const counter = toUrlAsset(b.asset);
            obLi.innerHTML = `${t('see-also')}: <a href="/asset/${encodeURIComponent(base)}/orderbook?counter=${encodeURIComponent(counter)}">${t('link-orderbook')}</a>`;
            listEl.appendChild(obLi);
        }
    }

    function renderPool(pool) {
        if (poolIdEl) poolIdEl.textContent = pool.id;
        const typeEl = document.getElementById('pool-type');
        const feeEl = document.getElementById('pool-fee');
        const sharesEl = document.getElementById('pool-shares');
        const tlEl = document.getElementById('pool-tl');
        const updatedEl = document.getElementById('pool-updated');

        if(typeEl) typeEl.textContent = pool.type || '—';
        totalShares = Number(pool.total_shares);
        get('pool-pair').textContent = pool.reserves.map(r => r.asset === 'native' ? 'XLM' : r.asset.split(':')[0]).join(' / ');
        feeEl.textContent = pool.fee_bp == null ? '—' : (pool.fee_bp / 100).toFixed(2) + '%';
        if(sharesEl) sharesEl.textContent = pool.total_shares ?? '—';
        if(tlEl) tlEl.textContent = pool.total_trustlines ?? '—';
        if(updatedEl) updatedEl.textContent = pool.last_modified_time ? `${t('updated-label')}: ${pool.last_modified_time}` : '';

        setStatus('ok');

        renderReserves(pool.reserves);

        const btnOps = document.getElementById('btn-operations');
        if(btnOps) btnOps.href = `/pool/${pool.id}/operations`;

        const btnCharts = document.getElementById('btn-charts');
        if(btnCharts) btnCharts.href = `/pool/${pool.id}/charts`;

        // External links
        const stellarXBtn = document.getElementById('btn-stellarx');
        const scopulyBtn = document.getElementById('btn-scopuly');
        const expertBtn = document.getElementById('btn-expert');

        const reserves = Array.isArray(pool.reserves) ? pool.reserves : [];
        const assetPathPart = (asset) => {
            if (!asset) return null;
            if (asset === 'native') return 'native';
            const [code, issuer] = asset.split(':');
            if (!code || !issuer) return null;
            return `${code}:${issuer}`;
        };
        let stellarXPath = null;
        if (reserves.length === 2) {
            const parts = reserves.map(r => assetPathPart(r.asset)).filter(Boolean);
            if (parts.length === 2) {
                parts.sort((a, b) => {
                    if (a === 'native') return -1;
                    if (b === 'native') return 1;
                    return a.localeCompare(b);
                });
                stellarXPath = `https://www.stellarx.com/amm/analytics/${parts[0]}/${parts[1]}`;
            }
        }
        if (stellarXBtn) {
            if (stellarXPath) {
                stellarXBtn.href = stellarXPath;
                stellarXBtn.classList.remove('is-static');
                stellarXBtn.target = '_blank';
                stellarXBtn.rel = 'noreferrer';
            } else {
                stellarXBtn.href = '#';
                stellarXBtn.classList.add('is-static');
            }
        }

        if (scopulyBtn) {
            scopulyBtn.href = `https://scopuly.com/pool/${pool.id}`;
            scopulyBtn.target = '_blank';
            scopulyBtn.rel = 'noreferrer';
        }

        if (expertBtn) {
            expertBtn.href = `https://stellar.expert/explorer/public/liquidity-pool/${pool.id}`;
            expertBtn.target = '_blank';
            expertBtn.rel = 'noreferrer';
        }
    }

    async function loadPool() {
        if (!poolId) {
            showError('error-no-pool-id');
            return;
        }

        clearError();
        setStatus('loading');
        showLoading(true);

        try {
            const res = await fetch(`${horizonBase}/liquidity_pools/${poolId}`);
            if (!res.ok) {
                throw new Error(`Horizon error ${res.status}`);
            }
            const data = await res.json();
            renderPool(data);
        } catch (e) {
            console.error(e);
            showError('error-load-pool', { detail: e.message || t('error-unknown') });
        } finally {
            showLoading(false);
        }
    }

    async function fetchAllHolders() {
        const holders = [];
        let nextUrl = `${horizonBase}/accounts?liquidity_pool=${poolId}&limit=200&order=asc`;
        let lastCursor = null;

        while (nextUrl) {
            const res = await fetch(nextUrl);
            if (!res.ok) throw new Error(`Horizon error ${res.status}`);

            const data = await res.json();
            const records = data?._embedded?.records || [];

            records.forEach(r => {
                const assetBalance = r.balances.find(b => b.liquidity_pool_id === poolId);
                holders.push({
                    id: r.id,
                    balance: parseFloat(assetBalance?.balance || 0)
                });
            });

            if (!records.length) break;

            const nextHref = data?._links?.next?.href;
            if (!nextHref) break;
            const parsed = new URL(nextHref);
            const cursor = parsed.searchParams.get('cursor');
            if (!cursor || cursor === lastCursor) break;
            lastCursor = cursor;
            nextUrl = nextHref;
        }

        return holders;
    }

    function renderHolders(holders) {
        if (!holdersList) return;
        holdersList.innerHTML = '';

        if (!holders.length) {
            holdersList.textContent = t('holders-empty');
            return;
        }

        const table = document.createElement('table');
        table.className = 'table is-fullwidth is-striped is-hoverable is-size-7';

        const thead = document.createElement('thead');
        thead.innerHTML = `<tr><th>${t('holders-th-account')}</th><th class="has-text-right">${t('holders-th-balance')}</th></tr>`;
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        holders.forEach(h => {
            const row = document.createElement('tr');

            const cellId = document.createElement('td');
            const idLink = document.createElement('a');
            idLink.href = `/account/${h.id}`;
            idLink.textContent = shorten(h.id);
            idLink.className = 'is-mono';
            cellId.appendChild(idLink);

            const cellBalance = document.createElement('td');
            cellBalance.className = 'has-text-right is-mono';
            cellBalance.textContent = h.balance.toFixed(7);
            if (totalShares > 0) {
              const fraction = h.balance / totalShares;
              const share = document.createElement('small');
              share.textContent = fraction.toLocaleString(i18n.lang(), { style: 'percent', maximumFractionDigits: 5 });
              const bar = document.createElement('progress');
              bar.value = fraction;
              cellBalance.append(share, bar);
            }

            row.appendChild(cellId);
            row.appendChild(cellBalance);
            tbody.appendChild(row);
        });

        table.appendChild(tbody);
        holdersList.appendChild(table);
    }

    async function loadHolders() {
        if (!poolId || !holdersBox) return;

        holdersBox.classList.remove('is-hidden');
        btnHolders.disabled = true;

        if (holdersLoader) {
            holdersLoader.textContent = t('loader-text');
            holdersLoader.classList.remove('is-hidden');
        }

        try {
            const holders = (await fetchAllHolders())
                .sort((a, b) => b.balance - a.balance);

            holdersData = holders;
            renderHolders(holders);
        } catch (e) {
            console.error(e);
            showError('error-load-holders', { detail: e.message || t('error-unknown') });
        } finally {
            btnHolders.disabled = false;
            if (holdersLoader) holdersLoader.classList.add('is-hidden');
        }
    }

    const btnHolders = document.getElementById('btn-holders');
    if (btnHolders) {
        btnHolders.addEventListener('click', (e) => {
            e.preventDefault();
            if (holdersData) holdersBox.classList.toggle('is-hidden');
            else loadHolders();
        });
    }

    loadPool();
}
