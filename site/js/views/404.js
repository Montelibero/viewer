import { getHorizonURL, muxedAccountToAccountId, setPageTitle } from '../common.js';
import { element, link, setup } from './explorer-ui.js';

function destination(value, recent = false) {
  const upper = value.toUpperCase();
  const account = muxedAccountToAccountId(upper) || upper;
  if (/^G[A-Z2-7]{55}$/.test(account)) return link('account', account);
  if (/^C[A-Z2-7]{55}$/.test(upper)) return link('contract', upper);
  if (/^[a-f0-9]{64}$/i.test(value)) return link('tx', value.toLowerCase());
  if (!recent && /^#?\d{1,10}$/.test(value)) return link('ledger', value.replace('#', ''));
  if (/^[a-zA-Z0-9]{3,12}$/.test(value)) return link('asset', value);
  if (/^\d+$/.test(value)) return link('operation', value);
}

export async function init(params, { t }, { signal } = {}) {
  const get = setup(t);
  setPageTitle(t('page-title'));
  get('back').hidden = history.length <= 1;
  get('back').onclick = () => history.back();
  get('recovery').onsubmit = async event => {
    event.preventDefault();
    const target = destination(get('query').value.trim());
    if (!target) {
      get('error-text').textContent = t('invalid');
      get('error-text').hidden = false;
      return;
    }
    const { router } = await import('../router.js');
    if (signal?.aborted) return;
    history.pushState(null, '', target.href);
    router();
  };
  function add(label, target) {
    const row = element('div', '', 'market-line market-row');
    row.append(label, target);
    get('quick').append(row);
    get('quick').hidden = false;
  }
  try {
    const items = JSON.parse(localStorage.getItem('viewer_account_history') || '[]');
    for (const item of items.slice(0, 3)) {
      const value = typeof item === 'string' ? item : item?.value;
      const target = typeof value === 'string' && destination(value, true);
      if (target) add(t('recent'), target);
    }
  } catch {
    // History may be disabled.
  }
  try {
    const res = await fetch(getHorizonURL(), { signal });
    if (!res.ok) return;
    const data = await res.json();
    const seq = data.history_latest_ledger || data.core_latest_ledger;
    if (seq) add(t('latest'), link('ledger', seq, '#' + seq));
  } catch {
    // Search stays available offline.
  }
}
