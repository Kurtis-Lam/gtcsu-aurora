import { db, auth, isSchoolUser, ALLOWED_DOMAIN } from '/js/firebase-config.js';
import { API_BASE, apiFetch } from '/js/api-config.js';
import { doc, getDoc, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import {
  FORM_ID_RE, escapeHtml, formatHkt, formState, renderQuestions, collectAnswers, richText,
  validateAnswers, showErrors, bindGroups
} from '/js/forms-core.js';
import { bindImageUploads, pendingImageFields } from '/js/form-images-client.js';
import { bindFileUploads, pendingFileFields } from '/js/form-files-client.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const getToken = () => state.user.getIdToken();

const T = {
  en: {
    signOut: 'Sign out', signedInAs: 'Signed in as',
    noIdTitle: 'Open your form link', noIdBody: 'This page needs the link that was sent to you. Please open the full form link from your message.',
    badIdTitle: 'This form link is not valid', badIdBody: 'Please check that you copied the whole link.',
    gateTitle: 'Please log in with your school email', gateBody: 'You need to sign in with your school Google account (@{domain}) to view and fill in this form.',
    gateBtn: 'Sign in with school email', gateWrong: 'You tried {email}. That is not a school account, so please log in with your school email.',
    gatePopup: 'The sign-in window was blocked. Allow pop-ups for this site and try again.', gateFail: 'Sign-in failed. Please try again.',
    unavailableTitle: 'This form is not available', unavailableBody: 'It may have been removed or it is not open yet. Please check the link with whoever sent it to you.',
    errorTitle: 'Could not load the form', errorBody: 'Please check your connection and try again.', retry: 'Try again',
    closedDeadlineTitle: 'This form has closed', closedDeadlineBody: 'The deadline was {date}. It is no longer accepting responses.',
    closedFullTitle: 'This form is full', closedFullBody: 'It reached its response limit and is no longer accepting responses.',
    closedManualTitle: 'This form has closed', closedManualBody: 'It is no longer accepting responses.',
    alreadyTitle: 'You have already submitted this form', alreadyBody: 'Each person can submit once. Your response was received on {date} and cannot be changed.',
    alreadyNote: 'For privacy, your answers are not shown again. A copy was emailed to you when you submitted.',
    closes: 'Closes {date}', spots: '{n} spots left', oneSpot: '1 spot left', onceOnly: 'One response per person',
    submit: 'Submit', submitting: 'Submitting…',
    subNote: 'By submitting you will also be subscribed to Aurora news emails. You can unsubscribe from any email.',
    onceNote: 'You can only submit once and cannot edit your answers afterwards.',
    confirmTitle: 'Submit your response?', confirmBody: 'You can only submit once and cannot change your answers afterwards.', confirmYes: 'Submit', cancel: 'Cancel',
    thanksTitle: 'Thank you! Response received', thanksBody: 'Your response has been recorded.',
    thanksSub: 'You are now subscribed to Aurora news emails. Every email has an unsubscribe link.',
    thanksEmail: 'We emailed a copy of the form with your answers to {email}.',
    thanksNoEmail: 'Your response is saved, but we could not email you a copy right now.',
    justClosed: 'This form has just closed and is no longer accepting responses.',
    updated: 'This form was updated while you were filling it in.', reload: 'Reload',
    network: 'Could not reach the server. Your answers are still here, please try again.',
    busy: 'Lots of people are submitting right now. Please try again in a few seconds.',
    rate: 'Too many attempts. Please wait a moment and try again.',
    server: 'Something went wrong and your response was not saved. Please try again.',
    fixErrors: 'Please check the highlighted questions.',
    otherLang: '繁體中文'
  },
  zh: {
    signOut: '登出', signedInAs: '登入身份',
    noIdTitle: '請開啟你收到的表格連結', noIdBody: '此頁面需要使用發送給你的連結。請從訊息中開啟完整的表格連結。',
    badIdTitle: '此表格連結無效', badIdBody: '請確認你已複製完整的連結。',
    gateTitle: '請使用學校電郵登入', gateBody: '你需要使用學校 Google 帳戶（@{domain}）登入，才能查看及填寫此表格。',
    gateBtn: '使用學校電郵登入', gateWrong: '你嘗試使用 {email}，這不是學校帳戶，請使用學校電郵登入。',
    gatePopup: '登入視窗被封鎖。請允許本網站的彈出視窗後再試。', gateFail: '登入失敗，請再試一次。',
    unavailableTitle: '此表格暫時無法使用', unavailableBody: '表格可能已被移除或尚未開放。請向發送連結的人確認。',
    errorTitle: '無法載入表格', errorBody: '請檢查網絡連線後再試。', retry: '重試',
    closedDeadlineTitle: '此表格已截止', closedDeadlineBody: '截止時間為 {date}，已不再接受回覆。',
    closedFullTitle: '此表格已額滿', closedFullBody: '回覆人數已達上限，不再接受回覆。',
    closedManualTitle: '此表格已關閉', closedManualBody: '已不再接受回覆。',
    alreadyTitle: '你已提交過此表格', alreadyBody: '每人只可提交一次。你的回覆已於 {date} 收到，無法更改。',
    alreadyNote: '為保障私隱，系統不會再次顯示你的答案。提交時我們已將副本電郵給你。',
    closes: '截止：{date}', spots: '尚餘 {n} 個名額', oneSpot: '尚餘 1 個名額', onceOnly: '每人只可提交一次',
    submit: '提交', submitting: '提交中……',
    subNote: '提交後，你亦會自動訂閱 Aurora 最新消息電郵。你可以在任何一封電郵中取消訂閱。',
    onceNote: '每人只可提交一次，提交後無法修改答案。',
    confirmTitle: '確定提交？', confirmBody: '每人只可提交一次，提交後無法更改答案。', confirmYes: '提交', cancel: '取消',
    thanksTitle: '多謝！已收到你的回覆', thanksBody: '你的回覆已成功記錄。',
    thanksSub: '你已訂閱 Aurora 最新消息電郵，每封電郵都附有取消訂閱連結。',
    thanksEmail: '我們已將附有你答案的表格副本電郵至 {email}。',
    thanksNoEmail: '你的回覆已儲存，但我們暫時未能將副本電郵給你。',
    justClosed: '此表格剛剛已關閉，不再接受回覆。',
    updated: '你填寫期間，此表格已被更新。', reload: '重新載入',
    network: '無法連接伺服器。你的答案仍然保留，請再試一次。',
    busy: '目前有很多人正在提交，請幾秒後再試。',
    rate: '嘗試次數過多，請稍後再試。',
    server: '發生錯誤，你的回覆未能儲存，請再試一次。',
    fixErrors: '請檢查已標示的題目。',
    otherLang: 'English'
  }
};

const state = {
  lang: localStorage.getItem('aurora_lang') === 'zh' ? 'zh' : 'en',
  formId: null,
  user: null,
  rejectedEmail: null,
  gateError: null,
  form: null,
  mine: null,
  unsub: null,
  loadSeq: 0,
  view: '',
  seenRevision: 0,
  submitting: false,
  closeTimer: null,
  thanksData: null
};

const t = (key, vars = {}) => String(T[state.lang][key] ?? T.en[key] ?? key)
  .replace(/\{(\w+)\}/g, (_, name) => (name in vars ? vars[name] : ''));

const ICONS = {
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.01"/></svg>',
  google: '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path fill="#4285F4" d="M17.64 9.2c0-.74-.06-1.28-.19-1.84H9v3.34h4.96c-.1.83-.64 2.08-1.84 2.92l2.84 2.2c1.7-1.57 2.68-3.88 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.84-2.2c-.76.53-1.78.9-3.12.9-2.38 0-4.41-1.57-5.13-3.72L.97 13.04C2.45 15.98 5.48 18 9 18z"/><path fill="#FBBC05" d="M3.87 10.8c-.18-.53-.28-1.1-.28-1.8s.1-1.27.28-1.8L.97 4.96C.35 6.18 0 7.55 0 9s.35 2.82.97 4.04l2.9-2.24z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0 5.48 0 2.45 2.02.97 4.96l2.9 2.24C4.59 5.05 6.62 3.58 9 3.58z"/></svg>'
};

// ------------------------------------------------------------- helpers ----
function stopWatching() {
  state.loadSeq += 1;
  if (state.unsub) { state.unsub(); state.unsub = null; }
  clearTimeout(state.closeTimer);
}

function setView(name, html) {
  state.view = name;
  app.innerHTML = html;
  window.scrollTo({ top: 0 });
}

function messageCard({ icon = 'alert', tone = '', title, body = '', extra = '' }) {
  return `<section class="card msg"><div class="msg-icon ${tone}">${ICONS[icon]}</div><h1>${escapeHtml(title)}</h1>${body ? `<p>${body}</p>` : ''}${extra}</section>`;
}

function applyChrome() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-Hant' : 'en';
  $('lang-btn').textContent = t('otherLang');
  $('signout-btn').textContent = t('signOut');
  const chip = $('user-chip');
  chip.classList.toggle('hidden', !state.user);
  if (state.user) {
    $('user-email').textContent = state.user.email || '';
    $('user-email').title = `${t('signedInAs')} ${state.user.email || ''}`;
  }
  const name = state.form?.title;
  document.title = name ? `${name} · Aurora Forms` : 'Aurora Forms';
}

const draftKey = () => `aurora_form_draft_v1:${state.user?.uid}:${state.formId}`;
function readDraft() {
  try { return JSON.parse(localStorage.getItem(draftKey()) || 'null')?.answers || {}; } catch { return {}; }
}
function writeDraft(answers) {
  try { localStorage.setItem(draftKey(), JSON.stringify({ at: Date.now(), answers })); } catch { /* storage may be blocked */ }
}
function clearDraft() {
  try { localStorage.removeItem(draftKey()); } catch { /* ignore */ }
}

// -------------------------------------------------------------- screens ----
function renderGate() {
  const wrong = state.rejectedEmail;
  setView('gate', messageCard({
    icon: 'lock',
    title: t('gateTitle'),
    body: escapeHtml(t('gateBody', { domain: ALLOWED_DOMAIN })),
    extra: `${wrong ? `<p class="warn-text">${escapeHtml(t('gateWrong', { email: wrong }))}</p>` : ''}
      ${state.gateError ? `<p class="warn-text">${escapeHtml(state.gateError)}</p>` : ''}
      <button class="btn btn-google" id="gate-btn" type="button">${ICONS.google}<span>${escapeHtml(t('gateBtn'))}</span></button>`
  }));
  $('gate-btn').addEventListener('click', signIn);
}

function renderStatic(kind) {
  const map = {
    noId: { icon: 'alert', tone: 'warn', title: t('noIdTitle'), body: t('noIdBody') },
    badId: { icon: 'alert', tone: 'warn', title: t('badIdTitle'), body: t('badIdBody') },
    unavailable: { icon: 'alert', tone: 'warn', title: t('unavailableTitle'), body: t('unavailableBody') }
  };
  const card = map[kind];
  setView(kind, messageCard({ ...card, body: escapeHtml(card.body) }));
}

function renderLoadError() {
  setView('error', messageCard({
    icon: 'alert', tone: 'bad', title: t('errorTitle'), body: escapeHtml(t('errorBody')),
    extra: `<button class="btn btn-ghost" id="retry-btn" type="button">${escapeHtml(t('retry'))}</button>`
  }));
  $('retry-btn').addEventListener('click', loadForm);
}

function renderClosed(reason) {
  const form = state.form || {};
  const deadlineMs = form.deadline?.toMillis?.();
  let title = t('closedManualTitle');
  let body = t('closedManualBody');
  if (reason === 'deadline') {
    title = t('closedDeadlineTitle');
    body = t('closedDeadlineBody', { date: formatHkt(deadlineMs, state.lang) });
  } else if (reason === 'full') {
    title = t('closedFullTitle');
    body = t('closedFullBody');
  }
  setView('closed', `<section class="card form-head"><h1>${escapeHtml(form.title || '')}</h1></section>`
    + messageCard({ icon: 'clock', tone: 'warn', title, body: escapeHtml(body) }));
  applyChrome();
}

function renderSubmitted(mine) {
  const when = formatHkt(mine?.submittedAt, state.lang);
  setView('submitted', `<section class="card form-head"><h1>${escapeHtml(state.form?.title || '')}</h1></section>`
    + messageCard({
      icon: 'check',
      title: t('alreadyTitle'),
      body: escapeHtml(t('alreadyBody', { date: when })),
      extra: `<p class="sub">${escapeHtml(t('alreadyNote'))}</p>`
    }));
  applyChrome();
}

function renderThanks(data) {
  state.thanksData = data || {};
  const emailLine = data?.emailed === true
    ? `<p class="sub">${escapeHtml(t('thanksEmail', { email: state.user?.email || '' }))}</p>`
    : `<p class="sub">${escapeHtml(t('thanksNoEmail'))}</p>`;
  const confirmation = String(state.form?.confirmation || '').trim();
  setView('thanks', `<section class="card form-head"><h1>${escapeHtml(state.form?.title || '')}</h1></section>`
    + messageCard({
      icon: 'check',
      title: t('thanksTitle'),
      body: escapeHtml(t('thanksBody')),
      extra: `${confirmation ? `<div class="confirmation">${escapeHtml(confirmation)}</div>` : ''}${emailLine}${data?.subscribed ? `<p class="sub">${escapeHtml(t('thanksSub'))}</p>` : ''}`
    }));
  applyChrome();
}

function pillsHtml(form, status) {
  const pills = [];
  if (status.deadlineMs) pills.push(`<span class="pill warn">${escapeHtml(t('closes', { date: formatHkt(status.deadlineMs, state.lang) }))}</span>`);
  if (status.spotsLeft !== null && status.spotsLeft !== undefined) {
    const hot = status.spotsLeft <= 3;
    pills.push(`<span class="pill ${hot ? 'hot' : ''}" id="pill-spots">${escapeHtml(status.spotsLeft === 1 ? t('oneSpot') : t('spots', { n: status.spotsLeft }))}</span>`);
  }
  pills.push(`<span class="pill">${escapeHtml(t('onceOnly'))}</span>`);
  return `<div class="pills">${pills.join('')}</div>`;
}

function renderForm(values) {
  const form = state.form;
  const status = formState(form);
  state.seenRevision = form.revision;
  const initial = values || readDraft();
  setView('form', `
    <div id="banner-slot"></div>
    <section class="card form-head">
      <h1>${escapeHtml(form.title)}</h1>
      ${form.description ? `<div class="form-desc">${richText(form.description)}</div>` : ''}
      ${pillsHtml(form, status)}
      <p class="who">${escapeHtml(t('signedInAs'))} <b>${escapeHtml(state.user.email || '')}</b></p>
    </section>
    <form id="the-form" novalidate>
      <div class="form-fields">${renderQuestions(form.fields, { values: initial, lang: state.lang })}</div>
      <div class="actions">
        <button class="btn btn-main" id="submit-btn" type="submit">${escapeHtml(t('submit'))}</button>
        <p class="note">${escapeHtml(t('onceNote'))}</p>
        <p class="note">${escapeHtml(t('subNote'))}</p>
      </div>
    </form>`);
  applyChrome();
  const formEl = $('the-form');
  let saveTimer = null;
  formEl.addEventListener('input', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => writeDraft(collectAnswers(formEl, form.fields)), 500);
  });
  formEl.addEventListener('submit', handleSubmit);
  bindImageUploads(formEl, { formId: state.formId, getToken, getLang: () => state.lang });
  bindFileUploads(formEl, { formId: state.formId, getToken, getLang: () => state.lang });
  bindGroups(formEl);
  scheduleCloseCheck(status.deadlineMs);
}

function showBanner(message, { error = false, reload = false } = {}) {
  const slot = $('banner-slot');
  if (!slot) return;
  slot.innerHTML = `<div class="banner${error ? ' error' : ''}"><span>${escapeHtml(message)}</span>${reload ? `<button class="btn btn-ghost" id="reload-btn" type="button">${escapeHtml(t('reload'))}</button>` : ''}</div>`;
  $('reload-btn')?.addEventListener('click', () => location.reload());
  slot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function lockForm() {
  $('submit-btn')?.setAttribute('disabled', '');
  $('the-form')?.querySelectorAll('input, textarea, select, .img-remove, .file-remove, .grp-add, .grp-del').forEach((control) => { control.disabled = true; });
}

function scheduleCloseCheck(deadlineMs) {
  clearTimeout(state.closeTimer);
  if (!deadlineMs) return;
  const wait = Math.min(deadlineMs - Date.now() + 400, 2 ** 31 - 1);
  if (wait > 0) state.closeTimer = setTimeout(onFormChanged, wait);
}

// The form document is watched live, so spots-left and closing stay accurate
// without re-rendering (and losing) what the student has typed.
function onFormChanged() {
  if (state.view !== 'form' || state.submitting) return;
  const status = formState(state.form);
  const spots = $('pill-spots');
  if (spots && status.spotsLeft !== null && status.spotsLeft !== undefined) {
    spots.textContent = status.spotsLeft === 1 ? t('oneSpot') : t('spots', { n: status.spotsLeft });
    spots.classList.toggle('hot', status.spotsLeft <= 3);
  }
  if (!status.open) {
    showBanner(t('justClosed'), { error: true });
    lockForm();
  } else if (state.form.revision !== state.seenRevision) {
    showBanner(t('updated'), { reload: true });
  }
}

function decide() {
  if (state.mine) return renderSubmitted(state.mine);
  const status = formState(state.form);
  if (!status.open) return renderClosed(status.reason);
  return renderForm();
}

// --------------------------------------------------------------- submit ----
function askConfirm() {
  const dialog = $('confirm');
  $('confirm-title').textContent = t('confirmTitle');
  $('confirm-body').textContent = t('confirmBody');
  $('confirm-ok').textContent = t('confirmYes');
  $('confirm-cancel').textContent = t('cancel');
  return new Promise((resolve) => {
    const finish = (result) => {
      $('confirm-ok').removeEventListener('click', onOk);
      $('confirm-cancel').removeEventListener('click', onCancel);
      dialog.removeEventListener('cancel', onCancel);
      if (dialog.open) dialog.close();
      resolve(result);
    };
    const onOk = () => finish(true);
    const onCancel = (event) => { event?.preventDefault?.(); finish(false); };
    $('confirm-ok').addEventListener('click', onOk);
    $('confirm-cancel').addEventListener('click', onCancel);
    dialog.addEventListener('cancel', onCancel);
    dialog.showModal();
    $('confirm-cancel').focus();
  });
}

function setSubmitting(on) {
  state.submitting = on;
  const button = $('submit-btn');
  if (!button) return;
  button.disabled = on;
  button.innerHTML = on ? `<span class="spin"></span>${escapeHtml(t('submitting'))}` : escapeHtml(t('submit'));
}

async function showMine() {
  try {
    const snap = await getDoc(doc(db, 'forms', state.formId, 'responses', state.user.uid));
    state.mine = { submittedAt: snap.exists() ? (snap.data().submittedAt ?? null) : null };
  } catch {
    state.mine = { submittedAt: null };
  }
  renderSubmitted(state.mine);
}

async function handleSubmit(event) {
  event.preventDefault();
  if (state.submitting || !state.user) return;
  const formEl = $('the-form');
  const form = state.form;
  const answers = collectAnswers(formEl, form.fields);
  const errors = validateAnswers(form.fields, answers);
  for (const id of [...pendingImageFields(formEl), ...pendingFileFields(formEl)]) errors[id] = 'uploading';
  const first = showErrors(formEl, errors, state.lang);
  if (first) {
    showBanner(t('fixErrors'), { error: true });
    first.scrollIntoView({ behavior: 'smooth', block: 'center' });
    first.querySelector('input, textarea, select')?.focus({ preventScroll: true });
    return;
  }
  $('banner-slot').innerHTML = '';
  if (!(await askConfirm())) return;

  setSubmitting(true);
  try {
    const token = await state.user.getIdToken();
    const response = await apiFetch(`${API_BASE}/api/submit-form`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ formId: state.formId, answers, revision: form.revision, language: state.lang })
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      clearDraft();
      state.submitting = false;
      renderThanks(data);
      return;
    }
    setSubmitting(false);
    switch (data.code) {
      case 'ALREADY_SUBMITTED': clearDraft(); await showMine(); break;
      case 'FORM_CLOSED':
      case 'FORM_FULL': renderClosed(data.code === 'FORM_FULL' ? 'full' : (data.reason || 'closed')); break;
      case 'FORM_UPDATED': showBanner(t('updated'), { reload: true }); break;
      case 'NOT_SCHOOL_EMAIL': state.rejectedEmail = state.user.email; renderGate(); break;
      case 'INVALID_INPUT':
        if (data.errors) {
          const bad = showErrors(formEl, data.errors, state.lang);
          bad?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        showBanner(t('fixErrors'), { error: true });
        break;
      case 'RATE_LIMITED': showBanner(t('rate'), { error: true }); break;
      case 'BUSY': showBanner(t('busy'), { error: true }); break;
      case 'FORM_NOT_FOUND': renderStatic('unavailable'); break;
      default: showBanner(response.status >= 500 ? t('server') : (data.error || t('server')), { error: true });
    }
  } catch (error) {
    console.error('Form submission failed:', error);
    setSubmitting(false);
    showBanner(t('network'), { error: true });
  }
}

// ----------------------------------------------------------------- load ----
function loadForm() {
  stopWatching();
  const seq = state.loadSeq;
  const user = state.user;
  state.form = null;
  state.mine = null;
  setView('loading', '<div class="card skeleton" aria-hidden="true"><div class="sk sk-title"></div><div class="sk sk-line"></div><div class="sk sk-line short"></div><div class="sk sk-block"></div></div>');

  const mineRequest = getDoc(doc(db, 'forms', state.formId, 'responses', user.uid))
    .then((snap) => (snap.exists() ? { submittedAt: snap.data().submittedAt ?? null } : null))
    .catch(() => null);

  let first = true;
  state.unsub = onSnapshot(doc(db, 'forms', state.formId), async (snap) => {
    if (seq !== state.loadSeq) return;
    if (!snap.exists()) { renderStatic('unavailable'); return; }
    state.form = { id: snap.id, ...snap.data() };
    if (first) {
      first = false;
      state.mine = await mineRequest;
      if (seq !== state.loadSeq) return;
      decide();
    } else {
      onFormChanged();
    }
  }, (error) => {
    if (seq !== state.loadSeq) return;
    console.error('Could not load the form:', error?.code || '', error);
    if (error?.code === 'permission-denied' || error?.code === 'not-found') renderStatic('unavailable');
    else renderLoadError();
  });
}

// ----------------------------------------------------------------- auth ----
async function signIn() {
  const button = $('gate-btn');
  if (button) button.disabled = true;
  state.gateError = null;
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ hd: ALLOWED_DOMAIN, prompt: 'select_account' });
    const { user } = await signInWithPopup(auth, provider);
    if (!isSchoolUser(user)) {
      state.rejectedEmail = user.email || '';
      await signOut(auth);
      renderGate();
    } else {
      state.rejectedEmail = null;
    }
  } catch (error) {
    if (error?.code === 'auth/popup-blocked') state.gateError = t('gatePopup');
    else if (error?.code !== 'auth/popup-closed-by-user' && error?.code !== 'auth/cancelled-popup-request') {
      console.error('Sign-in failed:', error);
      state.gateError = t('gateFail');
    }
    renderGate();
  }
}

function handleAuth(user) {
  stopWatching();
  const school = isSchoolUser(user);
  state.user = school ? user : null;
  if (user && !school && !state.rejectedEmail) state.rejectedEmail = user.email || '';
  if (school) state.rejectedEmail = null;
  applyChrome();
  if (!state.formId) return;
  if (!state.user) { renderGate(); return; }
  loadForm();
}

// ----------------------------------------------------------------- boot ----
function switchLanguage() {
  state.lang = state.lang === 'zh' ? 'en' : 'zh';
  localStorage.setItem('aurora_lang', state.lang);
  applyChrome();
  switch (state.view) {
    case 'form': renderForm(collectAnswers($('the-form'), state.form.fields)); break;
    case 'gate': renderGate(); break;
    case 'closed': decide(); break;
    case 'submitted': renderSubmitted(state.mine); break;
    case 'thanks': renderThanks(state.thanksData); break;
    case 'noId':
    case 'badId':
    case 'unavailable': renderStatic(state.view); break;
    case 'error': renderLoadError(); break;
    default: break;
  }
}

function boot() {
  applyChrome();
  $('lang-btn').addEventListener('click', switchLanguage);
  $('signout-btn').addEventListener('click', () => signOut(auth));

  const match = /^\/forms(?:\/([^/]*))?\/?$/.exec(location.pathname);
  let raw = '';
  try { raw = match?.[1] ? decodeURIComponent(match[1]).toLowerCase() : ''; } catch { raw = '!'; }
  if (!raw) { renderStatic('noId'); return; }
  if (!FORM_ID_RE.test(raw)) { renderStatic('badId'); return; }
  state.formId = raw;
  onAuthStateChanged(auth, handleAuth);
}

boot();