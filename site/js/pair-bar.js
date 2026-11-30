import { shorten } from './common.js';
import { findCounterAssets } from './asset-utils.js';

const PAGES = ['orderbook', 'charts'];

/**
 * Shared header of the pair pages (orderbook and charts): pair selector, manual input,
 * "swap pair" and the tabs between the two pages. The pages keep their own routes and data;
 * the bar keeps `?counter=` in the URL and hands the chosen pair to the page via `onChange`.
 *
 * @param {HTMLElement} host
 * @param {{ baseCode: string, baseIssuer: string, page: string, t: Function, onChange: Function }} options
 */
export function mountPairBar(host, { baseCode, baseIssuer, page, t, onChange }) {
    const baseParam = baseCode === 'XLM' ? 'XLM' : `${baseCode}-${baseIssuer}`;

    const pairId = (counter) => (counter.type === 'native' ? 'XLM' : `${counter.code}-${counter.issuer}`);
    const pageHref = (target, counter) => {
        const path = `/asset/${encodeURIComponent(baseParam)}/${target}`;
        return counter ? `${path}?counter=${encodeURIComponent(pairId(counter))}` : path;
    };

    host.innerHTML = `
        <div class="field">
            <div class="is-flex is-align-items-center is-justify-content-space-between mb-2">
                <label class="label mb-0">${t('select-counter')}</label>
                <button class="button is-small is-light" id="btn-swap-pair" disabled>${t('swap-pair')}</button>
            </div>
            <div class="control">
                <div class="select is-fullwidth is-loading" id="select-wrapper">
                    <select id="counter-select">
                        <option value="" selected disabled>${t('loading-pools')}</option>
                    </select>
                </div>
            </div>
        </div>

        <div class="field mb-0">
            <label class="label">${t('manual-input')}</label>
            <div class="field has-addons mb-0">
                <div class="control is-expanded">
                    <input class="input" type="text" id="manual-input" placeholder="XLM or CODE-ISSUER">
                </div>
                <div class="control">
                    <button class="button is-info" id="btn-show">${t('btn-show')}</button>
                </div>
            </div>
            <p class="help is-danger is-hidden mt-1" id="pair-bar-error"></p>
        </div>

        <div class="tabs is-toggle is-fullwidth mt-4 mb-0" id="pair-tabs">
            <ul>
                ${PAGES.map((target) => `
                    <li data-page="${target}" class="${target === page ? 'is-active' : ''}">
                        <a href="${pageHref(target)}">${t(`tab-${target}`)}</a>
                    </li>`).join('')}
            </ul>
        </div>`;

    const selectWrapper = host.querySelector('#select-wrapper');
    const selectEl = host.querySelector('#counter-select');
    const manualInput = host.querySelector('#manual-input');
    const btnShow = host.querySelector('#btn-show');
    const swapBtn = host.querySelector('#btn-swap-pair');
    const errorEl = host.querySelector('#pair-bar-error');
    const tabsEl = host.querySelector('#pair-tabs');

    let current = null;

    function updateTabs() {
        tabsEl.querySelectorAll('li').forEach((li) => {
            li.querySelector('a').href = pageHref(li.dataset.page, current);
        });
    }

    const optionFor = (counter) => [...selectEl.options].find((o) => {
        if (!o.value.startsWith('{')) return false; // placeholders and error messages carry no pair
        const v = JSON.parse(o.value);
        return v.code === counter.code && (v.issuer || null) === (counter.issuer || null);
    });

    /** The pair is chosen: sync the URL and tell the page. */
    function pick(counter, { keepInput = false } = {}) {
        current = counter;
        const option = optionFor(counter);
        selectEl.value = option ? option.value : '';
        if (!keepInput) manualInput.value = '';
        errorEl.classList.add('is-hidden');
        swapBtn.disabled = false;
        updateTabs();
        const url = new URL(window.location);
        url.searchParams.set('counter', pairId(counter));
        window.history.replaceState(null, '', url);
        onChange(counter);
    }

    /** «XLM» or «CODE-ISSUER» typed by hand: works even when the pair is not in the list. */
    function show(value) {
        const val = value.trim();
        if (!val) return;
        if (val.toUpperCase() === 'XLM') {
            pick({ code: 'XLM', issuer: null, type: 'native' }, { keepInput: true });
        } else if (val.includes('-')) {
            const [code, issuer] = val.split('-');
            pick({ code, issuer, type: 'credit_alphanum' }, { keepInput: true }); // approximate
        } else {
            errorEl.textContent = t('invalid-format');
            errorEl.classList.remove('is-hidden');
        }
    }

    selectEl.addEventListener('change', () => {
        if (!selectEl.value) return;
        pick(JSON.parse(selectEl.value));
    });

    btnShow.addEventListener('click', () => show(manualInput.value));

    swapBtn.addEventListener('click', () => {
        if (!current) return;
        const url = new URL(window.location);
        url.pathname = `/asset/${encodeURIComponent(pairId(current))}/${page}`;
        url.searchParams.set('counter', baseParam);
        window.history.pushState(null, '', url);
        window.dispatchEvent(new Event('popstate'));
    });

    /** The pair named in the URL (?counter=), typed or picked from the list. */
    function applyUrlPair() {
        const counterParam = new URLSearchParams(window.location.search).get('counter');
        if (!counterParam) return;
        let code = counterParam;
        let issuer = null;
        if (counterParam.includes('-')) [code, issuer] = counterParam.split('-');
        const option = optionFor({ code, issuer });
        if (option) {
            pick(JSON.parse(option.value));
        } else {
            // A pair the list does not know: load it as typed
            manualInput.value = counterParam;
            show(counterParam);
        }
    }

    findCounterAssets(baseCode, baseIssuer).then(counters => {
        if (!host.isConnected) return; // the user already left this page
        selectEl.innerHTML = `<option value="" selected disabled>${t('select-counter')}</option>`;

        counters.forEach(p => {
            const opt = document.createElement('option');
            opt.value = JSON.stringify(p); // the pair travels to the page as JSON
            const issuerShort = p.issuer ? ` (${shorten(p.issuer)})` : '';
            opt.textContent = `${p.code}${issuerShort}`;
            selectEl.appendChild(opt);
        });
        selectWrapper.classList.remove('is-loading');

        if (current) {
            // The user typed a pair before the list arrived: just show it as selected
            const option = optionFor(current);
            if (option) selectEl.value = option.value;
            return;
        }
        applyUrlPair();
    }).catch(e => {
        console.error(e);
        if (!host.isConnected) return;
        selectEl.innerHTML = `<option value="">${t('error-loading-pools')}</option>`;
        selectWrapper.classList.remove('is-loading');
        // Without the list the pair from the URL still has to load (a cached book, the archive)
        if (!current) applyUrlPair();
    });
}
