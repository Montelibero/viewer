import { element, filters, link, loadStellarBase, rawDetails, setup } from './explorer-ui.js';

const rpcUrl = 'https://soroban-rpc.mainnet.stellar.gateway.fm/';

async function recent(contractId) {
  const latestRes = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' })
  });
  if (!latestRes.ok) throw new Error(`RPC ${latestRes.status}`);
  const latestData = await latestRes.json();
  if (latestData.error) throw new Error(latestData.error.message || 'RPC error');
  const sequence = latestData.result?.sequence;
  if (!sequence) throw new Error('No ledger sequence');

  // Start near the oldest-retained ledger to cover the widest window.
  // RPC typically keeps ~17280 ledgers (~1 day). We probe with a safe offset
  // and fall back if the node rejects the range.
  const offsets = [17000, 12000, 6000, 2000];
  let events = null;
  let lastErr = null;
  for (const off of offsets) {
    const startLedger = Math.max(1, sequence - off);
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 2, method: 'getEvents',
        params: {
          startLedger,
          filters: [{ type: 'contract', contractIds: [contractId] }],
          pagination: { limit: 100 }
        }
      })
    });
    if (!res.ok) { lastErr = new Error(`RPC ${res.status}`); continue; }
    const data = await res.json();
    if (data.error) {
      lastErr = new Error(data.error.message || 'RPC error');
      // "out of range" — retry with smaller offset
      if (/ledger range/i.test(lastErr.message)) continue;
      throw lastErr;
    }
    events = data.result?.events || [];
    break;
  }
  if (events === null) throw lastErr || new Error('No RPC response');
  return events.reverse();
}

async function archive(id) {
  const res = await fetch('/api/expert/contract/' + id + '/events?limit=50&order=desc');
  if (!res.ok) throw new Error('Expert ' + res.status);
  return (await res.json())._embedded?.records || [];
}

function eventRow(record, sb, t) {
  function decode(value) {
    if (sb && typeof value === 'string') {
      try {
        value = sb.scValToNative(sb.xdr.ScVal.fromXDR(value, 'base64'));
      } catch {
        // Plain text and unknown types remain readable.
      }
    }
    if (typeof value === 'object') return JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v);
    return String(value).replace(/^"|"$/g, '');
  }
  const topics = record.topic ?? record.topics;
  const labels = Array.isArray(topics) ? topics.map(decode) : [];
  const group = labels[0] || record.type || '—';
  const date = new Date(record.ts ? record.ts * 1000 : record.ledgerClosedAt);
  const iso = isNaN(date) ? '' : date.toISOString();
  const node = element('details');
  const summary = element('summary');
  const value = record.value == null ? '' : decode(record.value);
  summary.append(element('span', group), element('b', value.length < 40 ? value : ''), element('small', iso.slice(11, 19)));
  node.append(summary);
  const info = element('div', '', 'market-tools');
  if (record.ledger) info.append(link('ledger', record.ledger, '#' + record.ledger));
  if (record.txHash) info.append(link('tx', record.txHash));
  if (record.initiator) info.append(t('expert-th-initiator'), link('account', record.initiator));
  node.append(info, element('b', t('events-th-topics')));
  for (const topic of labels) {
    const line = element('p');
    line.append(/^[GC][A-Z2-7]{55}$/.test(topic) ? link(topic[0] === 'G' ? 'account' : 'contract', topic) : topic);
    node.append(line);
  }
  if (value) node.append(element('pre', value));
  node.append(rawDetails(record));
  return { node, group, day: iso ? iso.slice(0, 10) + ' UTC' : '', search: [node.textContent, ...labels].join(' ').toLowerCase() };
}

export async function init([id], { t }) {
  const get = setup(t, id);
  const render = filters(get, t);
  const cache = new Map();
  let current;
  async function select(source) {
    current = source;
    const rpc = source === 'rpc';
    for (const key of ['rpc', 'expert']) get(key).setAttribute('aria-pressed', key === source);
    get('filter').disabled = true;
    get('rpc-help').hidden = !rpc;
    get('error-text').hidden = true;
    get('loader').hidden = false;
    get('records').replaceChildren();
    get('filters').replaceChildren();
    get('empty').hidden = true;
    try {
      if (!cache.has(source)) {
        const pending = Promise.all([rpc ? recent(id) : archive(id), rpc ? loadStellarBase().catch(() => null) : null])
          .then(([events, sb]) => events.map(event => eventRow(event, sb, t)))
          .catch(error => { cache.delete(source); throw error; });
        cache.set(source, pending);
      }
      const rows = await cache.get(source);
      if (current === source) {
        get('filter').disabled = false;
        render(rows, true);
      }
    } catch (e) {
      if (current !== source) return;
      get('error-text').textContent = t(rpc ? 'error-load-events' : 'error-load-expert') + ' · ' + e.message;
      get('error-text').hidden = false;
    } finally {
      if (current === source) get('loader').hidden = true;
    }
  }
  get('rpc').onclick = () => select('rpc');
  get('expert').onclick = () => select('expert');
  select('rpc');
}
