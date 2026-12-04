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
  maxResponses: 100000
};

export const FIELD_TYPES = {
  short: { name: 'Short answer', hint: 'A single line of text' },
  paragraph: { name: 'Paragraph', hint: 'A longer written answer' },
  radio: { name: 'Multiple choice', hint: 'Pick one option', choices: true },
  checkbox: { name: 'Checkboxes', hint: 'Pick any number of options', choices: true },
  dropdown: { name: 'Dropdown', hint: 'Pick one from a list', choices: true },
  scale: { name: 'Linear scale', hint: 'Rate on a number scale' },
  date: { name: 'Date', hint: 'Pick a calendar date' },
  section: { name: 'Title & text', hint: 'A heading with no answer', display: true }
};

export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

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
    err: {
      required: 'This question is required.',
      too_long: 'This answer is too long.',
      invalid: 'Please choose a valid answer.'
    }
  },
  zh: {
    required: '必填', choose: '請選擇…', optional: '選填',
    err: {
      required: '此題必須回答。',
      too_long: '答案太長。',
      invalid: '請選擇有效的答案。'
    }
  }
};
export const uiText = (lang) => UI[lang === 'zh' ? 'zh' : 'en'];

function renderControl(field, value, disabled) {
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
      return `<section class="q q-section" data-qid="${id}"><h2>${escapeHtml(field.label)}</h2>${field.help ? `<p>${escapeHtml(field.help)}</p>` : ''}</section>`;
    }
    number += 1;
    return `<fieldset class="q" data-qid="${id}" data-type="${escapeHtml(field.type)}">
      <legend><span class="q-num">${number}</span><span class="q-label">${escapeHtml(field.label)}${field.required ? `<b class="req" title="${escapeHtml(text.required)}">*</b>` : ''}</span></legend>
      ${field.help ? `<p class="q-help">${escapeHtml(field.help)}</p>` : ''}
      ${renderControl(field, values[field.id], disabled)}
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
  if (Array.isArray(value)) return value.join(', ');
  return String(value ?? '');
}