import { collection, getDocs, orderBy, query, where, Timestamp } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';

const DAY_MS = 86400000;
const HKT_MS = 8 * 3600000;
const FRESH_MS = 5 * 60000;
const charts = {};
const millis = value => value?.toMillis?.() || (value instanceof Date ? value.getTime() : 0);
const dayOf = ms => Math.floor((ms + HKT_MS) / DAY_MS);
const labelOf = day => new Date(day * DAY_MS).toISOString().slice(0, 10);
const daysEnding = (count) => Array.from({ length: count }, (_, i) => dayOf(Date.now()) - count + 1 + i);

let subscribers = [];
let downloadDb = null;
let cache = null;

function setup(hostId, title, onRange) {
  const host = document.getElementById(hostId);
  if (!host) return null;
  if (!host.firstElementChild) {
    host.innerHTML = `
      <div class="chart-header">
        <div><h3 class="chart-title">${title}</h3><p class="chart-sub" aria-live="polite"></p></div>
        <select class="select-input" aria-label="Time range" style="flex:0 0 auto;width:auto;">
          <option value="30">Last 30 days</option>
          <option value="90" selected>Last 90 days</option>
          <option value="365">Last 365 days</option>
        </select>
      </div>
      <div class="chart-canvas-container tall"><canvas></canvas></div>`;
    host.querySelector('select').addEventListener('change', onRange);
  }
  return {
    days: Number(host.querySelector('select').value),
    note: host.querySelector('.chart-sub'),
    canvas: host.querySelector('canvas')
  };
}

function draw(key, canvas, days, datasets, extraAxis) {
  if (!window.Chart) return;
  charts[key]?.destroy();
  const axis = { beginAtZero: true, ticks: { color: '#91aaa8', precision: 0 }, grid: { color: 'rgba(127,233,240,.08)' } };
  charts[key] = new window.Chart(canvas, {
    type: 'line',
    data: {
      labels: days.map(labelOf),
      datasets: datasets.map(set => ({ borderColor: set.color, backgroundColor: set.color, pointRadius: 0, borderWidth: 2, tension: 0.2, ...set }))
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: '#dff6f2' } } },
      scales: {
        x: { ticks: { color: '#91aaa8', maxTicksLimit: 8 }, grid: { display: false } },
        y: axis,
        ...(extraAxis ? { y1: { ...axis, position: 'right', grid: { display: false } } } : {})
      }
    }
  });
}

export function renderSubscriberTrend(list) {
  subscribers = list;
  const ui = setup('news-trend', 'Subscribers over time', () => renderSubscriberTrend(subscribers));
  if (!ui) return;
  const days = daysEnding(ui.days);
  const joined = list.map(item => (millis(item.createdAt) ? dayOf(millis(item.createdAt)) : -Infinity));
  const left = list.map(item => (item.subscribed === true ? Infinity : (millis(item.unsubscribedAt) ? dayOf(millis(item.unsubscribedAt)) : -Infinity)));
  const total = days.map(day => joined.filter((start, i) => start <= day && left[i] > day).length);
  const added = days.map(day => joined.filter(start => start === day).length);
  ui.note.textContent = `${added.reduce((a, b) => a + b, 0)} new in this period (HKT)`;
  draw('news', ui.canvas, days, [
    { label: 'Subscribers', data: total, color: '#2fe6b8' },
    { label: 'New subscribers', data: added, color: '#7fe9f0', type: 'bar', yAxisID: 'y1' }
  ], true);
}

export async function loadDownloadTrend(db) {
  downloadDb = db;
  const ui = setup('photo-trend', 'Downloads over time', () => loadDownloadTrend(downloadDb));
  if (!ui) return;
  const days = daysEnding(ui.days);
  try {
    if (!cache || cache.span < ui.days || Date.now() - cache.at > FRESH_MS) {
      ui.note.textContent = 'Loading…';
      const since = Timestamp.fromMillis(days[0] * DAY_MS - HKT_MS);
      const snapshot = await getDocs(query(collection(db, 'photoDownloadLogs'), where('eventTime', '>=', since), orderBy('eventTime', 'asc')));
      cache = { span: ui.days, at: Date.now(), logs: snapshot.docs.map(item => item.data()) };
    }
    if (Number(document.querySelector('#photo-trend select').value) !== ui.days) return;
    const photos = new Map(days.map(day => [day, 0]));
    const presses = new Map(days.map(day => [day, 0]));
    const seen = new Set();
    cache.logs.forEach(log => {
      const day = dayOf(millis(log.eventTime));
      if (!photos.has(day)) return;
      photos.set(day, photos.get(day) + 1);
      const press = log.batchId ? `${log.uid}:${log.batchId}` : log.downloadId;
      if (seen.has(press)) return;
      seen.add(press);
      presses.set(day, presses.get(day) + 1);
    });
    ui.note.textContent = `${[...photos.values()].reduce((a, b) => a + b, 0)} photos, ${seen.size} button presses in this period (HKT)`;
    draw('photo', ui.canvas, days, [
      { label: 'Photos downloaded', data: [...photos.values()], color: '#2fe6b8' },
      { label: 'Download button presses', data: [...presses.values()], color: '#b69cff' }
    ]);
  } catch (error) {
    console.error('Could not load download trend:', error);
    ui.note.textContent = `Could not load the graph: ${error.message}`;
  }
}