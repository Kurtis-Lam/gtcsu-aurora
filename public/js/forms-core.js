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
  maxImages: 5,
  maxFiles: 5,
  parts: 10,
  partLabel: 80,
  partValue: 200,
  entries: 30,
  entryName: 40,
  mediaBytes: 100 * 1024 * 1024,
  rawBytes: 10 * 1024 * 1024
};

export const FIELD_TYPES = {
  short: { name: 'Short answer', hint: 'A single line of text' },
  paragraph: { name: 'Paragraph', hint: 'A longer written answer' },
  radio: { name: 'Multiple choice', hint: 'Pick one option', choices: true },
  checkbox: { name: 'Checkboxes', hint: 'Pick any number of options', choices: true },
  dropdown: { name: 'Dropdown', hint: 'Pick one from a list', choices: true },
  scale: { name: 'Linear scale', hint: 'Rate on a number scale' },
  date: { name: 'Date', hint: 'Pick a calendar date' },
  image: { name: 'File upload', hint: 'Photos only', hidden: true },
  file: { name: 'File upload', hint: 'Photos, audio, video, documents and more' },
  group: { name: 'Group entries', hint: 'Several people or items, each with its own boxes' },
  section: { name: 'Title & text', hint: 'A heading with no answer', display: true }
};

// Uploaded images are stored in Cloudinary under aurora/forms/<form>/<student>/.
export const IMAGE_ID_RE = /^aurora\/forms\/[a-z0-9]{12}\/[A-Za-z0-9_-]{1,128}\/img_[a-f0-9]{32}$/;
export const isFormImageId = (value) => typeof value === 'string' && IMAGE_ID_RE.test(value);
export const imageLimit = (field) => (Number.isInteger(field?.maxImages) ? Math.min(LIMITS.maxImages, Math.max(1, field.maxImages)) : 1);

export const FILE_ID_RE = /^aurora\/forms\/[a-z0-9]{12}\/[A-Za-z0-9_-]{1,128}\/file_[a-f0-9]{32}\/[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}._-]{0,159}$/u;
export const isFormFile = (value) => Boolean(value) && typeof value === 'object' && typeof value.id === 'string' && FILE_ID_RE.test(value.id);
export const fileLimit = (field) => (Number.isInteger(field?.maxFiles) ? Math.min(LIMITS.maxFiles, Math.max(1, field.maxFiles)) : 1);
const MEDIA_EXT = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'aif', 'aiff', 'wma', 'mp4', 'm4v', 'mov', 'webm', 'avi', 'mkv', '3gp', 'wmv', 'flv', 'mpeg', 'mpg']);
export const fileExtension = (name) => (/\.([A-Za-z0-9]{1,10})$/.exec(String(name || ''))?.[1] || '').toLowerCase();
export const fileKind = (name) => (MEDIA_EXT.has(fileExtension(name)) ? 'video' : 'raw');
export const fileByteLimit = (kind) => (kind === 'video' ? LIMITS.mediaBytes : LIMITS.rawBytes);
export const IMAGE_TYPES = ['jpg', 'jpeg', 'png', 'webp'];
const IMAGE_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export const UPLOAD_TYPE_GROUPS = [
  ['Images', [['jpg', 'jpeg'], ['png'], ['webp'], ['gif'], ['heic', 'heif']]],
  ['Audio', [['mp3'], ['wav'], ['m4a'], ['aac'], ['ogg'], ['flac'], ['mid', 'midi'], ['aif', 'aiff']]],
  ['Video', [['mp4'], ['mov'], ['webm'], ['mkv'], ['avi']]],
  ['Documents', [['pdf'], ['doc', 'docx'], ['ppt', 'pptx'], ['xls', 'xlsx'], ['txt'], ['csv'], ['zip']]]
];
export function parseTypes(value) {
  const items = Array.isArray(value) ? value : String(value ?? '').split(/[\s,;、，]+/);
  const clean = items.map((item) => String(item).trim().replace(/^\*?\.+/, '').toLowerCase()).filter((item) => /^[a-z0-9]{1,10}$/.test(item));
  return [...new Set(clean)].slice(0, 60);
}
export const typeList = (types) => types.map((type) => `.${type}`).join(', ');
export const typeAllowed = (types, name) => !types.length || types.includes(fileExtension(name));
export const uploadKind = (types) => (types.length && types.every((type) => IMAGE_TYPES.includes(type)) ? 'image' : 'file');
export const uploadLimit = (field) => (field?.type === 'image' ? imageLimit(field) : fileLimit(field));
export const imageMimes = (types) => {
  const chosen = types.filter((type) => IMAGE_MIME[type]);
  return [...new Set((chosen.length ? chosen : IMAGE_TYPES).map((type) => IMAGE_MIME[type]))];
};
export function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${Number((size / 1024 / 1024).toFixed(1))} MB`;
}

export function groupRange(field) {
  const clamp = (value, low, fallback) => (Number.isInteger(value) ? Math.min(LIMITS.entries, Math.max(low, value)) : fallback);
  const min = clamp(field?.minEntries, 1, 1);
  return { min, max: clamp(field?.maxEntries, min, Math.max(min, 4)) };
}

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

export const newPartId = () => 'p' + randomString(6, ALPHABET);
export const defaultGroup = () => ({
  entryName: 'Member',
  minEntries: 1,
  maxEntries: 4,
  parts: ['Name', 'Class', 'Class number'].map((label) => ({ id: newPartId(), label }))
});

export function defaultField(type) {
  const field = { id: newFieldId(), type, label: '', help: '', required: false };
  if (FIELD_TYPES[type]?.choices) field.options = ['Option 1'];
  if (type === 'scale') Object.assign(field, { min: 1, max: 5, minLabel: '', maxLabel: '' });
  if (type === 'image') field.maxImages = 1;
  if (type === 'file') field.maxFiles = 1;
  if (type === 'group') Object.assign(field, defaultGroup());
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
    if (field.type === 'file' && !(Number.isInteger(field.maxFiles) && field.maxFiles >= 1 && field.maxFiles <= LIMITS.maxFiles)) {
      problems.push({ fieldId: field.id, message: `Question ${n} has an invalid file limit.` });
    }
    if (field.type === 'group') {
      const labels = (field.parts || []).map((part) => String(part.label || '').trim()).filter(Boolean);
      if (!labels.length) problems.push({ fieldId: field.id, message: `Question ${n} needs at least one box to fill in.` });
      else if (new Set(labels).size !== labels.length) problems.push({ fieldId: field.id, message: `Question ${n} has two boxes with the same name.` });
      if (!(field.minEntries >= 1 && field.maxEntries >= field.minEntries && field.maxEntries <= LIMITS.entries)) {
        problems.push({ fieldId: field.id, message: `Question ${n} has an invalid number of entries.` });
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
    grpEntry: 'Entry', grpAdd: 'Add {name}', grpRemove: 'Remove', grpRange: '{min} to {max} allowed', grpExact: '{min} needed',
    fileAdd: 'Add file', fileAddMore: 'Add another file', fileHint: '{types} · up to {n} · audio and video {media}, other files {raw}',
    anyType: 'Any file type', fileErrType: 'Only {types} files are allowed.',
    fileRemove: 'Remove file', fileDownload: 'Download', filePreview: 'Students will upload files here (up to {n}).',
    fileErrSize: 'This file is too large ({max} maximum).', fileErrEmpty: 'This file is empty.',
    imgAdd: 'Add image', imgAddMore: 'Add another image', imgHint: '{types} · up to {n}', imgAnyType: 'JPG, PNG or WebP',
    imgRemove: 'Remove image', imgOpen: 'Open image', imgUploading: 'Uploading…', imgPreview: 'Students will upload images here (up to {n}).',
    imgErrType: 'Only {types} images are allowed.', imgErrSize: 'This image is too large (10 MB maximum).',
    imgErrRead: 'This file could not be read as an image.', imgErrNet: 'Upload failed. Check your connection and remove it to try again.',
    imgErrRate: 'Too many uploads. Wait a moment, then remove it and try again.', imgErrServer: 'Upload failed. Remove it and try again.',
    imgErrClosed: 'This form is no longer accepting uploads.', imgTooMany: 'You can add up to {n} here. Extra images were skipped.',
    imgLoading: 'Loading image…', imgLoadFail: 'Could not load this image.', imgClose: 'Close',
    err: {
      required: 'This question is required.',
      too_long: 'This answer is too long.',
      invalid: 'Please choose a valid answer.',
      uploading: 'Please wait for the upload to finish.',
      upload_missing: 'A file did not upload properly. Remove it and add it again.',
      file_type: 'A file is not an allowed type. Remove it and add another.',
      group_incomplete: 'Fill in every box for each entry, or remove the entry.',
      group_count: 'The number of entries is outside the allowed range.'
    }
  },
  zh: {
    required: '必填', choose: '請選擇…', optional: '選填',
    grpEntry: '項目', grpAdd: '新增{name}', grpRemove: '移除', grpRange: '請填寫 {min} 至 {max} 項', grpExact: '請填寫 {min} 項',
    fileAdd: '新增檔案', fileAddMore: '再新增一個檔案', fileHint: '{types} · 最多 {n} 個 · 音訊及影片上限 {media}，其他檔案 {raw}',
    anyType: '任何檔案類型', fileErrType: '只接受 {types} 檔案。',
    fileRemove: '移除檔案', fileDownload: '下載', filePreview: '學生會在此上載檔案（最多 {n} 個）。',
    fileErrSize: '檔案太大（上限 {max}）。', fileErrEmpty: '檔案是空白的。',
    imgAdd: '新增圖片', imgAddMore: '再新增一張圖片', imgHint: '{types} · 最多 {n} 張', imgAnyType: 'JPG、PNG 或 WebP',
    imgRemove: '移除圖片', imgOpen: '開啟圖片', imgUploading: '上載中……', imgPreview: '學生會在此上載圖片（最多 {n} 張）。',
    imgErrType: '只接受 {types} 圖片。', imgErrSize: '圖片太大（上限 10 MB）。',
    imgErrRead: '無法將此檔案讀取為圖片。', imgErrNet: '上載失敗。請檢查網絡，移除後再試。',
    imgErrRate: '上載次數過多。請稍候，移除後再試。', imgErrServer: '上載失敗。請移除後再試。',
    imgErrClosed: '此表格已不再接受上載。', imgTooMany: '此題最多可新增 {n} 張，多出的圖片已略過。',
    imgLoading: '正在載入圖片……', imgLoadFail: '無法載入此圖片。', imgClose: '關閉',
    err: {
      required: '此題必須回答。',
      too_long: '答案太長。',
      invalid: '請選擇有效的答案。',
      uploading: '請等待上載完成。',
      upload_missing: '有檔案未能正確上載。請移除後重新新增。',
      file_type: '有檔案的類型不獲接受。請移除後新增其他檔案。',
      group_incomplete: '請填妥每一項的所有欄位，或移除該項。',
      group_count: '項目數量不在允許範圍內。'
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
  const types = parseTypes(field.allowedTypes);
  if (disabled) {
    return ids.length
      ? `<div class="img-up"><div class="img-grid">${imageGridHtml(ids, { interactive: true, lang })}</div></div>`
      : `<div class="img-up img-faux">${escapeHtml(text.imgPreview.replace('{n}', max))}</div>`;
  }
  const items = ids.map((id) => `<li class="img-item" data-pid="${escapeHtml(id)}" data-state="done">${imageGridHtml([id], { lang })}<button type="button" class="img-remove" aria-label="${escapeHtml(text.imgRemove)}">×</button></li>`).join('');
  return `<div class="img-up" data-max="${max}" data-types="${escapeHtml(types.join(','))}">
    <ul class="img-grid" role="list">${items}</ul>
    <div class="img-actions">
      <label class="img-pick"><input class="img-file" type="file" accept="${imageMimes(types).join(',')}"${max > 1 ? ' multiple' : ''}><span class="img-pick-text">${escapeHtml(text.imgAdd)}</span></label>
      <span class="img-hint">${escapeHtml(text.imgHint.replace('{types}', types.length ? typeList(types) : text.imgAnyType).replace('{n}', max))}</span>
    </div>
    <p class="img-note" role="status" hidden></p>
  </div>`;
}

function renderGroupControl(field, value, disabled, lang) {
  const text = uiText(lang);
  const { min, max } = groupRange(field);
  const parts = Array.isArray(field.parts) ? field.parts : [];
  const given = Array.isArray(value) ? value.filter((entry) => entry && typeof entry === 'object') : [];
  const count = disabled && given.length ? given.length : Math.min(max, Math.max(min, given.length));
  const name = String(field.entryName || '').trim() || text.grpEntry;
  const entries = Array.from({ length: count }, (_, index) => `<div class="grp-entry" role="group">
      <div class="grp-head"><span class="grp-title">${escapeHtml(name)} <b>${index + 1}</b></span>${disabled ? '' : `<button type="button" class="grp-del">${escapeHtml(text.grpRemove)}</button>`}</div>
      <div class="grp-parts">${parts.map((part) => `<label class="grp-part"><span>${escapeHtml(part.label)}</span><input class="in" type="text" data-part="${escapeHtml(part.id)}" maxlength="${LIMITS.partValue}" autocomplete="off" value="${escapeHtml(given[index]?.[part.id] ?? '')}"${disabled ? ' disabled' : ''}></label>`).join('')}</div>
    </div>`).join('');
  const range = (min === max ? text.grpExact : text.grpRange).replace('{min}', min).replace('{max}', max);
  return `<div class="grp" data-min="${min}" data-max="${max}">
    <div class="grp-list">${entries}</div>
    <div class="grp-actions">${disabled ? '' : `<button type="button" class="grp-add">+ ${escapeHtml(text.grpAdd.replace('{name}', name))}</button>`}<span class="grp-hint">${escapeHtml(range)}</span></div>
  </div>`;
}

export function bindGroups(root) {
  const refresh = (group) => {
    const min = Number(group.dataset.min) || 1;
    const max = Number(group.dataset.max) || min;
    const entries = group.querySelectorAll('.grp-entry');
    entries.forEach((entry, index) => {
      entry.querySelector('.grp-title b').textContent = index + 1;
      entry.querySelector('.grp-del').hidden = entries.length <= min;
    });
    group.querySelector('.grp-add').hidden = entries.length >= max;
  };
  root.addEventListener('click', (event) => {
    const button = event.target.closest?.('.grp-add, .grp-del');
    if (!button) return;
    const group = button.closest('.grp');
    const list = group.querySelector('.grp-list');
    if (button.classList.contains('grp-add')) {
      if (list.children.length >= Number(group.dataset.max)) return;
      const copy = list.lastElementChild.cloneNode(true);
      copy.querySelectorAll('input').forEach((input) => { input.value = ''; });
      list.appendChild(copy);
      copy.querySelector('input')?.focus();
    } else {
      button.closest('.grp-entry').remove();
    }
    refresh(group);
    group.dispatchEvent(new Event('input', { bubbles: true }));
  });
  root.querySelectorAll('.grp').forEach((group) => { if (group.querySelector('.grp-add')) refresh(group); });
}

export function fileRowHtml(file, { disabled = false, lang = 'en' } = {}) {
  const text = uiText(lang);
  const extension = fileExtension(file.name) || 'file';
  return `<li class="file-item" data-state="done" data-fid="${escapeHtml(file.id || '')}" data-name="${escapeHtml(file.name)}" data-size="${Number(file.size) || 0}" data-rt="${escapeHtml(file.rt || '')}" data-format="${escapeHtml(file.format || '')}">
    <span class="file-ext">${escapeHtml(extension.slice(0, 4))}</span>
    <span class="file-info"><b>${escapeHtml(file.name)}</b><span class="file-size">${escapeHtml(formatBytes(file.size))}</span></span>
    ${disabled
      ? `<button type="button" class="file-download">${escapeHtml(text.fileDownload)}</button>`
      : `<button type="button" class="file-remove" aria-label="${escapeHtml(text.fileRemove)}">×</button>`}
  </li>`;
}

function renderFileControl(field, value, disabled, lang) {
  const text = uiText(lang);
  const max = fileLimit(field);
  const files = (Array.isArray(value) ? value : []).filter(isFormFile);
  const rows = files.map((file) => fileRowHtml(file, { disabled, lang })).join('');
  if (disabled) {
    return files.length
      ? `<div class="file-up"><ul class="file-list">${rows}</ul></div>`
      : `<div class="file-up file-faux">${escapeHtml(text.filePreview.replace('{n}', max))}</div>`;
  }
  const types = parseTypes(field.allowedTypes);
  const hint = text.fileHint.replace('{types}', types.length ? typeList(types) : text.anyType).replace('{n}', max).replace('{media}', formatBytes(LIMITS.mediaBytes)).replace('{raw}', formatBytes(LIMITS.rawBytes));
  return `<div class="file-up" data-max="${max}" data-types="${escapeHtml(types.join(','))}">
    <ul class="file-list">${rows}</ul>
    <label class="file-pick"><input class="file-input" type="file"${types.length ? ` accept="${escapeHtml(typeList(types).replace(/ /g, ''))}"` : ''}${max > 1 ? ' multiple' : ''}><span class="file-pick-text">${escapeHtml(text.fileAdd)}</span><span class="file-pick-hint">${escapeHtml(hint)}</span></label>
    <p class="img-note file-note" role="status" hidden></p>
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
    case 'file':
      return renderFileControl(field, value, disabled, lang);
    case 'group':
      return renderGroupControl(field, value, disabled, lang);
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
    } else if (field.type === 'file') {
      answers[field.id] = [...box.querySelectorAll('.file-item[data-state="done"]')].map(({ dataset }) => ({
        id: dataset.fid, name: dataset.name, size: Number(dataset.size) || 0, rt: dataset.rt, format: dataset.format
      }));
    } else if (field.type === 'group') {
      answers[field.id] = [...box.querySelectorAll('.grp-entry')]
        .map((entry) => Object.fromEntries([...entry.querySelectorAll('[data-part]')].map((input) => [input.dataset.part, input.value.trim()])))
        .filter((entry) => Object.values(entry).some(Boolean));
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
    else if (field.type === 'group' && !empty) {
      const { min, max } = groupRange(field);
      if (value.some((entry) => (field.parts || []).some((part) => !String(entry[part.id] || '').trim()))) errors[field.id] = 'group_incomplete';
      else if (value.length < min || value.length > max) errors[field.id] = 'group_count';
    }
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

export function formatAnswer(value, parts) {
  if (Array.isArray(value)) {
    if (value.length && value.every(isFormImageId)) return `${value.length} image${value.length === 1 ? '' : 's'}`;
    if (value.length && value.every(isFormFile)) return value.map((file) => file.name).join(', ');
    if (value.length && value.every((entry) => entry && typeof entry === 'object')) {
      const known = Array.isArray(parts) ? parts : [];
      return value.map((entry, index) => {
        const cells = known.length
          ? known.map((part) => `${part.label}: ${entry[part.id] ?? ''}`)
          : Object.values(entry);
        return `${index + 1}. ${cells.join(', ')}`;
      }).join('\n');
    }
    return value.join(', ');
  }
  return String(value ?? '');
}