import { initI18n } from './i18n.js';
import { setPageTitle } from './common.js';

const routes = [
  { pattern: /^\/$/, view: 'home' },
  { pattern: /^\/account\/([^/]+)$/, view: 'account' },
  { pattern: /^\/account\/([^/]+)\/operations$/, view: 'account-operations', mixins: ['operation-types', 'operations'] },
  { pattern: /^\/pool\/([^/]+)$/, view: 'pool' },
  { pattern: /^\/pool\/([^/]+)\/charts$/, view: 'pool-charts' },
  { pattern: /^\/pool\/([^/]+)\/operations$/, view: 'pool-operations', mixins: ['operation-types', 'operations'] },
  { pattern: /^\/transaction\/([0-9a-f]{64})$/, view: 'transaction', mixins: ['operation-types', 'operations'] },
  { pattern: /^\/tx\/([0-9a-f]{64})$/, view: 'transaction', mixins: ['operation-types', 'operations'] },
  { pattern: /^\/operation\/(\d+)$/, view: 'operation', mixins: ['operation-types', 'operations'] },
  { pattern: /^\/offer\/(\d+)$/, view: 'offer' },
  { pattern: /^\/offer\/(\d+)\/trades$/, view: 'offer-trades' },
  { pattern: /^\/contract\/([A-Z0-9]{56})$/, view: 'contract' },
  { pattern: /^\/contract\/([A-Z0-9]{56})\/operations$/, view: 'contract-operations' },
  { pattern: /^\/contract\/([A-Z0-9]{56})\/state$/, view: 'contract-state' },
  { pattern: /^\/ledger\/(\d+)$/, view: 'ledger' },
  { pattern: /^\/asset\/([^/]+)\/charts$/, view: 'asset-charts' },
  { pattern: /^\/asset\/([^/]+)\/orderbook$/, view: 'asset-orderbook' },
  { pattern: /^\/asset\/(.+)$/, view: 'asset' },
  { pattern: /^\/account\/([^/]+)\/offers$/, view: 'account-offers' },
  { pattern: /^\/account\/([^/]+)\/(20\d{2})$/, view: 'account-year-stats', mixins: ['operation-types'] }
];

let currentView = null;
let navigationId = 0;
let navigationController = null;

async function loadView(route, params, id, signal) {
    const viewName = route.view;
    const mixins = route.mixins || [];
    const app = document.getElementById('app');
    const isCurrent = () => id === navigationId && !signal.aborted;

    if (currentView && typeof currentView.cleanup === 'function') {
        try {
            currentView.cleanup();
        } catch (error) {
            console.error('View cleanup failed', error);
        }
    }
    currentView = null;
    setPageTitle();

    app.innerHTML = '<div class="section"><progress class="progress is-small is-primary" max="100">Loading</progress></div>';

    try {
        const tplUrl = new URL(`../pages/${viewName}.html`, import.meta.url).href;
        const tplRes = await fetch(tplUrl, { signal });
        if (!isCurrent()) return;
        if (!tplRes.ok) throw new Error(`Template ${viewName} not found`);
        const html = await tplRes.text();
        if (!isCurrent()) return;
        app.innerHTML = html;

        const module = await import(`./views/${viewName}.js`);
        if (!isCurrent()) return;
        if (module && typeof module.init === 'function') {
            currentView = module;
            const baseName = viewName === 'home' ? 'index' : viewName;
            const i18n = await initI18n({ baseName, mixins });
            if (!isCurrent()) return;
            await module.init(params, i18n, { signal, navigationId: id });
        }
    } catch (err) {
        if (!isCurrent()) return;
        console.error(err);
        const notification = document.createElement('div');
        notification.className = 'notification is-danger';
        notification.textContent = `Error loading page: ${err.message}`;
        app.replaceChildren(notification);
    }
}

export async function router() {
    const id = ++navigationId;
    if (navigationController) navigationController.abort();
    navigationController = new AbortController();
    const { signal } = navigationController;
    const path = window.location.pathname;

    for (const route of routes) {
        const match = path.match(route.pattern);
        if (match) {
            await loadView(route, match.slice(1), id, signal);
            return;
        }
    }

    await loadView({ view: '404' }, [], id, signal);
}

window.addEventListener('popstate', router);
document.addEventListener('DOMContentLoaded', () => {
    const explorerToggle = () => document.querySelector('.explorers button');
    document.addEventListener('keydown', event => {
      const toggle = explorerToggle();
      if (event.key === 'Escape' && toggle?.getAttribute('aria-expanded') === 'true') {
        toggle.setAttribute('aria-expanded', 'false');
        toggle.focus();
      }
    });
    document.addEventListener('focusin', event => {
      if (!event.target.closest('.explorers')) explorerToggle()?.setAttribute('aria-expanded', 'false');
    });
    document.body.addEventListener('click', e => {
        const toggle = explorerToggle();
        if (toggle) {
          const open = toggle.contains(e.target) && toggle.getAttribute('aria-expanded') !== 'true';
          toggle.setAttribute('aria-expanded', String(open));
        }
        if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        if (!(e.target instanceof Element)) return;
        const link = e.target.closest('a[href]');
        if (!link || link.hasAttribute('download') || link.dataset.noRouter !== undefined) return;
        if (link.target && link.target.toLowerCase() !== '_self') return;
        if (link.protocol !== 'http:' && link.protocol !== 'https:') return;
        if (link.origin !== window.location.origin) return;

        const url = new URL(link.href);
        if (url.pathname === window.location.pathname
            && url.search === window.location.search
            && url.hash) return;

        e.preventDefault();
        history.pushState(null, '', url.href);
        router();
    });
    router();
});
