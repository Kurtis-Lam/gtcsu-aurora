import {
  collection, getDocs, query, where, Timestamp, orderBy, limit
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { html, getHKTDateString, formatHKTTime, getRelativeTimeAgo } from './util.js';
import { studentLabelText, studentSearch } from './student-roster.js';

/**
 * Owns page-view analytics, charts, page activity logs, polling and its local cache.
 * No analytics state is shared with the admin coordinator.
 */
export function initAdminAnalytics({ db, auth, getCurrentUser, getFirstLoads }) {
  const $ = id => document.getElementById(id);
  let analyticsPollTimer = null;
  let analyticsRows = new Map();
  let analyticsSyncedAt = 0;
  let analyticsFullAt = 0;
  let analyticsSyncing = false;
  let analyticsRetryTimer = null;
  let analyticsRetryAttempts = 0;
  let analyticsRenderTimer = null;
  let analyticsPendingSnapshot = null;
  let analyticsRenderedOnce = false;
  let pageViewsChartInstance = null;
  let timeSpentChartInstance = null;
  let dailyViewsChartInstance = null;

  // Analytics route order matches the public navigation and requested admin view.
  const DESTINATION_ORDER = [
    '/',
    '/disclaimer',
    '/aboutus',
    '/news',
    '/activities',
    '/financial',
    '/schedule',
    '/welfare',
    '/photos',
    '/feedbacks',
    '/forms',
    '/ai'
  ];
  const DESTINATION_LABELS = {
    '/': 'Home',
    '/aboutus': 'About Us',
    '/news': 'Latest News',
    '/activities': 'Activities',
    '/financial': 'Financial',
    '/schedule': 'Schedule',
    '/welfare': 'Welfare',
    '/photos': 'Photos',
    '/feedbacks': 'Feedbacks',
    '/forms': 'Forms',
    '/ai': 'Aurora AI',
    '/disclaimer': 'Disclaimer'
  };

  // Nine main destinations, hues spaced evenly (33.75 degrees apart) from
  // yellow through orange, red, pink, purple, blue and cyan to green;
  // the disclaimer page gets its own amber.
  const routeColors = {
    'all': '#2fe6b8',
    '/admin-1277': '#ffffff',
    '/': '#f4d525',           // Yellow
    '/index': '#f4d525',
    '/aboutus': '#f46025',    // Orange
    '/news': '#f4255e',       // Red
    '/activities': '#f425d2', // Pink
    '/acitivites': '#f425d2',
    '/financial': '#a125f4',  // Purple
    '/schedule': '#2d25f4',   // Blue
    '/welfare': '#2591f4',    // Sky blue
    '/photos': '#25f4e1',     // Cyan
    '/feedbacks': '#25f46d',  // Green
    '/feedback': '#25f46d',
    '/forms': '#b6f425',      // Lime
    '/ai': '#7b61ff',         // Violet
    '/disclaimer': '#ff9f1c'  // Amber
  };

  const FALLBACK_PALETTE = ['#f77f00', '#06d6a0', '#ef476f', '#118ab2', '#ffd166', '#8338ec', '#3a86ff', '#fb5607'];

  function colorForRoute(route) {
    if (routeColors[route]) return routeColors[route];
    let hash = 0;
    for (let i = 0; i < route.length; i++) hash = (hash * 31 + route.charCodeAt(i)) >>> 0;
    const color = FALLBACK_PALETTE[hash % FALLBACK_PALETTE.length];
    routeColors[route] = color;
    return color;
  }

  let dailyCountsByRoute = {};
  let activeDestinationFilter = 'all';
  let activeDateRangeDays = 7;
  let allActivityLogs = [];
  let currentPage = 1;
  const LOGS_PER_PAGE = 20;


  const MAX_RANGE_DAYS = 365;

  const ALLOWED_DESTINATIONS = new Set([
    '/',
    '/aboutus',
    '/news',
    '/activities',
    '/financial',
    '/schedule',
    '/welfare',
    '/photos',
    '/feedbacks',
    '/feedback',
    '/forms',
    '/ai',
    '/disclaimer',
    '/admin-1277'
  ]);

  function showAnalyticsLoadError(error) {
    const preview = document.getElementById('log-preview-list');
    if (!preview) return;

    const code = typeof error?.code === 'string' ? error.code : 'unknown';
    const message = code === 'permission-denied'
      ? 'Access to page activity was denied. Sign out and back in with an administrator account, then try again.'
      : `Page activity could not be loaded (${code}). Check the connection and retry.`;

    preview.replaceChildren();
    const text = document.createElement('p');
    text.style.cssText = 'text-align:center;color:rgba(223,246,242,0.75);padding:14px 12px;';
    text.textContent = message;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'dest-btn';
    retry.textContent = 'Retry';
    retry.style.cssText = 'display:block;margin:0 auto 14px;';
    retry.addEventListener('click', load);
    preview.append(text, retry);
  }

  const ANALYTICS_MAX_DOCS = 10000;
  const ANALYTICS_RENDER_INTERVAL_MS = 1500;

  function analyticsQuery() {
    const cutoff = Timestamp.fromMillis(Date.now() - (MAX_RANGE_DAYS + 1) * 24 * 60 * 60 * 1000);
    return query(
      collection(db, "pageviews"),
      where('timestamp', '>=', cutoff),
      orderBy('timestamp', 'desc'),
      limit(ANALYTICS_MAX_DOCS)
    );
  }

  function renderAnalyticsSnapshot(querySnapshot) {
    let totalViews = 0;
    let totalTimeSeconds = 0;

    const discoveredRoutes = new Set();
    querySnapshot.forEach(docSnap => {
      let path = (docSnap.data().path || '/').toLowerCase().replace(/\.html$/, '');
      if (path === '/index' || path === '') path = '/';
      if (path === '/acitivites') path = '/activities';
      if (path === '/feedback') path = '/feedbacks';
      if (path === '/supportus') path = '/feedbacks';

      if (ALLOWED_DESTINATIONS.has(path)) {
        discoveredRoutes.add(path);
      }
    });

    // Sort discovered routes according to the strict sub-destination order
    const validRoutes = Array.from(discoveredRoutes).sort((a, b) => {
      const indexA = DESTINATION_ORDER.indexOf(a);
      const indexB = DESTINATION_ORDER.indexOf(b);
      if (indexA !== -1 && indexB !== -1) return indexA - indexB;
      if (indexA !== -1) return -1;
      if (indexB !== -1) return 1;
      return a.localeCompare(b);
    });

    const metricRoutes = [
      ...DESTINATION_ORDER,
      ...validRoutes.filter(r => r !== '/admin-1277' && !DESTINATION_ORDER.includes(r))
    ];
    metricRoutes.forEach(colorForRoute);

    const pageMetrics = {};
    metricRoutes.forEach(route => { pageMetrics[route] = { views: 0, totalTime: 0 }; });

    dailyCountsByRoute = { 'all': {} };
    metricRoutes.forEach(route => dailyCountsByRoute[route] = {});

    const now = new Date();
    for (let i = MAX_RANGE_DAYS - 1; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const key = getHKTDateString(d);
      dailyCountsByRoute['all'][key] = 0;
      metricRoutes.forEach(route => dailyCountsByRoute[route][key] = 0);
    }

    allActivityLogs = [];

    querySnapshot.forEach(docSnap => {
      const data = docSnap.data();
      let path = (data.path || '/').toLowerCase().replace(/\.html$/, '');
      if (path === '/index' || path === '') path = '/';
      if (path === '/acitivites') path = '/activities';
      if (path === '/feedback') path = '/feedbacks';
      if (path === '/supportus') path = '/feedbacks';

      if (!validRoutes.includes(path)) return;

      const duration = Number(data.durationSeconds) || 0;
      let openDate = data.openedAt?.toDate ? data.openedAt.toDate() : (data.timestamp?.toDate ? data.timestamp.toDate() : (data.openedAt ? new Date(data.openedAt) : null));
      let closeDate = data.closedAt?.toDate ? data.closedAt.toDate() : (data.closedAt ? new Date(data.closedAt) : null);
      let dateStr = openDate ? getHKTDateString(openDate) : data.dateStr;

      const userLabel = data.userEmail || data.userName || (path === '/admin-1277' ? 'Admin (identity not recorded)' : null);

      if (path !== '/admin-1277') {
        totalViews++;
        totalTimeSeconds += duration;
        if (pageMetrics[path]) {
          pageMetrics[path].views++;
          pageMetrics[path].totalTime += duration;
        }
        if (dailyCountsByRoute['all'].hasOwnProperty(dateStr)) {
          dailyCountsByRoute['all'][dateStr]++;
          if (dailyCountsByRoute[path]) dailyCountsByRoute[path][dateStr]++;
        }
      }

      if (openDate && !isNaN(openDate.getTime())) {
        allActivityLogs.push({ path, event: 'Opened', date: openDate, timestamp: openDate.getTime(), user: userLabel, email: data.userEmail || '', name: data.userName || '' });
      }
      if (closeDate && !isNaN(closeDate.getTime())) {
        allActivityLogs.push({ path, event: 'Closed', date: closeDate, timestamp: closeDate.getTime(), user: userLabel, email: data.userEmail || '', name: data.userName || '' });
      }
    });

    allActivityLogs.sort((a, b) => b.timestamp - a.timestamp);

    document.getElementById('kpi-total-views').textContent = totalViews.toLocaleString();
    const hours = Math.floor(totalTimeSeconds / 3600);
    const mins = Math.floor((totalTimeSeconds % 3600) / 60);
    document.getElementById('kpi-total-time').textContent = `${hours}h ${mins}m`;

    const avgSecs = totalViews > 0 ? Math.round(totalTimeSeconds / totalViews) : 0;
    document.getElementById('kpi-avg-time').textContent = `${Math.floor(avgSecs / 60)}m ${avgSecs % 60}s`;

    const topPage = Object.entries(pageMetrics)
      .sort((a, b) => b[1].views - a[1].views
        || DESTINATION_ORDER.indexOf(a[0]) - DESTINATION_ORDER.indexOf(b[0]))[0];
    document.getElementById('kpi-top-page').textContent = topPage?.[1].views
      ? DESTINATION_LABELS[topPage[0]]
      : 'None';

    renderDestinationFilterButtons(metricRoutes);
    renderCharts(pageMetrics);
    renderLogPreview();
  }

  function flushAnalyticsRender() {
    if (analyticsRenderTimer) { clearTimeout(analyticsRenderTimer); analyticsRenderTimer = null; }
    const snapshot = analyticsPendingSnapshot;
    analyticsPendingSnapshot = null;
    if (!snapshot) return;
    try {
      renderAnalyticsSnapshot(snapshot);
      analyticsRenderedOnce = true;
    } finally {
      getFirstLoads()?.analytics?.resolve();
    }
  }

  function scheduleAnalyticsRender(snapshot) {
    analyticsPendingSnapshot = snapshot;
    if (!analyticsRenderedOnce) { flushAnalyticsRender(); return; }
    if (!analyticsRenderTimer) analyticsRenderTimer = setTimeout(flushAnalyticsRender, ANALYTICS_RENDER_INTERVAL_MS);
  }

  const ANALYTICS_CACHE_KEY = 'aurora_admin_pageviews_v1';
  const ANALYTICS_FULL_RELOAD_MS = 14 * 24 * 60 * 60 * 1000;
  const ANALYTICS_POLL_MS = 10 * 60 * 1000;
  const ANALYTICS_OVERLAP_MS = 3 * 60 * 1000;
  const ANALYTICS_QUOTA_RETRY_MS = 5 * 60 * 1000;

  function clearAnalyticsCache() {
    try { window.localStorage.removeItem(ANALYTICS_CACHE_KEY); } catch { }
  }

  function readAnalyticsCache(uid) {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(ANALYTICS_CACHE_KEY) || 'null');
      if (!parsed || parsed.uid !== uid || !Array.isArray(parsed.rows)) return null;
      if (!Number.isFinite(parsed.syncedAt) || !Number.isFinite(parsed.fullAt)) return null;
      return { rows: new Map(parsed.rows.map(row => [row.id, row])), syncedAt: parsed.syncedAt, fullAt: parsed.fullAt };
    } catch {
      return null;
    }
  }

  function writeAnalyticsCache(uid) {
    try {
      window.localStorage.setItem(ANALYTICS_CACHE_KEY, JSON.stringify({
        uid, syncedAt: analyticsSyncedAt, fullAt: analyticsFullAt, rows: [...analyticsRows.values()]
      }));
    } catch {
      clearAnalyticsCache();
    }
  }

  const rowMillis = value => (value?.toMillis ? value.toMillis() : (Number(value) || 0));

  function pageviewRow(docSnap) {
    const data = docSnap.data();
    return {
      id: docSnap.id,
      path: data.path || '/',
      dur: Number(data.durationSeconds) || 0,
      day: data.dateStr || '',
      ts: rowMillis(data.timestamp),
      op: rowMillis(data.openedAt),
      cl: rowMillis(data.closedAt),
      em: data.userEmail || '',
      nm: data.userName || ''
    };
  }

  function trimAnalyticsRows() {
    const cutoff = Date.now() - (MAX_RANGE_DAYS + 1) * 24 * 60 * 60 * 1000;
    for (const [id, row] of analyticsRows) {
      if (row.ts && row.ts < cutoff) analyticsRows.delete(id);
    }
    if (analyticsRows.size > ANALYTICS_MAX_DOCS) {
      const newest = [...analyticsRows.values()].sort((a, b) => b.ts - a.ts).slice(0, ANALYTICS_MAX_DOCS);
      analyticsRows = new Map(newest.map(row => [row.id, row]));
    }
  }

  function pageviewSnapshot() {
    const rows = [...analyticsRows.values()].sort((a, b) => b.ts - a.ts);
    const stamp = millis => (millis ? { toDate: () => new Date(millis) } : null);
    return {
      forEach(callback) {
        rows.forEach(row => callback({
          id: row.id,
          data: () => ({
            path: row.path,
            durationSeconds: row.dur,
            dateStr: row.day,
            timestamp: stamp(row.ts),
            openedAt: stamp(row.op),
            closedAt: stamp(row.cl),
            userEmail: row.em,
            userName: row.nm
          })
        }));
      }
    };
  }

  function stopAnalyticsPolling() {
    if (analyticsPollTimer) { clearInterval(analyticsPollTimer); analyticsPollTimer = null; }
  }

  function startAnalyticsPolling() {
    stopAnalyticsPolling();
    analyticsPollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && getCurrentUser()) void syncAnalytics(false);
    }, ANALYTICS_POLL_MS);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getCurrentUser() && analyticsSyncedAt
      && Date.now() - analyticsSyncedAt > ANALYTICS_POLL_MS) void syncAnalytics(false);
  });

  async function syncAnalytics(forceFull) {
    if (analyticsSyncing || !getCurrentUser()) return;
    analyticsSyncing = true;
    const uid = getCurrentUser().uid;
    try {
      const startedAt = Date.now();
      const full = forceFull || !analyticsSyncedAt || startedAt - analyticsFullAt >= ANALYTICS_FULL_RELOAD_MS;
      const snapshot = await getDocs(full ? analyticsQuery() : query(
        collection(db, "pageviews"),
        where('lastActiveAt', '>=', Timestamp.fromMillis(analyticsSyncedAt - ANALYTICS_OVERLAP_MS)),
        orderBy('lastActiveAt', 'desc'),
        limit(ANALYTICS_MAX_DOCS)
      ));
      if (!getCurrentUser() || getCurrentUser().uid !== uid) return;
      const next = full ? new Map() : analyticsRows;
      snapshot.forEach(docSnap => next.set(docSnap.id, pageviewRow(docSnap)));
      analyticsRows = next;
      if (full) analyticsFullAt = startedAt;
      analyticsSyncedAt = startedAt;
      trimAnalyticsRows();
      writeAnalyticsCache(uid);
      analyticsRetryAttempts = 0;
      scheduleAnalyticsRender(pageviewSnapshot());
    } catch (err) {
      console.error('Error loading pageviews:', err);
      getFirstLoads()?.analytics?.resolve();
      if (!analyticsRenderedOnce) showAnalyticsLoadError(err);

      const retryableErrors = new Set([
        'cancelled', 'deadline-exceeded', 'internal', 'resource-exhausted',
        'unavailable', 'unknown'
      ]);
      if (!retryableErrors.has(err?.code) || !getCurrentUser() || analyticsRetryTimer) return;

      const delay = err.code === 'resource-exhausted'
        ? ANALYTICS_QUOTA_RETRY_MS
        : Math.min(30000, 2000 * (2 ** Math.min(analyticsRetryAttempts, 4)));
      analyticsRetryAttempts += 1;
      analyticsRetryTimer = setTimeout(() => {
        analyticsRetryTimer = null;
        const user = getCurrentUser();
        if (user && auth.currentUser?.uid === user.uid) void syncAnalytics(false);
      }, delay);
    } finally {
      analyticsSyncing = false;
    }
  }

  function load() {
    stopAnalyticsPolling();
    if (analyticsRetryTimer) { clearTimeout(analyticsRetryTimer); analyticsRetryTimer = null; }
    if (!getCurrentUser()) return;
    if (!analyticsRows.size) {
      const cached = readAnalyticsCache(getCurrentUser().uid);
      if (cached) {
        analyticsRows = cached.rows;
        analyticsSyncedAt = cached.syncedAt;
        analyticsFullAt = cached.fullAt;
        scheduleAnalyticsRender(pageviewSnapshot());
      }
    }
    const preview = document.getElementById('log-preview-list');
    if (preview && !allActivityLogs.length) {
      preview.textContent = 'Loading page activity…';
    }
    void syncAnalytics(false);
    startAnalyticsPolling();
  }
  document.querySelectorAll('#range-filter-container .dest-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      activeDateRangeDays = parseInt(e.currentTarget.getAttribute('data-range'), 10);
      document.querySelectorAll('#range-filter-container .dest-btn').forEach(b => b.classList.remove('active'));
      e.currentTarget.classList.add('active');
      updateDailyViewsChart();
    });
  });

  function renderDestinationFilterButtons(validRoutes) {
    const container = $('destination-filter-container');
    if (!container) return;
    const routes = ['all', ...validRoutes];
    container.innerHTML = routes.map(route => html`<button class="dest-btn ${route === activeDestinationFilter ? 'active' : ''}" data-dest="${route}" type="button">${route === 'all' ? 'All Destinations' : route}</button>`).join('');

    container.querySelectorAll('.dest-btn').forEach(button => {
      button.addEventListener('click', event => {
        activeDestinationFilter = event.currentTarget.getAttribute('data-dest');
        container.querySelectorAll('.dest-btn').forEach(item => item.classList.remove('active'));
        event.currentTarget.classList.add('active');
        updateDailyViewsChart();
      });
    });
  }

  function renderLogPreview() {
    const container = $('log-preview-list');
    if (!container) return;
    if (!allActivityLogs.length) {
      container.innerHTML = '<p style="text-align:center; color:rgba(223,246,242,0.5); padding: 20px;">No page activity recorded yet.</p>';
      return;
    }

    container.innerHTML = allActivityLogs.slice(0, 5).map(log => {
      const pageColor = colorForRoute(log.path);
      const opened = log.event === 'Opened';
      const label = log.email ? studentLabelText(log.email) : '';
      return html`
        <div class="log-item" style="border-left-color: ${pageColor};">
          <div class="log-item-left">
            <span class="page-pill" style="background-color: ${pageColor};">${log.path}</span>
            <span class="event-tag ${opened ? 'opened' : 'closed'}">${log.event.toUpperCase()}</span>
            ${log.user ? html`<span class="log-user-tag" title="${log.user}">${log.user}</span>` : ''}
            ${label ? html`<span class="log-user-tag">${label}</span>` : ''}
          </div>
          <div style="text-align: right;">
            <div class="log-time-ago">${getRelativeTimeAgo(log.date)}</div>
            <div class="log-hkt-time">${formatHKTTime(log.date)}</div>
          </div>
        </div>
      `;
    }).join('');
  }

  function filteredActivityLogs() {
    const matches = studentSearch($('logs-search')?.value || '');
    return allActivityLogs.filter(log => matches([log.email], [log.user || 'Visitor (Anonymous)', log.name || '', log.path, log.event]));
  }


  function renderLogsModal() {
    const tbody = $('logs-table-body');
    const pageInfo = $('pagination-info');
    if (!tbody || !pageInfo) return;
    const logs = filteredActivityLogs();
    const totalLogs = logs.length;
    const totalPages = Math.ceil(totalLogs / LOGS_PER_PAGE) || 1;

    currentPage = Math.min(Math.max(currentPage, 1), totalPages);
    const startIndex = (currentPage - 1) * LOGS_PER_PAGE;
    const pageLogs = logs.slice(startIndex, startIndex + LOGS_PER_PAGE);

    if (!pageLogs.length) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:rgba(223,246,242,0.5); padding: 30px;">${allActivityLogs.length ? 'No logs match your search.' : 'No logs available'}</td></tr>`;
    } else {
      tbody.innerHTML = pageLogs.map(log => {
        const pageColor = colorForRoute(log.path);
        const opened = log.event === 'Opened';
        const userText = log.user
          ? html`<span style="color: var(--aurora-cyan); font-weight: 600;">${log.user}</span>${log.name && log.name !== log.user ? html`<br><span style="color:rgba(223,246,242,.5);">${log.name}</span>` : ''}`
          : html`<span style="color: rgba(223,246,242,0.4);">Visitor (Anonymous)</span>`;
        return html`
          <tr>
            <td><span class="page-pill" style="background-color: ${pageColor};">${log.path}</span></td>
            <td><span class="event-tag ${opened ? 'opened' : 'closed'}">${log.event.toUpperCase()}</span></td>
            <td>${userText}</td>
            <td style="font-family: monospace;">${formatHKTTime(log.date)}</td>
            <td><strong style="color: var(--aurora-cyan);">${getRelativeTimeAgo(log.date)}</strong></td>
          </tr>
        `;
      }).join('');
    }

    pageInfo.textContent = `Page ${currentPage} of ${totalPages} (${totalLogs}${totalLogs === allActivityLogs.length ? ' logs total' : ` of ${allActivityLogs.length} logs`})`;
    $('prev-page-btn').disabled = currentPage <= 1;
    $('next-page-btn').disabled = currentPage >= totalPages;
  }

  function renderCharts(pageMetrics) {
    const labels = Object.keys(pageMetrics);
    const viewsData = labels.map(l => pageMetrics[l].views);
    const avgTimeData = labels.map(l => pageMetrics[l].views > 0 ? Math.round(pageMetrics[l].totalTime / pageMetrics[l].views) : 0);
    const chartColors = labels.map(route => colorForRoute(route));

    if (!pageViewsChartInstance) {
      const ctxViews = document.getElementById('viewsByPageChart').getContext('2d');
      pageViewsChartInstance = new Chart(ctxViews, {
        type: 'doughnut',
        data: { labels: labels, datasets: [{ data: viewsData, backgroundColor: chartColors, borderWidth: 0, hoverOffset: 6 }] },
        options: {
          responsive: true, maintainAspectRatio: false, cutout: '62%',
          plugins: { legend: { position: 'bottom', labels: { color: '#dff6f2', boxWidth: 12, boxHeight: 12, padding: 12, font: { size: 11 } } } }
        }
      });
    } else {
      pageViewsChartInstance.data.labels = labels;
      pageViewsChartInstance.data.datasets[0].data = viewsData;
      pageViewsChartInstance.data.datasets[0].backgroundColor = chartColors;
      pageViewsChartInstance.update();
    }

    if (!timeSpentChartInstance) {
      const ctxTime = document.getElementById('timeSpentChart').getContext('2d');
      timeSpentChartInstance = new Chart(ctxTime, {
        type: 'bar',
        data: {
          labels: labels,
          datasets: [{ label: 'Avg Time (s)', data: avgTimeData, backgroundColor: chartColors, borderColor: chartColors, borderWidth: 1, borderRadius: 6, maxBarThickness: 28 }]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          scales: { x: { ticks: { color: '#dff6f2', maxRotation: 60, font: { size: 10 } }, grid: { display: false } }, y: { ticks: { color: '#dff6f2' }, grid: { color: 'rgba(127, 233, 240, 0.1)' } } },
          plugins: { legend: { display: false } }
        }
      });
    } else {
      timeSpentChartInstance.data.labels = labels;
      timeSpentChartInstance.data.datasets[0].data = avgTimeData;
      timeSpentChartInstance.data.datasets[0].backgroundColor = chartColors;
      timeSpentChartInstance.data.datasets[0].borderColor = chartColors;
      timeSpentChartInstance.update();
    }

    updateDailyViewsChart();
  }

  const RANGE_LABELS = { 7: 'Last 7 Days', 14: 'Last 14 Days', 30: 'Last 30 Days', 60: 'Last 60 Days', 90: 'Last 90 Days', 365: 'Last Year' };

  function updateDailyViewsChart() {
    const dest = activeDestinationFilter;
    const fullMap = dailyCountsByRoute[dest] || dailyCountsByRoute['all'];
    const allKeys = Object.keys(fullMap);
    const sliceKeys = allKeys.slice(Math.max(0, allKeys.length - activeDateRangeDays));

    const dailyLabels = sliceKeys;
    const dailyData = sliceKeys.map(k => fullMap[k]);
    const lineColor = colorForRoute(dest);
    const fillColor = dest === 'all' ? 'rgba(46, 230, 184, 0.15)' : `${lineColor}22`;
    const label = `Daily Visitor Views (${dest === 'all' ? 'All Pages' : dest})`;

    const titleEl = document.getElementById('daily-chart-title');
    if (titleEl) titleEl.textContent = `Daily Visitor Views (${RANGE_LABELS[activeDateRangeDays] || 'Last 7 Days'} - HKT)`;

    const pointRadius = activeDateRangeDays > 90 ? 0 : (activeDateRangeDays > 30 ? 1 : 3);

    if (!dailyViewsChartInstance) {
      const ctxDaily = document.getElementById('dailyViewsChart').getContext('2d');
      dailyViewsChartInstance = new Chart(ctxDaily, {
        type: 'line',
        data: {
          labels: dailyLabels,
          datasets: [{ label, data: dailyData, fill: true, backgroundColor: fillColor, borderColor: lineColor, tension: 0.3, pointRadius, pointHitRadius: 30 }]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          scales: {
            x: { ticks: { color: '#dff6f2', maxTicksLimit: 12, autoSkip: true } },
            y: { ticks: { color: '#dff6f2', precision: 0 }, grid: { color: 'rgba(127, 233, 240, 0.1)' }, beginAtZero: true }
          },
          plugins: { legend: { labels: { color: '#dff6f2' } }, tooltip: { mode: 'index', intersect: false } }
        }
      });
    } else {
      dailyViewsChartInstance.data.labels = dailyLabels;
      dailyViewsChartInstance.data.datasets[0].data = dailyData;
      dailyViewsChartInstance.data.datasets[0].label = label;
      dailyViewsChartInstance.data.datasets[0].borderColor = lineColor;
      dailyViewsChartInstance.data.datasets[0].backgroundColor = fillColor;
      dailyViewsChartInstance.data.datasets[0].pointRadius = pointRadius;
      dailyViewsChartInstance.update();
    }
  }


  function stop() {
    stopAnalyticsPolling();
    if (analyticsRetryTimer) { clearTimeout(analyticsRetryTimer); analyticsRetryTimer = null; }
    analyticsRetryAttempts = 0;
    analyticsRows = new Map();
    analyticsSyncedAt = 0;
    analyticsFullAt = 0;
    if (analyticsRenderTimer) { clearTimeout(analyticsRenderTimer); analyticsRenderTimer = null; }
    analyticsPendingSnapshot = null;
    analyticsRenderedOnce = false;
  }

  function bindActivityLogControls() {
    const logsModal = $('logs-modal');
    const openCardBtn = $('open-logs-modal-card');
    const expandLogsBtn = $('expand-logs-btn');
    const closeModalBtn = $('close-modal-btn');
    const prevPageBtn = $('prev-page-btn');
    const nextPageBtn = $('next-page-btn');
    const searchInput = $('logs-search');

    openCardBtn?.addEventListener('click', () => {
      logsModal?.classList.remove('hidden');
      currentPage = 1;
      renderLogsModal();
    });
    expandLogsBtn?.addEventListener('click', event => {
      event.stopPropagation();
      logsModal?.classList.remove('hidden');
      currentPage = 1;
      renderLogsModal();
    });
    closeModalBtn?.addEventListener('click', () => logsModal?.classList.add('hidden'));
    logsModal?.addEventListener('click', event => {
      if (event.target === logsModal) logsModal.classList.add('hidden');
    });
    searchInput?.addEventListener('input', () => {
      currentPage = 1;
      renderLogsModal();
    });
    prevPageBtn?.addEventListener('click', () => {
      if (currentPage > 1) { currentPage -= 1; renderLogsModal(); }
    });
    nextPageBtn?.addEventListener('click', () => {
      const maxPages = Math.ceil(filteredActivityLogs().length / LOGS_PER_PAGE) || 1;
      if (currentPage < maxPages) { currentPage += 1; renderLogsModal(); }
    });
  }

  bindActivityLogControls();

  return {
    load,
    stop,
    clearCache: clearAnalyticsCache
  };
}
