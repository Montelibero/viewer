import { getHorizonURL, cachedValue } from './common.js';

const horizonBase = getHorizonURL();
const PAGE_SIZE = 200; // the `limit` of every request below
const PAIRS_TTL_MS = 10 * 60 * 1000; // pools and order books of an asset change rarely
const PAIRS_MAX_AGE_MS = 24 * 60 * 60 * 1000; // still serve yesterday's list if Horizon fails

const MAX_PAGES = 5; // a safety cap for the cursor pagination

/**
 * All records of a paginated Horizon collection, following the cursor; a partial page is the
 * last one. Throws on a Horizon error, so that callers can fall back to a cached result.
 */
async function fetchPaged(firstUrl) {
    const records = [];
    let url = firstUrl;
    let lastCursor = null;
    for (let page = 0; url && page < MAX_PAGES; page++) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const batch = data?._embedded?.records || [];
        records.push(...batch);
        if (batch.length < PAGE_SIZE) break;
        const nextHref = data?._links?.next?.href;
        const cursor = nextHref ? new URL(nextHref).searchParams.get('cursor') : null;
        if (!cursor || cursor === lastCursor) break;
        lastCursor = cursor;
        const next = new URL(url);
        next.searchParams.set('cursor', cursor);
        url = next.toString();
    }
    return records;
}

/**
 * Fetches assets that are paired with the given base asset in liquidity pools.
 * @param {string} code
 * @param {string} issuer
 * @returns {Promise<Array>} List of counter assets { code, issuer, type }
 */
async function fetchPoolCounterAssets(code, issuer) {
    const assetId = code === 'XLM' ? 'native' : `${code}:${issuer}`;
    const pools = await fetchPaged(`${horizonBase}/liquidity_pools?reserves=${assetId}&limit=${PAGE_SIZE}&order=asc`);

    const counters = [];
    pools.forEach(p => {
        const res = p.reserves;
        // Find the other asset
        const other = res.find(r => r.asset !== assetId) || (res[0].asset === assetId ? res[1] : res[0]);
        if (!other) return;

        let cCode, cIssuer, cType;
        if (other.asset === 'native') {
            cCode = 'XLM';
            cIssuer = null;
            cType = 'native';
        } else {
            [cCode, cIssuer] = other.asset.split(':');
            cType = cCode.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12';
        }
        counters.push({ code: cCode, issuer: cIssuer, type: cType });
    });

    return counters;
}

/**
 * Fetches assets that are being bought in exchange for the selling asset (Offers).
 * @param {string} code
 * @param {string} issuer
 * @returns {Promise<Array>} List of counter assets { code, issuer, type }
 */
async function fetchOfferCounterAssets(code, issuer) {
    // selling = our asset
    // buying = what we want to find (counter asset)
    const selling = code === 'XLM' ? 'native' : `${code}:${issuer}`;
    const offers = await fetchPaged(`${horizonBase}/offers?selling=${selling}&limit=${PAGE_SIZE}&order=desc`);

    const counters = [];
    offers.forEach(r => {
        const b = r.buying;
        let cCode, cIssuer, cType;
        if (b.asset_type === 'native') {
            cCode = 'XLM';
            cIssuer = null;
            cType = 'native';
        } else {
            cCode = b.asset_code;
            cIssuer = b.asset_issuer;
            cType = b.asset_type;
        }
        counters.push({ code: cCode, issuer: cIssuer, type: cType });
    });

    return counters;
}

/**
 * Finds all potential counter assets for a given base asset by checking Pools and Offers.
 * The list is cached per asset for 10 minutes; when Horizon fails, yesterday's list is served (see PAIRS_MAX_AGE_MS).
 * @param {string} baseCode
 * @param {string} baseIssuer
 * @returns {Promise<Array>} Unique list of counter assets { code, issuer, type, count }
 */
export async function findCounterAssets(baseCode, baseIssuer) {
    const assetId = baseCode === 'XLM' ? 'native' : `${baseCode}:${baseIssuer}`;
    return cachedValue(`pairs|${horizonBase}|${assetId}`, async () => {
        const [poolCounters, offerCounters] = await Promise.all([
            fetchPoolCounterAssets(baseCode, baseIssuer),
            fetchOfferCounterAssets(baseCode, baseIssuer)
        ]);

        const all = [...poolCounters, ...offerCounters];
        const uniqueMap = new Map();

        all.forEach(c => {
            const key = c.type === 'native' ? 'native' : `${c.code}:${c.issuer}`;
            if (!uniqueMap.has(key)) {
                uniqueMap.set(key, { ...c, count: 1 });
            } else {
                uniqueMap.get(key).count++;
            }
        });

        // Sort: Native first, then by count (desc), then alphabetic
        return [...uniqueMap.values()].sort((a, b) => {
            if (a.type === 'native') return -1;
            if (b.type === 'native') return 1;
            if (b.count !== a.count) return b.count - a.count;
            return a.code.localeCompare(b.code);
        });
    }, { ttlMs: PAIRS_TTL_MS, maxAgeMs: PAIRS_MAX_AGE_MS });
}
