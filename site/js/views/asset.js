import { shorten, getHorizonURL, setPageTitle } from '../common.js';

const horizonBase = getHorizonURL();

export async function init(params, i18n, { signal } = {}) {
    const { t } = i18n;
    const [assetParam] = params;

    // UI elements
    const statusLabel = document.getElementById('status-label');
    const errorBox = document.getElementById('error-box');
    const errorText = document.getElementById('error-text');
    const loader = document.getElementById('loader');

    const root = document.querySelector('.asset-view');
    const byId = id => root.querySelector('#' + id);
    const number = new Intl.NumberFormat(i18n.lang(), { maximumFractionDigits: 7 });
    const percent = new Intl.NumberFormat(i18n.lang(), { style: 'percent', maximumFractionDigits: 4 });
    const query = byId('holder-query');
    const more = byId('holder-more');
    let holders = [];
    let limit = 20;
    let supply = 0;

    byId('asset-theme').onclick = () => {
      const html = document.documentElement;
      const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      html.dataset.theme = dark ? 'light' : 'dark';
    };

    function distribution(record) {
      const balances = record.balances || {};
      const accounts = Number(balances.authorized || 0) + Number(balances.authorized_to_maintain_liabilities || 0) + Number(balances.unauthorized || 0);
      const parts = [
        ['dist-accounts', accounts, '#00b69c'],
        ['dist-pools', Number(record.liquidity_pools_amount || 0), '#5388e9'],
        ['dist-contracts', Number(record.contracts_amount || 0), '#9573e5'],
        ['dist-claims', Number(record.claimable_balances_amount || 0), '#edb34f']
      ];
      const sum = parts.reduce((total, [, amount]) => total + amount, 0);
      supply = Number(record.amount ?? sum);
      const ring = byId('asset-ring');
      const legend = byId('asset-legend');
      if (supply - sum > 0.00000005) parts.push(['dist-other', supply - sum, '#8995a5']);
      byId('asset-supply').textContent = number.format(supply);
      byId('asset-circulating').textContent = number.format(accounts);
      const valid = supply > 0 && sum <= supply + 0.00000005;
      if (!valid) {
        ring.hidden = true;
        legend.textContent = supply === 0 ? '0 ' + record.asset_code : t('incomplete');
        return;
      }
      let end = 0;
      const stops = [];
      const center = (name, share) => {
        byId('asset-share').textContent = percent.format(share);
        byId('share-name').textContent = t(name);
      };
      const reset = () => center('metric-supply-label', 1);
      reset();
      for (const [key, amount, color] of parts) {
        const share = amount / supply;
        const start = end;
        end += share * 100;
        stops.push(color + ' ' + start + '% ' + end + '%');
        const button = document.createElement('button');
        button.className = 'asset-line';
        button.style.setProperty('--slice', color);
        button.innerHTML = '<span></span><b></b><small></small>';
        button.firstChild.textContent = t(key);
        button.children[1].textContent = number.format(amount);
        button.lastChild.textContent = percent.format(share);
        button.onmouseenter = button.onfocus = button.onclick = () => center(key, share);
        button.onmouseleave = button.onblur = reset;
        legend.append(button);
      }
      ring.style.background = 'conic-gradient(' + stops.join(',') + ')';
    }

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
        if (loader) loader.classList.toggle('is-hidden', !on);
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

    function renderFlags(flags = {}) {
        const flagsEl = document.getElementById('asset-flags');
        if (!flagsEl) return;
        flagsEl.innerHTML = '';
        const entries = Object.entries(flags);
        if (!entries.length) {
            flagsEl.textContent = t('flags-empty');
            return;
        }
        entries.forEach(([key, val]) => {
            const li = document.createElement('li');
            li.title = key;
            const badge = document.createElement('span');
            badge.className = val ? 'tag is-primary is-light' : 'tag';
            badge.textContent = t(val ? 'yes' : 'no');
            li.append(t(key, key), badge);
            flagsEl.appendChild(li);
        });
    }

    function renderAsset(record) {
        const codeEl = byId('asset-code');
        const issuerEl = byId('asset-issuer');
        const typeEl = byId('asset-type');

        if(codeEl) codeEl.textContent = record.asset_code;
        if(issuerEl) {
            issuerEl.textContent = record.asset_issuer;
            issuerEl.href = `/account/${encodeURIComponent(record.asset_issuer)}`;
        }
        if(typeEl) typeEl.textContent = record.asset_type || '—';

        const setTxt = (id, val) => {
            const el = byId(id);
            if(el) el.textContent = val ?? '—';
        };

        distribution(record);
        setTxt('asset-avatar', record.asset_code[0]);
        setTxt('asset-unit', record.asset_code);
        setTxt('pool-total', number.format(record.liquidity_pools_amount || 0) + ' ' + record.asset_code);
        setTxt('asset-pools', record.liquidity_pools_amount);
        setTxt('asset-claims', record.claimable_balances_amount);
        setTxt('asset-contracts', record.contracts_amount);
        setTxt('asset-num-pools', record.num_liquidity_pools);
        setTxt('asset-num-claims', record.num_claimable_balances);
        setTxt('auth-count', record.accounts?.authorized);

        const accounts = record.accounts || {};
        setTxt('asset-auth', accounts.authorized);
        setTxt('asset-auth-ml', accounts.authorized_to_maintain_liabilities);
        setTxt('asset-unauth', accounts.unauthorized);

        renderFlags(record.flags);

        if (record.contract_id) {
          const link = document.createElement('a');
          link.href = '/contract/' + encodeURIComponent(record.contract_id);
          link.textContent = record.contract_id;
          byId('asset-contract').append(link);
        }
        const href = record._links?.toml?.href;
        if (href && URL.canParse(href)) {
          const url = new URL(href);
          if (url.protocol === 'https:') {
            byId('btn-toml').href = url.href;
            byId('btn-toml').hidden = false;
            byId('asset-domain').href = url.origin;
            byId('asset-domain').textContent = url.hostname + ' ↗';
          }
        }
        byId('asset-body').hidden = false;
        statusLabel.hidden = true;
        setStatus('ok');
    }

    async function loadAsset(code, issuer) {
        clearError();
        setStatus('loading');
        showLoading(true);

        try {
            const url = `${horizonBase}/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${encodeURIComponent(issuer)}&limit=1`;
            const res = await fetch(url, { signal });
            if (!res.ok) {
                throw new Error(`Horizon error ${res.status}`);
            }
            const data = await res.json();
            if (signal?.aborted) return;
            const record = data?._embedded?.records?.[0];
            if (!record) {
                showError('error-asset-not-found');
                return;
            }
            renderAsset(record);
        } catch (e) {
            console.error(e);
            showError('error-load-asset', { detail: e.message || t('error-unknown') });
        } finally {
            showLoading(false);
        }
    }

    async function fetchAllHolders(code, issuer) {
        const holders = [];
        const assetId = `${code}:${issuer}`;
        let nextUrl = `${horizonBase}/accounts?asset=${assetId}&limit=200&order=asc`;
        let lastCursor = null;

        while (nextUrl) {
            const res = await fetch(nextUrl, { signal });
            if (!res.ok) throw new Error(`Horizon error ${res.status}`);

            const data = await res.json();
            const records = data?._embedded?.records || [];

            records.forEach(r => {
                const assetBalance = r.balances.find(b => b.asset_code === code && b.asset_issuer === issuer);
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
            nextUrl = `${horizonBase}/accounts?asset=${assetId}&limit=200&order=asc&cursor=${encodeURIComponent(cursor)}`;
        }

        return holders;
    }

    function renderHolders() {
      const list = byId('holders-list');
      list.replaceChildren();
      const term = query.value.trim().toUpperCase();
      let count = 0;
      for (const [index, holder] of holders.entries()) {
        if (!holder.id.includes(term)) continue;
        if (++count > limit) break;
        const row = document.createElement('a');
        row.className = 'asset-line holder-row';
        row.href = '/account/' + encodeURIComponent(holder.id);
        row.title = holder.id;
        row.innerHTML = '<small></small><span class="is-mono"></span><progress></progress><b></b>';
        row.firstChild.textContent = index + 1;
        row.children[1].textContent = shorten(holder.id);
        const bar = row.children[2];
        bar.max = supply || 1;
        bar.value = holder.balance;
        const share = document.createElement('small');
        share.textContent = supply ? percent.format(holder.balance / supply) : '—';
        row.lastChild.append(number.format(holder.balance), share);
        list.append(row);
      }
      more.hidden = count <= limit;
      if (!count) list.textContent = t('holders-empty');
    }

    query.oninput = () => {
      limit = 20;
      renderHolders();
    };
    more.onclick = () => {
      limit += 20;
      renderHolders();
    };

    async function fetchAllPools(code, issuer) {
        const assetId = `${code}:${issuer}`;
        let nextUrl = `${horizonBase}/liquidity_pools?reserves=${assetId}&limit=200&order=asc`;
        let lastCursor = null;
        const pools = [];

        while (nextUrl) {
            const res = await fetch(nextUrl, { signal });
            if (!res.ok) throw new Error(`Horizon error ${res.status}`);

            const data = await res.json();
            const records = data?._embedded?.records || [];
            pools.push(...records);

            if (!records.length) break;

            const nextHref = data?._links?.next?.href;
            if (!nextHref) break;
            const parsed = new URL(nextHref);
            const cursor = parsed.searchParams.get('cursor');
            if (!cursor || cursor === lastCursor) break;
            lastCursor = cursor;
            nextUrl = `${horizonBase}/liquidity_pools?reserves=${assetId}&limit=200&order=asc&cursor=${encodeURIComponent(cursor)}`;
        }

        // Sort by descending amount of the current asset so that pools with
        // real liquidity appear at the top and scam pools have to actually
        // invest to rise.
        pools.sort((a, b) => {
            const aRes = (a.reserves || []).find(r => r.asset === assetId);
            const bRes = (b.reserves || []).find(r => r.asset === assetId);
            return parseFloat(bRes?.amount || 0) - parseFloat(aRes?.amount || 0);
        });

        return pools;
    }

    function renderPools(pools) {
      const list = byId('pools-list');
      list.replaceChildren();
      if (!pools.length) list.textContent = t('pools-empty');
      for (const pool of pools) {
        const row = document.createElement('a');
        row.className = 'asset-line pool-row';
        row.href = '/pool/' + encodeURIComponent(pool.id);
        row.title = pool.id;
        const names = pool.reserves.map(r => r.asset === 'native' ? 'XLM' : r.asset.split(':')[0]);
        const pair = document.createElement('b');
        const shares = document.createElement('small');
        shares.textContent = shorten(pool.id) + ' · ' + t('pools-th-shares') + ' ' + number.format(pool.total_shares);
        pair.append(names.join(' / '), shares);
        const reserves = document.createElement('span');
        pool.reserves.forEach((reserve, index) => {
          const line = document.createElement('div');
          line.textContent = number.format(reserve.amount) + ' ' + names[index];
          line.title = reserve.asset;
          reserves.append(line);
        });
        row.append(pair, reserves);
        list.append(row);
      }
    }

    async function fetchIssuerOrders(code, issuer) {
        let total = 0;
        let nextUrl = `${horizonBase}/offers?seller=${encodeURIComponent(issuer)}&limit=200&order=asc`;
        let lastCursor = null;

        while (nextUrl) {
            const res = await fetch(nextUrl, { signal });
            if (!res.ok) {
                // Ignore errors for optional metrics
                console.warn('Failed to fetch issuer offers');
                break;
            }

            const data = await res.json();
            const records = data?._embedded?.records || [];

            records.forEach(r => {
                if (r.selling.asset_code === code && r.selling.asset_issuer === issuer) {
                    total += parseFloat(r.amount);
                }
            });

            if (!records.length) break;
            const nextHref = data?._links?.next?.href;
            if (!nextHref) break;
            const parsed = new URL(nextHref);
            const cursor = parsed.searchParams.get('cursor');
            if (!cursor || cursor === lastCursor) break;
            lastCursor = cursor;
            nextUrl = `${horizonBase}/offers?seller=${encodeURIComponent(issuer)}&limit=200&order=asc&cursor=${encodeURIComponent(cursor)}`;
        }
        return total;
    }

    async function fetchIssuerPools(code, issuer) {
        let total = 0;
        // Fetch issuer account to see pool shares
        const accUrl = `${horizonBase}/accounts/${encodeURIComponent(issuer)}`;
        const res = await fetch(accUrl, { signal });
        if (!res.ok) {
             // If account not found or other error, return 0
             return 0;
        }
        const accData = await res.json();
        const balances = accData.balances || [];
        const poolShares = balances.filter(b => b.asset_type === 'liquidity_pool_shares');

        if (!poolShares.length) return 0;

        // For each pool share, fetch pool details
        await Promise.all(poolShares.map(async (share) => {
            try {
                const poolUrl = `${horizonBase}/liquidity_pools/${share.liquidity_pool_id}`;
                const poolRes = await fetch(poolUrl, { signal });
                if (!poolRes.ok) return;
                const poolData = await poolRes.json();

                // Check if this pool contains our asset
                const reserve = poolData.reserves.find(r => r.asset === `${code}:${issuer}`);
                if (reserve) {
                    const poolTotalShares = parseFloat(poolData.total_shares);
                    const userShares = parseFloat(share.balance);
                    const assetReserve = parseFloat(reserve.amount);

                    if (poolTotalShares > 0) {
                        const amount = (userShares / poolTotalShares) * assetReserve;
                        total += amount;
                    }
                }
            } catch (e) {
                console.error(e);
            }
        }));

        return total;
    }

    async function loadExtraMetrics(code, issuer) {
        const ordersEl = document.getElementById('asset-issuer-orders');
        const poolsEl = document.getElementById('asset-issuer-pools');

        if (ordersEl) ordersEl.textContent = '...';
        if (poolsEl) poolsEl.textContent = '...';

        try {
            const [ordersAmount, poolsAmount] = await Promise.all([
                fetchIssuerOrders(code, issuer),
                fetchIssuerPools(code, issuer)
            ]);

            if (ordersEl) ordersEl.textContent = ordersAmount.toFixed(7);
            if (poolsEl) poolsEl.textContent = poolsAmount.toFixed(7);

        } catch (e) {
            console.error('Error loading extra metrics:', e);
            if (ordersEl) ordersEl.textContent = '?';
            if (poolsEl) poolsEl.textContent = '?';
        }
    }

    // Parsing
    let code = '', issuer = '';
    // Expected params: assetParam = "CODE-ISSUER"
    // Handle the case if the code contains hyphen? Usually Stellar codes are alphanumeric.
    // However, split by first hyphen is safer if issuer is always G...
    // But issuer is 56 chars.
    // Let's stick to simple split for now or lastIndexOf if we want to be safe against code having hyphen (which it shouldn't).
    // Actually, "CODE-ISSUER". 
    // If the router matched /asset/(.+), then params[0] is that string.
    
    // Simple parsing logic matching previous
    const idx = assetParam.lastIndexOf('-');
    if (idx > 0) {
        code = assetParam.slice(0, idx);
        issuer = assetParam.slice(idx + 1);
    }

    if (code && issuer) {
        setPageTitle('Asset ' + code + ' by ' + shorten(issuer));
    } else if (assetParam === 'native' || assetParam === 'XLM') {
         setPageTitle('Asset XLM');
    }

    if (!code || !issuer) {
        showError('error-invalid-asset');
        return;
    }

    const loaded = new Set(['metrics']);
    async function openPane(name) {
      for (const button of root.querySelectorAll('[data-pane]')) {
        const selected = button.dataset.pane === name;
        button.setAttribute('aria-pressed', String(selected));
        byId(button.dataset.pane + '-box').hidden = !selected;
      }
      if (loaded.has(name)) return;
      loaded.add(name);
      const list = byId(name + '-list');
      list.textContent = t('loader-text');
      try {
        if (name === 'holders') {
          query.disabled = true;
          holders = await fetchAllHolders(code, issuer);
          holders.sort((a, b) => b.balance - a.balance);
          query.disabled = false;
          renderHolders();
        } else {
          renderPools(await fetchAllPools(code, issuer));
        }
      } catch (error) {
        if (signal?.aborted) return;
        loaded.delete(name);
        const retry = document.createElement('button');
        retry.className = 'button is-small ml-2';
        retry.textContent = t('retry');
        retry.onclick = () => openPane(name);
        list.replaceChildren(t('error-load-' + name), retry);
      }
    }
    for (const button of root.querySelectorAll('[data-pane]')) {
      button.onclick = () => openPane(button.dataset.pane);
    }
    const copy = byId('copy-issuer');
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(issuer);
        copy.textContent = t('copied');
        setTimeout(() => { copy.textContent = t('copy'); }, 1500);
      } catch {
        const range = document.createRange();
        range.selectNodeContents(byId('asset-issuer'));
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      }
    };

    const btnCharts = document.getElementById('btn-charts');
    if (btnCharts) {
        btnCharts.href = `/asset/${encodeURIComponent(assetParam)}/charts`;
    }

    const btnOrderbook = document.getElementById('btn-orderbook');
    if (btnOrderbook) {
        btnOrderbook.href = `/asset/${encodeURIComponent(assetParam)}/orderbook`;
    }

    // Init
    loadAsset(code, issuer).then(() => {
        // Load extra metrics after main asset data to ensure non-blocking
        if (!signal?.aborted && !byId('asset-body').hidden) loadExtraMetrics(code, issuer);
    });
}