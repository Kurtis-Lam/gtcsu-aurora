import { collection, getDocs } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { loadStudentRoster, getStudents, studentMatcher } from './student-roster.js';
import { loadGalleryImages } from './gallery-sync.js';

const PER_TYPE = 6;
const FRESH_MS = 5 * 60000;
const $ = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

let services;
let dialog;
let input;
let list;
let data = { news: [], forms: [], photos: [] };
let loadedAt = 0;
let loading = false;
let results = [];
let active = 0;

async function load() {
  if (loading || Date.now() - loadedAt < FRESH_MS) return;
  const user = services.auth.currentUser;
  if (!user) return;
  loading = true;
  render();
  const hasPanel = (key) => (typeof services.hasPanel === 'function' ? services.hasPanel(key) : true);
  const canNews = hasPanel('news');
  const canForms = hasPanel('forms');
  const canPhotos = hasPanel('photos') || hasPanel('downloads');
  const canRoster = ['students', 'downloads', 'forms', 'feedback'].some(hasPanel);
  const read = async name => (await getDocs(collection(services.db, name))).docs.map(item => ({ id: item.id, ...item.data() }));
  const outcome = await Promise.allSettled([
    canNews ? read('news') : Promise.resolve([]),
    canNews ? read('newsDrafts') : Promise.resolve([]),
    canForms ? read('forms') : Promise.resolve([]),
    canPhotos ? loadGalleryImages(user.uid) : Promise.resolve([]),
    canRoster ? loadStudentRoster() : Promise.resolve([])
  ]);
  if (services.auth.currentUser?.uid !== user.uid) {
    loading = false;
    return;
  }
  const value = i => (outcome[i].status === 'fulfilled' ? outcome[i].value : []);
  data = {
    news: [...value(0), ...value(1).map(item => ({ ...item, isDraft: true }))],
    forms: value(2),
    photos: value(3).filter(item => !item.thumbnailOnly)
  };
  if (outcome.every(item => item.status === 'fulfilled')) loadedAt = Date.now();
  loading = false;
  render();
}

async function goTo(tabId, inputId, term, selector) {
  $(tabId).click();
  const box = $(inputId);
  if (box) {
    box.value = term;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (!selector) return;
  for (let tries = 0; tries < 50; tries++) {
    const found = document.querySelector(selector);
    if (found) {
      const target = found.closest('article') || found;
      target.scrollIntoView({ block: 'center' });
      target.classList.add('gs-hit');
      setTimeout(() => target.classList.remove('gs-hit'), 2500);
      return;
    }
    await wait(200);
  }
}

async function openForm(form) {
  $('tab-forms-btn').click();
  document.querySelector('#forms-section [data-act="back"]')?.click();
  for (let tries = 0; tries < 50 && !$('fm-search'); tries++) await wait(200);
  document.querySelector('#forms-section [data-act="filter"][data-filter="all"]')?.click();
  await goTo('tab-forms-btn', 'fm-search', form.title || form.id, `#forms-section article[data-id="${CSS.escape(form.id)}"]`);
}

function openNews(item) {
  document.querySelector('#news-filters [data-nf="all"]')?.click();
  const attr = item.isDraft ? 'data-edit-draft' : 'data-edit-news';
  void goTo('tab-news-btn', 'news-search', item.titleEn || item.titleZh || '', `#news-admin-list [${attr}="${CSS.escape(item.id)}"]`);
}

function search(term) {
  const needle = term.trim().toLowerCase();
  if (!needle) return [];
  const has = (...values) => {
    const text = values.join(' ').toLowerCase();
    return needle.split(/\s+/).every(word => text.includes(word));
  };
  const matchStudent = studentMatcher(term);
  const students = (getStudents() || []).filter(matchStudent).slice(0, PER_TYPE).map(s => ({
    type: 'Student',
    label: [s.studentId, s.nameEn, s.nameZh, s.classCode].filter(Boolean).join(' · '),
    open: () => void goTo('tab-students-btn', 'stu-search', s.studentId)
  }));
  const news = data.news.filter(n => has(n.titleEn, n.titleZh, n.newsCode || n.code || '', n.id)).slice(0, PER_TYPE).map(n => ({
    type: n.isDraft ? 'Draft' : 'News',
    label: n.titleEn || n.titleZh || 'Untitled',
    open: () => openNews(n)
  }));
  const forms = data.forms.filter(f => has(f.title, f.id)).slice(0, PER_TYPE).map(f => ({
    type: 'Form',
    label: f.title || 'Untitled form',
    open: () => void openForm(f)
  }));
  const photos = data.photos.filter(p => has(p.title, p.name, p.folderPath)).slice(0, PER_TYPE).map(p => ({
    type: 'Photo',
    label: [p.title || p.name, p.folderPath].filter(Boolean).join(' · '),
    open: () => window.dispatchEvent(new CustomEvent('aurora:open-photo', { detail: p.id }))
  }));
  return [...students, ...news, ...forms, ...photos];
}

function highlight() {
  list.querySelectorAll('.gs-item').forEach((el, i) => el.classList.toggle('active', i === active));
  list.querySelector('.gs-item.active')?.scrollIntoView({ block: 'nearest' });
}

function render() {
  results = search(input.value);
  active = 0;
  list.textContent = '';
  results.forEach((result, i) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'gs-item';
    const kind = document.createElement('b');
    kind.textContent = result.type;
    const label = document.createElement('span');
    label.textContent = result.label;
    row.append(kind, label);
    row.addEventListener('click', () => choose(i));
    list.append(row);
  });
  if (!results.length || loading) {
    const note = document.createElement('div');
    note.className = 'gs-empty';
    note.textContent = loading ? 'Loading…' : (input.value.trim() ? 'No matches.' : 'Type to search.');
    list.append(note);
  }
  highlight();
}

function choose(index) {
  const result = results[index];
  if (!result) return;
  dialog.close();
  result.open();
}

function canSearch() {
  if (!services?.auth?.currentUser) return false;
  const hasAny = typeof services.hasPanel === 'function'
    ? ['news', 'forms', 'photos', 'students'].some(key => services.hasPanel(key))
    : true;
  return hasAny && $('news-section').parentElement.getClientRects().length > 0;
}

export function resetAdminSearch() {
  data = { news: [], forms: [], photos: [] };
  loadedAt = 0;
  loading = false;
  results = [];
  active = 0;
  if (dialog?.open) dialog.close();
  if (input) input.value = '';
  if (list) list.replaceChildren();
}

function open() {
  if (!canSearch()) return;
  if (!dialog.open) {
    input.value = '';
    dialog.showModal();
    render();
  }
  input.focus();
  void load();
}

export function initAdminSearch(options) {
  services = options;
  dialog = document.createElement('dialog');
  dialog.className = 'gs-dialog';
  dialog.setAttribute('aria-label', 'Global search');
  dialog.innerHTML = '<input class="input-text" type="search" placeholder="Search students, news, forms or photos…" autocomplete="off" aria-label="Global search"><div class="gs-list"></div>';
  document.body.append(dialog);
  input = dialog.querySelector('input');
  list = dialog.querySelector('.gs-list');
  input.addEventListener('input', render);
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!results.length) return;
      active = (active + (event.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length;
      highlight();
    }
  });
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k' && canSearch()) {
      event.preventDefault();
      open();
    }
  });
  $('global-search-btn')?.addEventListener('click', open);
}