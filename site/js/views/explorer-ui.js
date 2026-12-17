import { shorten } from '../common.js';

export function element(tag, text, className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text ?? '';
  return el;
}

export function link(type, value, label = shorten(String(value))) {
  const a = element('a', label, 'is-mono');
  a.href = '/' + type + '/' + encodeURIComponent(value);
  return a;
}

export function setup(t, contractId) {
  const root = document.querySelector('.market-view');
  const get = id => root.querySelector('#' + id);
  get('market-theme').onclick = () => {
    const html = document.documentElement;
    const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    html.dataset.theme = dark ? 'light' : 'dark';
  };
  if (contractId) {
    get('contract-id').textContent = contractId;
    if (get('btn-back-contract')) get('btn-back-contract').href = '/contract/' + contractId;
  }
  const copy = get('copy-id');
  if (copy) copy.onclick = async () => {
    const target = get('contract-id') || get('ledger-hash');
    try {
      await navigator.clipboard.writeText(target.textContent);
      copy.textContent = '✓';
    } catch {
      window.getSelection().selectAllChildren(target);
      copy.textContent = t('manual');
    }
    setTimeout(() => { copy.textContent = '⧉'; }, 2000);
  };
  return get;
}

// Keep rendered nodes so filtering preserves expanded rows and never reloads data.
export function filters(get, t, groups = {}) {
  const search = get('filter');
  const tabs = get('filters');
  const list = get('records');
  let rows = null;
  let active = null;
  function apply() {
    if (!rows) return;
    const query = search.value.trim().toLowerCase();
    let count = 0;
    let day;
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      if (active !== null && row.group !== active) continue;
      if (!row.search.includes(query)) continue;
      if (row.day && row.day !== day) {
        day = row.day;
        fragment.append(element('h3', day));
      }
      fragment.append(row.node);
      count++;
    }
    list.replaceChildren(fragment);
    get('empty').hidden = count > 0;
  }
  search.oninput = () => {
    if (get('loader').hidden) apply();
  };
  return (items, reset = false) => {
    rows = items;
    if (reset) active = null;
    const counts = new Map(Object.keys(groups).map(key => [key, 0]));
    for (const row of rows) counts.set(row.group, (counts.get(row.group) || 0) + 1);
    tabs.replaceChildren();
    for (const [key, count] of [[null, rows.length], ...counts]) {
      const title = key === null ? t('all') : Object.hasOwn(groups, key) ? groups[key] : key;
      const button = element('button', title + ' · ' + count);
      button.setAttribute('aria-pressed', key === active);
      button.onclick = () => {
        active = key;
        for (const tab of tabs.children) tab.setAttribute('aria-pressed', tab === button);
        apply();
      };
      tabs.append(button);
    }
    apply();
  };
}

export function rawDetails(record) {
  const details = element('details');
  details.append(element('summary', 'JSON'), element('pre', JSON.stringify(record, null, 2), 'is-size-7'));
  return details;
}

let sbPromise = null;
export function loadStellarBase() {
  if (!sbPromise) {
    sbPromise = import('https://esm.sh/@stellar/stellar-base?bundle')
      .then(mod => mod.default || mod);
  }
  return sbPromise;
}
