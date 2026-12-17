import { shorten, getHorizonURL, setPageTitle, muxedAccountToAccountId } from '../common.js';

const storageKey = 'viewer_account_history';
const icons = {
  account: 'M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
  asset: 'M12 3 21 12 12 21 3 12Z',
  tx: 'M4 7h16m-5-5 5 5-5 5M20 17H4m5-5-5 5 5 5',
  operation: 'M3 6h18M3 12h18M3 18h18',
  contract: 'M7 6 1 12 7 18M17 6 23 12 17 18M14 3 10 21'
};

function classify(value) {
  const upper = value.toUpperCase();
  const account = muxedAccountToAccountId(upper) || upper;
  if (/^G[A-Z2-7]{55}$/.test(account)) return ['account', account];
  if (/^C[A-Z2-7]{55}$/.test(upper)) return ['contract', upper];
  if (/^[0-9a-f]{64}$/i.test(value)) return ['tx', value.toLowerCase()];
  // Preserve numeric asset codes in the supported 3–12 character range.
  if (/^[a-zA-Z0-9]{3,12}$/.test(value)) return ['asset', value];
  if (/^\d+$/.test(value)) return ['operation', value];
}

function loadHistory() {
  try {
    const list = JSON.parse(localStorage.getItem(storageKey) || '[]');
    // Older entries contain only the account address.
    return list.map(item => typeof item === 'string' ? { value: item } : item)
      .filter(item => typeof item?.value === 'string' && classify(item.value));
  } catch {
    return [];
  }
}

export async function init(params, { t, lang }, { signal } = {}) {
  setPageTitle();
  const root = document.querySelector('.viewer-home');
  const theme = root.querySelector('#home-theme');
  document.getElementById('settings-btn')?.before(theme);
  signal?.addEventListener('abort', () => theme.remove(), { once: true });
  theme.onclick = () => {
    const html = document.documentElement;
    const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    html.dataset.theme = dark ? 'light' : 'dark';
  };
  const input = root.querySelector('#search-input');
  const message = root.querySelector('#message');
  const ledger = root.querySelector('#latest-ledger');
  const results = root.querySelector('#home-results');
  const assets = root.querySelector('#asset-results');
  const historyList = root.querySelector('#history');
  const clear = root.querySelector('#clear-history');
  const base = getHorizonURL().replace(/\/$/, '');
  let recent = loadHistory();
  let request = 0;

  fetch(base, { signal }).then(res => res.json()).then(data => {
    const seq = data.history_latest_ledger || data.core_latest_ledger;
    if (!seq) return;
    const link = document.createElement('a');
    link.href = '/ledger/' + seq;
    link.textContent = t('latest-ledger-label') + ' #' + seq;
    const network = data.network_passphrase === 'Public Global Stellar Network ; September 2015'
      ? 'Mainnet' : new URL(base).hostname;
    ledger.append(network, ' · ', link);
    if (data.history_latest_ledger_closed_at) {
      ledger.append(' · ', new Date(data.history_latest_ledger_closed_at).toLocaleString(lang()));
    }
  }).catch(error => {
    if (!signal?.aborted) console.error(error);
  });

  function status(key, error = false) {
    message.textContent = key ? t(key) : '';
    message.classList.toggle('has-text-danger', error);
  }

  function row(type, value, detail, href) {
    const li = document.createElement('li');
    const link = document.createElement(href ? 'a' : 'button');
    link.className = 'home-link';
    if (href) link.href = href;
    else link.onclick = () => example(value);
    link.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="${icons[type]}"/></svg>
      <span><strong></strong><small></small></span>`;
    link.querySelector('strong').textContent = type === 'operation' ? value : shorten(value);
    link.title = value;
    link.querySelector('small').textContent = detail;
    li.append(link);
    return li;
  }

  function emptyRow(key) {
    const li = document.createElement('li');
    li.textContent = t(key);
    return li;
  }

  function renderHistory() {
    historyList.replaceChildren();
    clear.hidden = !recent.length;
    if (!recent.length) historyList.append(emptyRow('history-empty'));
    for (const entry of recent) {
      const [type, value] = classify(entry.value);
      const li = row(type, value, t('kind-' + type), type === 'asset' ? null : '/' + type + '/' + value);
      const date = new Date(entry.at);
      const time = document.createElement('time');
      if (Number.isFinite(date.getTime())) {
        time.dateTime = date.toISOString();
        time.textContent = date.toLocaleString(lang(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      }
      li.firstChild.append(time);
      historyList.append(li);
    }
  }

  function saveHistory(items) {
    recent = items;
    try {
      localStorage.setItem(storageKey, JSON.stringify(items));
    } catch (error) {
      console.warn(error);
    }
    renderHistory();
  }

  clear.onclick = () => saveHistory([]);
  renderHistory();

  function assetRow(asset) {
    const code = asset.asset_code;
    const issuer = asset.asset_issuer;
    const holders = asset.accounts?.authorized || 0;
    const li = row('asset', code, shorten(issuer) + ' · ' + holders + ' ' + t('holders-label'),
      '/asset/' + code + '-' + issuer);
    li.firstChild.title = issuer;
    const toml = asset._links?.toml?.href;
    if (toml) {
      try {
        const domain = new URL(toml).hostname;
        const link = document.createElement('a');
        link.href = 'https://' + domain;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = domain;
        li.append(link);
      } catch { /* Ignore malformed TOML URLs. */ }
    }
    return li;
  }

  async function searchAssets(code) {
    const id = ++request;
    results.hidden = true;
    status('message-loading-assets');
    async function lookup(assetCode) {
      const url = new URL(base + '/assets');
      url.search = new URLSearchParams({ asset_code: assetCode, limit: 100, order: 'desc' });
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error('Horizon ' + res.status);
      return (await res.json())._embedded.records;
    }
    try {
      let records = await lookup(code);
      if (!records.length && id === request && /[a-z]/.test(code)) records = await lookup(code.toUpperCase());
      if (id !== request) return;
      records.sort((a, b) => (b.accounts?.authorized || 0) - (a.accounts?.authorized || 0));
      assets.replaceChildren(...records.map(assetRow));
      if (code.toUpperCase() === 'XLM') assets.prepend(emptyRow('native-xlm'));
      if (!assets.children.length) assets.append(emptyRow('assets-empty'));
      results.hidden = false;
      status('');
    } catch (error) {
      if (id === request && !signal?.aborted) status('message-asset-error', true);
    }
  }

  function search() {
    const text = input.value.trim();
    const match = classify(text);
    if (!match) return status(text ? 'message-unknown-format' : 'message-empty-input', true);
    const [type, value] = match;
    saveHistory([{ value, at: Date.now() }, ...recent.filter(item => item.value !== value)].slice(0, 10));
    if (type === 'asset') return searchAssets(value);
    history.pushState(null, '', '/' + type + '/' + value);
    import('../router.js').then(m => m.router());
  }

  function example(code) {
    input.value = code;
    search();
  }

  root.querySelector('form').onsubmit = event => {
    event.preventDefault();
    search();
  };
  input.oninput = () => {
    request++;
    results.hidden = true;
    const match = classify(input.value.trim());
    status(match ? 'kind-' + match[0] : '');
  };
  root.querySelector('#close-results').onclick = () => {
    input.value = '';
    input.oninput();
    input.focus();
  };
  root.querySelectorAll('.buttons button').forEach(button => {
    button.onclick = () => example(button.textContent);
  });
}
