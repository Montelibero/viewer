import { setup } from './explorer-ui.js';
import { shorten, strKeyToBytes, encodeAddress, escapeHtml } from '../common.js';

const rpcUrl = 'https://soroban-rpc.mainnet.stellar.gateway.fm/';

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function init(params, i18n) {
  const { t } = i18n;
  const [contractId] = params;

  const get = setup(t, contractId);
  const container = get('contract-details');
  const error = get('error-text');

  const btnStellarLab = get('btn-stellar-lab');
  if (btnStellarLab) {
    btnStellarLab.href = `https://lab.stellar.org/smart-contracts/contract-explorer?$=smartContracts$explorer$contractId=${contractId}`;
  }

  const btnStellarExpert = get('btn-stellar-expert');
  if (btnStellarExpert) {
    btnStellarExpert.href = `https://stellar.expert/explorer/public/contract/${contractId}`;
  }

  const btnOperations = get('btn-operations');
  if (btnOperations) {
    btnOperations.href = `/contract/${contractId}/operations`;
  }

  const btnState = get('btn-state');
  if (btnState) {
    btnState.href = `/contract/${contractId}/state`;
  }

  function showError(msg) {
    error.hidden = false;
    error.textContent = msg;
    container.hidden = true;
  }

  async function loadContract() {
    try {
      // 1. Decode Contract ID to Hash
      const contractHash = strKeyToBytes(contractId);
      if (!contractHash || contractHash.length !== 32) {
        throw new Error('Invalid Contract ID');
      }

      // 2. Construct LedgerKey for Contract Instance (Type 6 / CONTRACT_DATA)
      // Template:
      // Type: CONTRACT_DATA (6) -> [0, 0, 0, 6]
      // Contract: SCAddressType CONTRACT (1) -> [0, 0, 0, 1] + [32 bytes hash]
      // Key: SCValType LEDGER_KEY_CONTRACT_INSTANCE (20) -> [0, 0, 0, 20]
      // Durability: PERSISTENT (1) -> [0, 0, 0, 1]

      const keyBytes = new Uint8Array(4 + 4 + 32 + 4 + 4);
      const view = new DataView(keyBytes.buffer);

      view.setUint32(0, 6); // Type CONTRACT_DATA
      view.setUint32(4, 1); // SCAddress Type CONTRACT
      keyBytes.set(contractHash, 8); // Contract Hash
      view.setUint32(40, 20); // SCVal Type LEDGER_KEY_CONTRACT_INSTANCE
      view.setUint32(44, 1); // Durability PERSISTENT

      const keyXdr = bytesToBase64(keyBytes);

      // 3. Query RPC
      const rpcBody = {
        jsonrpc: "2.0",
        id: 1,
        method: "getLedgerEntries",
        params: {
          keys: [keyXdr]
        }
      };

      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rpcBody)
      });

      if (!res.ok) throw new Error(`RPC error: ${res.status}`);
      const json = await res.json();

      if (json.error) {
        throw new Error(`RPC error: ${json.error.message}`);
      }

      const entry = json.result?.entries?.[0];
      if (!entry) {
        throw new Error('Contract instance not found (or expired).');
      }

      // 4. Decode XDR
      const mod = await import('https://esm.sh/@stellar/stellar-xdr-json');
      const initFn = mod.default || mod.init;
      if (typeof initFn === 'function') await initFn();
      const decodeFn = mod.decode;

      // entry.xdr is LedgerEntryData (base64)
      // We want to decode it.
      const decoded = decodeFn('LedgerEntryData', entry.xdr); // or LedgerEntry

      let decodedObj;
      if (typeof decoded === 'string') {
        try {
          decodedObj = JSON.parse(decoded);
        } catch (_) {
          decodedObj = { raw: decoded };
        }
      } else {
        decodedObj = decoded;
      }

      // 5. Render
      renderContractData(decodedObj, entry.lastModifiedLedgerSeq);

    } catch (e) {
      console.error(e);
      showError(e.message || 'Unknown error');
    }
  }

  function formatSCVal(val) {
    if (!val) return 'null';
    if (val.string !== undefined) return `"${escapeHtml(val.string)}"`;
    if (val.symbol !== undefined) return escapeHtml(val.symbol);
    if (val.u32 !== undefined) return escapeHtml(val.u32);
    if (val.i32 !== undefined) return escapeHtml(val.i32);
    if (val.u64 !== undefined) return escapeHtml(val.u64);
    if (val.i64 !== undefined) return escapeHtml(val.i64);
    if (val.u128 !== undefined) return escapeHtml(JSON.stringify(val.u128));
    if (val.i128 !== undefined) return escapeHtml(JSON.stringify(val.i128));
    if (val.bool !== undefined) return val.bool.toString();
    if (val.void !== undefined) return 'void';
    if (val.bytes !== undefined) {
      // Try to detect if it's an address (32 bytes = 64 hex chars)
      if (val.bytes.length === 64 && /^[0-9a-fA-F]+$/.test(val.bytes)) {
        const addr = encodeAddress(val.bytes);
        if (addr) return `<a href="/account/${addr}">${shorten(addr)}</a>`;
      }
      return `bytes[${val.bytes.length/2}]`;
    }
    if (val.address !== undefined) {
      if (/^G[A-Z2-7]{55}$/.test(val.address)) {
        return `<a href="/account/${encodeURIComponent(val.address)}">${escapeHtml(shorten(val.address))}</a>`;
      }
      return escapeHtml(val.address);
    }
    if (Array.isArray(val.vec)) {
      return '[' + val.vec.map(formatSCVal).join(', ') + ']';
    }
    if (Array.isArray(val.map)) {
      return '{ ' + val.map.map(e => `${formatSCVal(e.key)}: ${formatSCVal(e.val)}`).join(', ') + ' }';
    }
    return escapeHtml(JSON.stringify(val));
  }

  function renderContractData(data, ledgerSeq) {
    const instance = data?.contract_data?.val?.contract_instance;
    const storage = instance?.storage;
    const executable = instance?.executable;
    const type = executable === 'stellar_asset' ? 'SAC' : executable?.wasm ? 'WASM' : JSON.stringify(executable) || '—';
    let html = '';
    let decimals = '—';
    const field = (label, value) => {
      html += `<div class="market-line market-row"><span>${t(label)}</span><b>${value}</b></div>`;
    };

    if (Array.isArray(storage)) {
      let metadata = Object.create(null);
      let admin = '';
      let assetInfo = Object.create(null);

      storage.forEach(entry => {
        // METADATA
        if (entry.key?.symbol === 'METADATA' && Array.isArray(entry.val?.map)) {
          entry.val.map.forEach(item => {
            if (item.key?.symbol && item.val) {
              metadata[item.key.symbol] = item.val.string || item.val.u32;
            }
          });
        }
        // Admin
        if (entry.key?.vec?.[0]?.symbol === 'Admin' && entry.val?.address) {
          admin = entry.val.address;
        }
        // AssetInfo (for SAC)
        if (entry.key?.vec?.[0]?.symbol === 'AssetInfo' && Array.isArray(entry.val?.vec?.[1]?.map)) {
          entry.val.vec[1].map.forEach(item => {
            if (item.key?.symbol && item.val) {
              let val = item.val.string || item.val.bytes;
              if (item.key.symbol === 'issuer' && item.val.bytes) {
                const encoded = encodeAddress(item.val.bytes);
                if (encoded) val = encoded;
              }
              assetInfo[item.key.symbol] = val;
            }
          });
        }
      });

      if (metadata.symbol || metadata.name) get('heading').textContent = metadata.symbol || metadata.name;
      decimals = metadata.decimal ?? metadata.decimals ?? '—';
      if (metadata.name) field('name', escapeHtml(metadata.name));
      if (metadata.symbol) field('symbol', escapeHtml(metadata.symbol));
      if (admin) field('admin', formatSCVal({address: admin}));
      if (assetInfo.issuer) field('issuer', formatSCVal({address: assetInfo.issuer}));
      if (assetInfo.asset_code && assetInfo.issuer) {
        const asset = encodeURIComponent(assetInfo.asset_code + '-' + assetInfo.issuer);
        field('wrapped', `<a href="/asset/${asset}">${escapeHtml(assetInfo.asset_code)}</a>`);
      }
      if (html) html = `<h2>${t('token')}</h2>` + html;
      html += `<details><summary>${t('storage')} · ${storage.length}</summary>
        <table class="table is-fullwidth is-size-7"><thead><tr><th>${t('key')}</th><th>${t('value')}</th></tr></thead><tbody>`;
      for (const entry of storage) {
        html += `<tr><td>${formatSCVal(entry.key)}</td><td>${formatSCVal(entry.val)}</td></tr>`;
      }
      html += '</tbody></table></details>';
    }
    const ledger = /^\d+$/.test(ledgerSeq) ? `<a href="/ledger/${ledgerSeq}">${ledgerSeq}</a>` : '—';
    get('stats').innerHTML = `<div>${t('type')}<strong>${escapeHtml(type)}</strong></div>
      <div>${t('decimals')}<strong>${escapeHtml(decimals)}</strong></div>
      <div>${t('modified')}<strong>${ledger}</strong></div>`;
    container.innerHTML = html + `<details><summary>JSON</summary>
      <pre class="is-size-7">${escapeHtml(JSON.stringify(data, null, 2))}</pre></details>`;
  }

  loadContract();
}
