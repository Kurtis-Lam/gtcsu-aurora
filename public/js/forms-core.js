// Shared by the student form page (forms-page.js) and the admin form builder
// (admin-forms.js): field types, limits, IDs, HKT date helpers, and the one
// renderer / validator, so the admin preview is exactly what students see.

export const SITE_ORIGIN = 'https://gtcsu-aurora.web.app';
export const FORM_ID_RE = /^[a-z0-9]{12}$/;

export const LIMITS = {
  title: 200,
  description: 2000,
  confirmation: 1000,
  fields: 60,
  label: 300,
  help: 1000,
  options: 50,
  option: 200,
  short: 500,
  paragraph: 3000,
  maxResponses: 100000,
  maxImages: 5
};

export const FIELD_TYPES = {
  short: { name: 'Short answer', hint: 'A single line of text' },
  paragraph: { name: 'Paragraph', hint: 'A longer written answer' },
  radio: { name: 'Multiple choice', hint: 'Pick one option', choices: true },
  checkbox: { name: 'Checkboxes', hint: 'Pick any number of options', choices: true },
  dropdown: { name: 'Dropdown', hint: 'Pick one from a list', choices: true },
  scale: { name: 'Linear scale', hint: 'Rate on a number scale' },
  date: { name: 'Date', hint: 'Pick a calendar date' },
  image: { name: 'Image upload', hint: 'Students upload photos or screenshots' },
  section: { name: 'Title & text', hint: 'A heading with no answer', display: true }
};

// Uploaded images are stored in Cloudinary under aurora/forms/<form>/<student>/.
export const IMAGE_ID_RE = /^aurora\/forms\/[a-z0-9]{12}\/[A-Za-z0-9_-]{1,128}\/img_[a-f0-9]{32}$/;
export const isFormImageId = (value) => typeof value === 'string' && IMAGE_ID_RE.test(value);
export const imageLimit = (field) => (Number.isInteger(field?.maxImages) ? Math.min(LIMITS.maxImages, Math.max(1, field.maxImages)) : 1);

export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

// Discord-style text formatting for form descriptions, help text and section text.
//   - item        bullet list        > text       quote bar
//   **bold**  *italic*  ***bold italic***  __underline__  --strike--  ||spoiler||
// Everything is HTML-escaped first, so only the tags produced here can appear.
const WRAP = '(\\S(?:.*?\\S)?)';
const INLINE_RULES = [
  [/\|\|(.+?)\|\|/g, '<span class="rt-spoiler" role="button" tabindex="0" aria-label="Spoiler, press to reveal">$1</span>'],
  [new RegExp(`\\*\\*\\*${WRAP}\\*\\*\\*`, 'g'), '<strong><em>$1</em></strong>'],
  [new RegExp(`\\*\\*${WRAP}\\*\\*`, 'g'), '<strong>$1</strong>'],
  [new RegExp(`__${WRAP}__`, 'g'), '<u>$1</u>'],
  [new RegExp(`--${WRAP}--`, 'g'), '<s>$1</s>'],
  [new RegExp(`\\*${WRAP}\\*`, 'g'), '<em>$1</em>']
];
const inlineHtml = (text) => INLINE_RULES.reduce((out, [re, to]) => out.replace(re, to), escapeHtml(text));

export function richText(value) {
  const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let kind = '';
  let buffer = [];
  const flush = () => {
    if (!buffer.length) return;
    if (kind === 'list') html += `<ul class="rt-list">${buffer.map((item) => `<li>${inlineHtml(item)}</li>`).join('')}</ul>`;
    else if (kind === 'quote') html += `<blockquote class="rt-quote">${buffer.map(inlineHtml).join('<br>')}</blockquote>`;
    else html += buffer.map(inlineHtml).join('<br>');
    buffer = [];
  };
  for (const line of lines) {
    const bullet = /^[ \t]*-[ \t]+(.*\S.*)$/.exec(line);
    const quote = /^[ \t]*>[ \t]+(.*\S.*)$/.exec(line);
    const next = bullet ? 'list' : quote ? 'quote' : 'plain';
    if (next !== kind) flush();
    kind = next;
    buffer.push(bullet ? bullet[1].trim() : quote ? quote[1].trim() : line);
  }
  flush();
  return html;
}

if (typeof document !== 'undefined' && !window.__rtSpoilerBound) {
  window.__rtSpoilerBound = true;
  const toggle = (event) => {
    const spoiler = event.target.closest?.('.rt-spoiler');
    if (!spoiler) return;
    if (event.type === 'keydown') {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
    }
    spoiler.classList.toggle('rt-revealed');
  };
  document.addEventListener('click', toggle);
  document.addEventListener('keydown', toggle);
}

function randomString(length, alphabet) {
  // 252 is a multiple of 36, so rejecting bytes >= 252 keeps every character equally likely.
  const out = [];
  const bytes = new Uint8Array(length * 2);
  while (out.length < length) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < 252 && out.length < length) out.push(alphabet[byte % alphabet.length]);
    }
  }
  return out.join('');
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const newFormId = () => randomString(12, ALPHABET);
export const newFieldId = () => 'q' + randomString(9, ALPHABET);
export const formUrl = (id) => `${SITE_ORIGIN}/forms/${id}`;

export function defaultField(type) {
  const field = { id: newFieldId(), type, label: '', help: '', required: false };
  if (FIELD_TYPES[type]?.choices) field.options = ['Option 1'];
  if (type === 'scale') Object.assign(field, { min: 1, max: 5, minLabel: '', maxLabel: '' });
  if (type === 'image') field.maxImages = 1;
  return field;
}

// ---------------------------------------------------------------- dates ----
const HKT_OFFSET_MS = 8 * 3600 * 1000;

// "2026-12-24T18:00" typed in the admin console is Hong Kong time.
export function hktInputToDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(text || ''));
  if (!match) return null;
  const [, y, mo, d, h, mi] = match.map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi) - HKT_OFFSET_MS);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function dateToHktInput(date) {
  if (!date) return '';
  return new Date(date.getTime() + HKT_OFFSET_MS).toISOString().slice(0, 16);
}

export function formatHkt(value, lang = 'en') {
  const ms = typeof value === 'number' ? value : (value?.toMillis?.() ?? (value instanceof Date ? value.getTime() : 0));
  if (!ms) return '—';
  return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-HK' : 'en-GB', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Hong_Kong'
  }).format(new Date(ms)) + ' HKT';
}

// ---------------------------------------------------------------- state ----
// reason: draft | closed | deadline | full | null (open)
export function formState(form, now = Date.now()) {
  if (!form) return { open: false, reason: 'missing' };
  if (form.status === 'draft') return { open: false, reason: 'draft' };
  if (form.status === 'closed') return { open: false, reason: 'closed' };
  const deadline = form.deadline?.toMillis?.() ?? null;
  if (deadline !== null && now >= deadline) return { open: false, reason: 'deadline', deadlineMs: deadline };
  const limit = Number.isInteger(form.maxResponses) ? form.maxResponses : null;
  const count = Number(form.responseCount) || 0;
  if (limit !== null && count >= limit) return { open: false, reason: 'full', deadlineMs: deadline };
  return { open: true, reason: null, deadlineMs: deadline, spotsLeft: limit === null ? null : limit - count };
}

// ------------------------------------------------------- definition check ----
// Used before publishing. Returns a list of { fieldId, message }.
export function checkDefinition(form) {
  const problems = [];
  const title = String(form.title || '').trim();
  if (!title) problems.push({ fieldId: null, message: 'Give the form a title.' });
  const fields = form.fields || [];
  if (!fields.some((field) => !FIELD_TYPES[field.type]?.display)) {
    problems.push({ fieldId: null, message: 'Add at least one question.' });
  }
  fields.forEach((field, index) => {
    const n = index + 1;
    if (!String(field.label || '').trim()) {
      problems.push({ fieldId: field.id, message: `Item ${n} needs a ${FIELD_TYPES[field.type]?.display ? 'heading' : 'question'}.` });
    }
    if (FIELD_TYPES[field.type]?.choices) {
      const options = (field.options || []).map((option) => String(option).trim()).filter(Boolean);
      if (options.length < 1) {
        problems.push({ fieldId: field.id, message: `Question ${n} needs at least one option.` });
      } else if (new Set(options).size !== options.length) {
        problems.push({ fieldId: field.id, message: `Question ${n} has two options with the same text.` });
      }
    }
    if (field.type === 'image' && !(Number.isInteger(field.maxImages) && field.maxImages >= 1 && field.maxImages <= LIMITS.maxImages)) {
      problems.push({ fieldId: field.id, message: `Question ${n} has an invalid image limit.` });
    }
    if (field.type === 'scale' && !(Number.isInteger(field.min) && Number.isInteger(field.max) && field.max > field.min)) {
      problems.push({ fieldId: field.id, message: `Question ${n} has an invalid scale.` });
    }
  });
  return problems;
}

// --------------------------------------------------------------- render ----
const UI = {
  en: {
    required: 'Required', choose: 'Choose…', optional: 'Optional',
    imgAdd: 'Add image', imgAddMore: 'Add another image', imgHint: 'JPG, PNG or WebP · up to {n}',
    imgRemove: 'Remove image', imgOpen: 'Open image', imgUploading: 'Uploading…', imgPreview: 'Students will upload images here (up to {n}).',
    imgErrType: 'Only JPG, PNG or WebP images are allowed.', imgErrSize: 'This image is too large (10 MB maximum).',
    imgErrRead: 'This file could not be read as an image.', imgErrNet: 'Upload failed. Check your connection and remove it to try again.',
    imgErrRate: 'Too many uploads. Wait a moment, then remove it and try again.', imgErrServer: 'Upload failed. Remove it and try again.',
    imgErrClosed: 'This form is no longer accepting uploads.', imgTooMany: 'You can add up to {n} here. Extra images were skipped.',
    imgLoading: 'Loading image…', imgLoadFail: 'Could not load this image.', imgClose: 'Close',
    err: {
      required: 'This question is required.',
      too_long: 'This answer is too long.',
      invalid: 'Please choose a valid answer.',
      uploading: 'Please wait for the image to finish uploading.',
      upload_missing: 'An image did not upload properly. Remove it and add it again.'
    }
  },
  zh: {
    required: '必填', choose: '請選擇…', optional: '選填',
    imgAdd: '新增圖片', imgAddMore: '再新增一張圖片', imgHint: 'JPG、PNG 或 WebP · 最多 {n} 張',
    imgRemove: '移除圖片', imgOpen: '開啟圖片', imgUploading: '上載中……', imgPreview: '學生會在此上載圖片（最多 {n} 張）。',
    imgErrType: '只接受 JPG、PNG 或 WebP 圖片。', imgErrSize: '圖片太大（上限 10 MB）。',
    imgErrRead: '無法將此檔案讀取為圖片。', imgErrNet: '上載失敗。請檢查網絡，移除後再試。',
    imgErrRate: '上載次數過多。請稍候，移除後再試。', imgErrServer: '上載失敗。請移除後再試。',
    imgErrClosed: '此表格已不再接受上載。', imgTooMany: '此題最多可新增 {n} 張，多出的圖片已略過。',
    imgLoading: '正在載入圖片……', imgLoadFail: '無法載入此圖片。', imgClose: '關閉',
    err: {
      required: '此題必須回答。',
      too_long: '答案太長。',
      invalid: '請選擇有效的答案。',
      uploading: '請等待圖片上載完成。',
      upload_missing: '有圖片未能正確上載。請移除後重新新增。'
    }
  }
};
export const uiText = (lang) => UI[lang === 'zh' ? 'zh' : 'en'];

export function imageGridHtml(ids, { interactive = false, lang = 'en' } = {}) {
  const text = uiText(lang);
  return ids.filter(isFormImageId).map((id) => interactive
    ? `<button type="button" class="img-thumb" data-img-pid="${escapeHtml(id)}" aria-label="${escapeHtml(text.imgOpen)}"><span class="img-ph"></span></button>`
    : `<span class="img-thumb" data-img-pid="${escapeHtml(id)}"><span class="img-ph"></span></span>`).join('');
}

function renderImageControl(field, value, disabled, lang) {
  const text = uiText(lang);
  const max = imageLimit(field);
  const ids = (Array.isArray(value) ? value : []).filter(isFormImageId);
  if (disabled) {
    return ids.length
      ? `<div class="img-up"><div class="img-grid">${imageGridHtml(ids, { interactive: true, lang })}</div></div>`
      : `<div class="img-up img-faux">${escapeHtml(text.imgPreview.replace('{n}', max))}</div>`;
  }
  const items = ids.map((id) => `<li class="img-item" data-pid="${escapeHtml(id)}" data-state="done">${imageGridHtml([id], { lang })}<button type="button" class="img-remove" aria-label="${escapeHtml(text.imgRemove)}">×</button></li>`).join('');
  return `<div class="img-up" data-max="${max}">
    <ul class="img-grid" role="list">${items}</ul>
    <div class="img-actions">
      <label class="img-pick"><input class="img-file" type="file" accept="image/jpeg,image/png,image/webp"${max > 1 ? ' multiple' : ''}><span class="img-pick-text">${escapeHtml(text.imgAdd)}</span></label>
      <span class="img-hint">${escapeHtml(text.imgHint.replace('{n}', max))}</span>
    </div>
    <p class="img-note" role="status" hidden></p>
  </div>`;
}

function renderControl(field, value, disabled, lang = 'en') {
  const id = escapeHtml(field.id);
  const dis = disabled ? ' disabled' : '';
  const options = Array.isArray(field.options) ? field.options : [];
  switch (field.type) {
    case 'short':
      return `<input class="in" type="text" name="${id}" maxlength="${LIMITS.short}" autocomplete="off" value="${escapeHtml(value)}"${dis}>`;
    case 'paragraph':
      return `<textarea class="in" name="${id}" rows="4" maxlength="${LIMITS.paragraph}"${dis}>${escapeHtml(value)}</textarea>`;
    case 'date':
      return `<input class="in in-date" type="date" name="${id}" value="${escapeHtml(value)}"${dis}>`;
    case 'dropdown':
      return `<select class="in in-select" name="${id}"${dis}><option value="">${escapeHtml('—')}</option>${options.map((option) => `<option value="${escapeHtml(option)}"${value === option ? ' selected' : ''}>${escapeHtml(option)}</option>`).join('')}</select>`;
    case 'radio':
      return `<div class="opts">${options.map((option) => `<label class="opt"><input type="radio" name="${id}" value="${escapeHtml(option)}"${value === option ? ' checked' : ''}${dis}><span>${escapeHtml(option)}</span></label>`).join('')}</div>`;
    case 'checkbox': {
      const chosen = Array.isArray(value) ? value : [];
      return `<div class="opts">${options.map((option) => `<label class="opt"><input type="checkbox" name="${id}" value="${escapeHtml(option)}"${chosen.includes(option) ? ' checked' : ''}${dis}><span>${escapeHtml(option)}</span></label>`).join('')}</div>`;
    }
    case 'scale': {
      const min = Number.isInteger(field.min) ? field.min : 1;
      const max = Number.isInteger(field.max) ? field.max : 5;
      const cells = [];
      for (let n = min; n <= max; n += 1) {
        cells.push(`<label class="scale-cell"><input type="radio" name="${id}" value="${n}"${String(value) === String(n) ? ' checked' : ''}${dis}><span>${n}</span></label>`);
      }
      return `<div class="scale"><div class="scale-row">${cells.join('')}</div>${(field.minLabel || field.maxLabel)
        ? `<div class="scale-labels"><span>${escapeHtml(field.minLabel || '')}</span><span>${escapeHtml(field.maxLabel || '')}</span></div>` : ''}</div>`;
    }
    case 'image':
      return renderImageControl(field, value, disabled, lang);
    default:
      return '';
  }
}

export function renderQuestions(fields, { values = {}, disabled = false, lang = 'en' } = {}) {
  const text = uiText(lang);
  let number = 0;
  return (fields || []).map((field) => {
    const id = escapeHtml(field.id);
    if (field.type === 'section') {
      return `<section class="q q-section" data-qid="${id}"><h2>${escapeHtml(field.label)}</h2>${field.help ? `<div class="q-text">${richText(field.help)}</div>` : ''}</section>`;
    }
    number += 1;
    return `<fieldset class="q" data-qid="${id}" data-type="${escapeHtml(field.type)}">
      <legend><span class="q-num">${number}</span><span class="q-label">${escapeHtml(field.label)}${field.required ? `<b class="req" title="${escapeHtml(text.required)}">*</b>` : ''}</span></legend>
      ${field.help ? `<div class="q-help">${richText(field.help)}</div>` : ''}
      ${renderControl(field, values[field.id], disabled, lang)}
      <p class="q-err" role="alert" hidden></p>
    </fieldset>`;
  }).join('');
}

export function collectAnswers(root, fields) {
  const answers = {};
  for (const field of fields || []) {
    if (field.type === 'section') continue;
    const box = root.querySelector(`[data-qid="${field.id}"]`);
    if (!box) continue;
    if (field.type === 'checkbox') {
      answers[field.id] = [...box.querySelectorAll('input:checked')].map((input) => input.value);
    } else if (field.type === 'image') {
      answers[field.id] = [...box.querySelectorAll('.img-item[data-pid]')].map((item) => item.dataset.pid);
    } else if (field.type === 'radio' || field.type === 'scale') {
      answers[field.id] = box.querySelector('input:checked')?.value ?? '';
    } else {
      const control = box.querySelector('input, textarea, select');
      answers[field.id] = control ? control.value.trim() : '';
    }
  }
  return answers;
}

// Mirrors the checks in api/submit-form.js, which is what actually decides.
export function validateAnswers(fields, answers) {
  const errors = {};
  for (const field of fields || []) {
    if (field.type === 'section') continue;
    const value = answers[field.id];
    const empty = Array.isArray(value) ? value.length === 0 : !String(value ?? '').trim();
    if (field.required && empty) errors[field.id] = 'required';
  }
  return errors;
}

export function showErrors(root, errors, lang = 'en') {
  const text = uiText(lang).err;
  root.querySelectorAll('.q.has-error').forEach((box) => {
    box.classList.remove('has-error');
    const note = box.querySelector('.q-err');
    if (note) note.hidden = true;
  });
  let first = null;
  for (const [id, code] of Object.entries(errors)) {
    const box = root.querySelector(`[data-qid="${id}"]`);
    if (!box) continue;
    box.classList.add('has-error');
    const note = box.querySelector('.q-err');
    if (note) {
      note.textContent = text[code] || text.invalid;
      note.hidden = false;
    }
    first = first || box;
  }
  return first;
}

export function formatAnswer(value) {
  if (Array.isArray(value)) {
    if (value.length && value.every(isFormImageId)) return `${value.length} image${value.length === 1 ? '' : 's'}`;
    return value.join(', ');
  }
  return String(value ?? '');
}