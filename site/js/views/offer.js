import { shorten, getHorizonURL, setPageTitle, escapeHtml } from '../common.js';

const horizonBase = getHorizonURL();

function accountLink(acc, { short = true } = {}) {
    if (!acc) return '—';
    const label = short ? shorten(acc) : acc;
    return `<a class="is-mono" href="/account/${encodeURIComponent(acc)}" title="${escapeHtml(acc)}">${escapeHtml(label)}</a>`;
}

function assetLabel(asset) {
    if (!asset) return '—';
    if (asset.asset_type === 'native') return 'XLM';
    const code = asset.asset_code || '—';
    const issuer = asset.asset_issuer || '';
    const display = `${code} · ${issuer ? shorten(issuer) : '—'}`;
    const href = issuer ? `/asset/${encodeURIComponent(`${code}-${issuer}`)}` : null;
    return href ? `<a href="${href}">${escapeHtml(display)}</a>` : escapeHtml(display);
}

export async function init(params, i18n) {
    const root = document.querySelector('.market-view');
    const get = id => root.querySelector('#' + id);
    get('market-theme').onclick = () => {
      const html = document.documentElement;
      const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      html.dataset.theme = dark ? 'light' : 'dark';
    };
    const { t } = i18n;
    const [offerId] = params;

    setPageTitle('Offer ' + offerId);

    const statusEl = document.getElementById('status-label');
    const errorBox = document.getElementById('error-box');
    const errorText = document.getElementById('error-text');
    const loader = document.getElementById('loader');
    const offerIdEl = document.getElementById('offer-id');
    
    if (offerIdEl) offerIdEl.textContent = offerId;

    const btnTrades = document.getElementById('btn-trades');
    if (btnTrades) btnTrades.href = `/offer/${offerId}/trades`;

    function setStatus(state) {
        if (!statusEl) return;
        statusEl.classList.remove('is-danger', 'is-success', 'is-info');
        let key = 'status-loading';
        if (state === 'ok') {
            statusEl.classList.add('is-success');
            key = 'status-ok';
        } else if (state === 'error') {
            statusEl.classList.add('is-danger');
            key = 'status-error';
        } else {
            statusEl.classList.add('is-info');
        }
        statusEl.textContent = t(key);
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

    async function loadOffer(id) {
        clearError();
        showLoading(true);
        setStatus('loading');

        try {
            const res = await fetch(`${horizonBase}/offers/${encodeURIComponent(id)}`);
            if (!res.ok) {
                let detail = `Horizon error ${res.status}`;
                try {
                    const err = await res.json();
                    if (err?.detail) detail = err.detail;
                } catch (_) {}
                throw new Error(detail);
            }
            const data = await res.json();

            setStatus('ok');

            const sellerEl = document.getElementById('seller');
            const updatedAtEl = document.getElementById('updated-at');
            const ledgerEl = document.getElementById('ledger');
            const detailsEl = document.getElementById('details');
            const rawJsonEl = document.getElementById('raw-json');

            if (offerIdEl) offerIdEl.textContent = data.id || id;
            if (sellerEl) sellerEl.innerHTML = accountLink(data.seller, { short: false });
            if (updatedAtEl) updatedAtEl.textContent = data.last_modified_time || '—';
            if (ledgerEl) ledgerEl.textContent = data.last_modified_ledger || '—';

            const amount = data.amount || '—';
            const price = data.price || (data.price_r ? `${data.price_r.n}/${data.price_r.d}` : '—');
            
            const rate = data.price_r ? data.price_r.n / data.price_r.d : Number(data.price);
            const sell = assetLabel(data.selling);
            const buy = assetLabel(data.buying);
            detailsEl.innerHTML = `
              <div class="market-route">
                <div><small>${t('remaining')}</small><strong>${escapeHtml(amount)}</strong>${sell}</div>
                <span>→</span>
                <div><small>${t('receive')}</small><strong>≈ ${(Number(amount) * rate).toFixed(7)}</strong>${buy}</div>
              </div>
              <p>1 ${sell} = ${escapeHtml(price)} ${buy}</p>
              <p>1 ${buy} ≈ ${(1 / rate).toFixed(7)} ${sell}</p>`;
            get('account-orders').href = '/account/' + encodeURIComponent(data.seller) + '/offers';
            get('account-orders').hidden = false;

            if (rawJsonEl) rawJsonEl.textContent = JSON.stringify(data, null, 2);

        } catch (e) {
            console.error(e);
            showError('error-load-offer', { detail: e.message || t('error-unknown') });
        } finally {
            showLoading(false);
        }
    }

    if (!offerId) {
        showError('error-no-offer-id');
    } else {
        loadOffer(offerId);
    }
}
