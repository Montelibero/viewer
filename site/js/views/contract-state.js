import { element, filters, loadStellarBase, rawDetails, setup } from './explorer-ui.js';
import { shorten } from '../common.js';

const expertBase = '/api/expert';

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function isContractAddress(s) {
  return typeof s === 'string' && /^C[A-Z2-7]{55}$/.test(s);
}

function isAccountAddress(s) {
  return typeof s === 'string' && /^G[A-Z2-7]{55}$/.test(s);
}

function formatNative(v) {
  if (v === null || v === undefined) return '<span class="has-text-grey">null</span>';
  if (typeof v === 'string') {
    if (isAccountAddress(v)) return `<a href="/account/${v}">${shorten(v)}</a>`;
    if (isContractAddress(v)) return `<a href="/contract/${v}" class="is-mono">${shorten(v)}</a>`;
    return `"${escapeHtml(v)}"`;
  }
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'boolean') return v.toString();
  if (typeof v === 'symbol') return escapeHtml(v.description || v.toString());
  if (v instanceof Uint8Array) {
    return `bytes[${v.length}]`;
  }
  if (Array.isArray(v)) {
    return '[' + v.map(formatNative).join(', ') + ']';
  }
  if (typeof v === 'object') {
    // scValToNative returns plain objects for maps, keyed by symbol/string
    const entries = Object.entries(v);
    if (!entries.length) return '{}';
    return '{ ' + entries.map(([k, val]) => `${escapeHtml(k)}: ${formatNative(val)}`).join(', ') + ' }';
  }
  return escapeHtml(String(v));
}

function formatScVal(sb, scval) {
  if (!scval) return 'null';
  const t = scval.switch().name;
  // Short labels for types that scValToNative can't handle or that are noisy.
  if (t === 'scvLedgerKeyContractInstance') return '[LedgerKeyContractInstance]';
  if (t === 'scvLedgerKeyNonce') return '[LedgerKeyNonce]';
  if (t === 'scvContractInstance') {
    try {
      const ci = scval.instance();
      const exec = ci.executable();
      const execName = exec.switch().name;
      return `[ContractInstance: ${execName}]`;
    } catch (_) {
      return '[ContractInstance]';
    }
  }
  try {
    const native = sb.scValToNative(scval);
    return formatNative(native);
  } catch (e) {
    return `<span class="has-text-danger">${escapeHtml(t)}: ${escapeHtml(e.message)}</span>`;
  }
}

export async function init([id], { t }) {
  const get = setup(t, id);
  const render = filters(get, t, { persistent: 'Persistent', temporary: 'Temporary' });
  const rows = [];
  const more = get('more');
  let url = expertBase + '/contract-state/' + id + '?limit=30&order=asc';

  function row(record, sb) {
    const node = element('details');
    const summary = element('summary');
    const group = String(record.durability || '—').toLowerCase();
    function decoded(value) {
      const span = element('span', value);
      try {
        span.innerHTML = formatScVal(sb, sb.xdr.ScVal.fromXDR(value, 'base64'));
      } catch {
        // Keep the original value for unsupported XDR.
      }
      return span;
    }
    summary.append(decoded(record.key), element('small', group, 'tag is-light'));
    const value = element('p', t('th-value') + ' · ');
    value.append(decoded(record.value));
    node.append(summary, value);
    if (record.updated) node.append(element('small', t('th-updated') + ' · ' + new Date(record.updated * 1000).toUTCString()));
    node.append(rawDetails(record));
    const addresses = Array.from(node.querySelectorAll('a'), a => a.pathname.split('/').pop());
    return { node, group, search: [node.textContent, ...addresses].join(' ').toLowerCase() };
  }

  async function load() {
    more.disabled = true;
    get('loader').hidden = false;
    get('error-text').hidden = true;
    try {
      const [res, sb] = await Promise.all([fetch(url), loadStellarBase().catch(() => null)]);
      if (!res.ok) throw new Error('Expert ' + res.status);
      const data = await res.json();
      const records = data._embedded?.records || [];
      rows.push(...records.map(record => row(record, sb)));
      render(rows);
      const next = data._links?.next?.href?.replace(/^\/explorer\/public\//, expertBase + '/');
      more.hidden = !records.length || !next || next === url;
      url = next;
    } catch (e) {
      get('error-text').textContent = t('error-load') + ' · ' + e.message;
      get('error-text').hidden = false;
      more.hidden = false;
    } finally {
      more.disabled = false;
      get('loader').hidden = true;
    }
  }
  more.onclick = load;
  load();
}
