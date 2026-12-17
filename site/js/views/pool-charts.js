import { getHorizonURL, shorten } from '../common.js';

const horizonBase = getHorizonURL();

async function loadChartJs() {
    if (window.Chart) return;
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/chart.js';
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
    });
}

export async function init(params, i18n, { signal } = {}) {
    const root = document.querySelector('.market-view');
    const get = id => root.querySelector('#' + id);
    get('market-theme').onclick = () => {
      const html = document.documentElement;
      const dark = html.dataset.theme ? html.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      html.dataset.theme = dark ? 'light' : 'dark';
    };
    const { t } = i18n;
    const [poolId] = params;

    // UI Elements
    const backBtn = document.getElementById('btn-back');
    const poolIdDisplay = document.getElementById('pool-id-display');
    const loader = document.getElementById('loader');
    const errorBox = document.getElementById('error-box');
    const errorMessage = document.getElementById('error-message');
    const chartsContainer = document.getElementById('charts-container');
    const loadMoreBtn = document.getElementById('btn-load-more');
    const volumeLogToggle = document.getElementById('volume-log-toggle');

    if (backBtn) backBtn.href = `/pool/${poolId}`;
    if (poolIdDisplay) poolIdDisplay.textContent = shorten(poolId);

    // State
    const allTrades = []; // Stores trades in chronological order (Oldest -> Newest) after processing
    let nextUrl = `${horizonBase}/liquidity_pools/${poolId}/trades?limit=200&order=desc`;
    let oldestLoadedTime = new Date();

    let days = 0;
    let busy = false;
    const buttons = root.querySelectorAll('[data-days]');
    for (const button of buttons) {
      button.onclick = () => {
        days = Number(button.dataset.days);
        updateCharts();
      };
    }

    // Chart instances
    let priceChart = null;
    let volumeChart = null;
    let tradersChart = null;
    let avgSizeChart = null;

    function showError(msg) {
        if (loader) loader.classList.add('is-hidden');
        if (chartsContainer) chartsContainer.classList.add('is-hidden');
        if (errorBox) {
            errorBox.classList.remove('is-hidden');
            if (errorMessage) errorMessage.textContent = msg;
        }
    }

    try {
        await loadChartJs();
    } catch (e) {
        console.error('Failed to load Chart.js', e);
        showError('Failed to load charting library.');
        return;
    }

    if (signal?.aborted) return;
    signal?.addEventListener('abort', () => {
      for (const chart of [priceChart, volumeChart, tradersChart, avgSizeChart]) chart?.destroy();
    }, { once: true });

    // Identify user account (non-pool participant)
    function getUserAccount(trade) {
        // For LP trades:
        // if base_liquidity_pool_id == poolId, counter is user.
        // if counter_liquidity_pool_id == poolId, base is user.
        // Note: trade objects in Horizon response have fields `base_liquidity_pool_id` etc.
        if (trade.base_liquidity_pool_id === poolId) return trade.counter_account;
        if (trade.counter_liquidity_pool_id === poolId) return trade.base_account;
        // Fallback?
        return trade.base_account;
    }

    // Fetch Logic
    async function loadMoreData() {
        if (!nextUrl || busy) return;
        busy = true;
        errorBox.classList.add('is-hidden');

        loadMoreBtn.classList.add('is-loading');

        const targetTime = new Date(oldestLoadedTime.getTime() - 7 * 24 * 60 * 60 * 1000);


        try {
            while (nextUrl) {
                const res = await fetch(nextUrl, { signal });
                if (!res.ok) throw new Error('Failed to load trades');
                const data = await res.json();
                const records = data._embedded?.records || [];

                if (records.length === 0) {
                    nextUrl = null;
                    break;
                }

                allTrades.push(...records);


                const lastRecord = records[records.length - 1];
                const lastDate = new Date(lastRecord.ledger_close_time);

                if (lastDate < oldestLoadedTime) oldestLoadedTime = lastDate;

                nextUrl = data._links?.next?.href;

                // Stop if we passed target or reached end
                if (lastDate < targetTime || records.length < 200) {
                     if (records.length < 200) nextUrl = null;
                     break;
                }
            }

            if (signal?.aborted) return;
            chartsContainer.classList.remove('is-hidden');
            updateCharts();

            if (!nextUrl) {
                loadMoreBtn.setAttribute('disabled', 'true');
                loadMoreBtn.textContent = t('no-more-data') || 'End of history';
            }

        } catch (e) {
            console.error(e);
            if (signal?.aborted) return;
            showError(t('failed'));
        } finally {
            busy = false;
            loadMoreBtn.classList.remove('is-loading');
            loader.classList.add('is-hidden');
            chartsContainer.classList.remove('is-hidden');
        }
    }

    function updateCharts() {
        for (const button of buttons) button.setAttribute('aria-pressed', String(+button.dataset.days === days));
        const start = days ? Date.now() - days * 86400000 : 0;
        const chronTrades = allTrades.filter(trade => Date.parse(trade.ledger_close_time) >= start).reverse();
        get('trade-readout').textContent = '';
        get('pool-range').textContent = t('empty');
        for (const canvas of root.querySelectorAll('canvas')) canvas.closest('.box').hidden = !chronTrades.length;
        if (!chronTrades.length) {
          for (const key of ['last', 'volume', 'traders']) get('m-' + key).textContent = '—';
          return;
        }

        // Data for Price/Volume (per trade)
        const labels = chronTrades.map(t => {
            const d = new Date(t.ledger_close_time);
            const day = String(d.getUTCDate()).padStart(2, '0');
            const month = String(d.getUTCMonth() + 1).padStart(2, '0');
            const hours = String(d.getUTCHours()).padStart(2, '0');
            const mins = String(d.getUTCMinutes()).padStart(2, '0');
            return `${day}.${month} ${hours}:${mins}`;
        });

        const sample = chronTrades.at(-1);
        const baseCode = sample.base_asset_code || 'XLM';
        const counterCode = sample.counter_asset_code || 'XLM';

        const dataPrice = chronTrades.map(t => parseFloat(t.price.n) / parseFloat(t.price.d));
        const dataVolume = chronTrades.map(t => parseFloat(t.base_amount));

        // Aggregation for Daily Stats
        const dailyStats = {}; // 'YYYY-MM-DD' -> { traders: Set(), volume: 0, count: 0 }

        chronTrades.forEach(t => {
            const d = new Date(t.ledger_close_time);
            const key = d.toISOString().split('T')[0]; // YYYY-MM-DD
            if (!dailyStats[key]) {
                dailyStats[key] = { traders: new Set(), volume: 0, count: 0 };
            }

            const user = getUserAccount(t);
            if (user) dailyStats[key].traders.add(user);

            dailyStats[key].volume += parseFloat(t.base_amount);
            dailyStats[key].count += 1;
        });

        const dailyLabels = Object.keys(dailyStats).sort();
        const dataUniqueTraders = dailyLabels.map(k => dailyStats[k].traders.size);
        const dataAvgSize = dailyLabels.map(k => dailyStats[k].volume / dailyStats[k].count);

        const number = new Intl.NumberFormat(i18n.lang(), { maximumFractionDigits: 7 });
        get('pool-pair').textContent = baseCode + ' / ' + counterCode;
        get('m-last').textContent = number.format(dataPrice.at(-1)) + ' ' + counterCode;
        get('m-volume').textContent = number.format(dataVolume.reduce((a, b) => a + b, 0)) + ' ' + baseCode;
        get('m-traders').textContent = new Set(chronTrades.map(getUserAccount).filter(Boolean)).size;
        get('pool-range').textContent = dailyLabels[0] + ' — ' + dailyLabels.at(-1) + ' UTC · ' + t('count') + ' ' + chronTrades.length;
        const low = dataPrice.reduce((a, b) => Math.min(a, b));
        const high = dataPrice.reduce((a, b) => Math.max(a, b));
        get('pool-range').textContent += ' · ' + t('chart-price') + ' ' + number.format(low) + ' – ' + number.format(high) + ' ' + counterCode;
        if (nextUrl && days && oldestLoadedTime.getTime() > start) get('pool-range').textContent += ' · ' + t('partial');

        // --- RENDER ---

        // Price Chart
        if (!priceChart) {
            const ctxPrice = document.getElementById('price-chart');
            priceChart = new Chart(ctxPrice, {
                type: 'line',
                data: {
                    labels: labels,
                    datasets: [{
                        label: `${baseCode}/${counterCode}`,
                        data: dataPrice,
                        borderColor: 'rgb(75, 192, 192)',
                        tension: 0.1,
                        pointRadius: 2
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { intersect: false, mode: 'index' },
                    scales: { x: { display: true, ticks: { maxTicksLimit: 8 } } }
                }
            });
        } else {
            priceChart.data.labels = labels;
            priceChart.data.datasets[0].data = dataPrice;
            priceChart.update();
        }

        // Volume Chart
        const isLog = volumeLogToggle && volumeLogToggle.checked;
        if (!volumeChart) {
            const ctxVol = document.getElementById('volume-chart');
            volumeChart = new Chart(ctxVol, {
                type: 'bar',
                data: {
                    labels: labels,
                    datasets: [{
                        label: `${t('chart-volume')} (${baseCode})`,
                        data: dataVolume,
                        backgroundColor: 'rgba(54, 162, 235, 0.5)'
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: {
                        x: { display: true, ticks: { maxTicksLimit: 8 } },
                        y: { type: isLog ? 'logarithmic' : 'linear' }
                    }
                }
            });
        } else {
            volumeChart.data.labels = labels;
            volumeChart.data.datasets[0].data = dataVolume;
            volumeChart.options.scales.y.type = isLog ? 'logarithmic' : 'linear';
            volumeChart.update();
        }

        // Unique Traders Chart
        if (!tradersChart) {
            const ctx = document.getElementById('unique-traders-chart');
            tradersChart = new Chart(ctx, {
                type: 'bar',
                data: {
                    labels: dailyLabels,
                    datasets: [{
                        label: t('chart-unique-traders'),
                        data: dataUniqueTraders,
                        backgroundColor: 'rgba(255, 159, 64, 0.5)'
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } }
                }
            });
        } else {
            tradersChart.data.labels = dailyLabels;
            tradersChart.data.datasets[0].data = dataUniqueTraders;
            tradersChart.data.datasets[0].label = t('chart-unique-traders'); // in case lang changed? not really possible without reload
            tradersChart.update();
        }

        // Avg Size Chart
        if (!avgSizeChart) {
            const ctx = document.getElementById('avg-size-chart');
            avgSizeChart = new Chart(ctx, {
                type: 'bar',
                data: {
                    labels: dailyLabels,
                    datasets: [{
                        label: `${t('chart-avg-size')} (${baseCode})`,
                        data: dataAvgSize,
                        backgroundColor: 'rgba(153, 102, 255, 0.5)'
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: { y: { beginAtZero: true } }
                }
            });
        } else {
            avgSizeChart.data.labels = dailyLabels;
            avgSizeChart.data.datasets[0].data = dataAvgSize;
            avgSizeChart.data.datasets[0].label = `${t('chart-avg-size')} (${baseCode})`;
            avgSizeChart.update();
        }

        // Price and volume use trade indices. The other panels aggregate by UTC day.
        const charts = [priceChart, volumeChart, tradersChart, avgSizeChart];
        const firstTrade = new Map();
        const dayIndex = new Map(dailyLabels.map((key, i) => [key, i]));
        const dates = chronTrades.map((trade, i) => {
          const key = trade.ledger_close_time.slice(0, 10);
          if (!firstTrade.has(key)) firstTrade.set(key, i);
          return key;
        });
        for (const chart of charts) {
          chart.canvas.parentElement.classList.remove('market-cursor');
          const daily = chart === tradersChart || chart === avgSizeChart;
          chart.canvas.onpointermove = chart.canvas.onpointerdown = event => {
            const x = event.clientX - chart.canvas.getBoundingClientRect().left;
            const index = chart.scales.x.getValueForPixel(x);
            const key = daily ? dailyLabels[index] : dates[index];
            if (!key) return;
            const trade = daily ? firstTrade.get(key) : index;
            const day = dayIndex.get(key);
            get('trade-readout').textContent = daily
              ? key + ' UTC · ' + t('traders') + ' ' + dataUniqueTraders[day] + ' · ' + t('chart-avg-size') + ' ' + number.format(dataAvgSize[day]) + ' ' + baseCode
              : labels[trade] + ' · ' + number.format(dataPrice[trade]) + ' ' + counterCode + ' · ' + number.format(dataVolume[trade]) + ' ' + baseCode;
            charts.forEach((target, i) => {
              const frame = target.canvas.parentElement;
              frame.classList.add('market-cursor');
              frame.style.setProperty('--x', target.scales.x.getPixelForValue(i < 2 ? trade : day) + 'px');
            });
          };
          chart.canvas.onpointerleave = () => {
            for (const target of charts) target.canvas.parentElement.classList.remove('market-cursor');
          };
        }
    }

    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => loadMoreData());
    }

    if (volumeLogToggle) {
        volumeLogToggle.addEventListener('change', () => updateCharts());
    }

    // Initial Load
    await loadMoreData();
}
