import { getHorizonURL, setPageTitle } from '../common.js';
import { element, filters, link, setup } from './explorer-ui.js';

export async function init([seq], { t }, { signal } = {}) {
  const get = setup(t);
  const base = getHorizonURL().replace(/\/$/, '') + '/ledgers/' + seq;
  const groups = { success: t('status_success'), failed: t('status_failed') };
  const render = filters(get, t, groups);
  const rows = [];
  const more = get('more');
  let cursor = '';
  let total;
  setPageTitle(t('title') + ' ' + seq);
  get('seq').textContent = seq;
  if (+seq > 1) get('prev').href = '/ledger/' + (+seq - 1);
  else get('prev').hidden = true;
  get('next').href = '/ledger/' + (+seq + 1);

  function header(data) {
    get('time').textContent = new Date(data.closed_at).toUTCString();
    get('protocol').textContent = data.protocol_version;
    get('ops').textContent = data.operation_count;
    get('fee').textContent = data.base_fee_in_stroops + ' stroops';
    get('ledger-hash').textContent = data.hash;
    get('copy-id').disabled = !data.hash;
    get('previous-hash').textContent = data.prev_hash || '—';
    if (data.prev_hash && +seq > 1) get('previous-hash').href = get('prev').href;
    const ok = Number(data.successful_transaction_count);
    const failed = Number(data.failed_transaction_count);
    if (!Number.isFinite(ok + failed)) return;
    total = ok + failed;
    get('total').textContent = total;
    if (!total) return;
    const percent = ok / total * 100;
    get('ratio').hidden = false;
    get('ratio').firstElementChild.style.width = percent + '%';
    get('counts').append(
      element('b', groups.success + ' · ' + ok + ' (' + +percent.toFixed(2) + '%)', 'has-text-primary'),
      element('span', groups.failed + ' · ' + failed, 'has-text-danger')
    );
  }

  function row(tx) {
    const group = tx.successful ? 'success' : 'failed';
    const node = element('div', '', 'market-line market-row');
    node.append(element('span', groups[group], 'tag is-light ' + (tx.successful ? 'is-success' : 'is-danger')),
      link('tx', tx.hash), link('account', tx.source_account),
      element('small', t('tx_ops') + ' · ' + tx.operation_count + ' / ' + tx.fee_charged + ' stroops'));
    return { node, group, search: [tx.hash, tx.source_account, tx.fee_account].join(' ').toLowerCase() };
  }

  async function load() {
    more.disabled = true;
    get('loader').hidden = false;
    get('error-text').hidden = true;
    try {
      const url = base + '/transactions?limit=200&order=desc&include_failed=true' + cursor;
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error('Horizon ' + res.status);
      const records = (await res.json())._embedded?.records || [];
      rows.push(...records.map(row));
      render(rows);
      const token = records.at(-1)?.paging_token;
      const next = '&cursor=' + encodeURIComponent(token);
      more.hidden = !token || next === cursor || records.length < 200 || rows.length >= total;
      cursor = next;
      if (total === undefined && more.hidden) get('total').textContent = rows.length;
    } catch (e) {
      get('error-text').textContent = t('loadError') + ' · ' + e.message;
      get('error-text').hidden = false;
      more.hidden = false;
    } finally {
      get('loader').hidden = true;
      more.disabled = false;
    }
  }
  more.onclick = load;
  try {
    const res = await fetch(base, { signal });
    if (!res.ok) throw new Error(res.status === 404 ? t('not_found') : 'Horizon ' + res.status);
    header(await res.json());
    load();
  } catch (e) {
    get('loader').hidden = true;
    get('error-text').textContent = e.message;
    get('error-text').hidden = false;
  }
}
