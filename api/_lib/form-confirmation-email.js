import { parseFormImageId, signedFormImageUrl } from './form-uploads.js';
import { fetchCloudinaryImage } from './cloudinary-gallery.js';

// Sent from the Aurora Gmail account right after a form response is saved. It
// thanks the student and shows a read-only copy of the form with their answers
// filled in. Delivery is best effort: sendFormConfirmation never throws, so a
// mail problem can never turn a saved response into a failed submission.

const MAX_EMBEDDED_IMAGES = 20;
const IMAGE_TIMEOUT_MS = 8000;
const SITE = 'https://gtcsu-aurora.web.app';

const TEXT = {
  en: {
    subject: 'Thanks for submitting “{title}”',
    kicker: 'Aurora · Forms',
    heading: 'Thank you for submitting!',
    intro: 'Hi {name}, we received your response to “{title}” on {date}. Below is a copy of the form with your answers.',
    copy: 'Your answers',
    noAnswer: 'No answer',
    responseId: 'Response ID: {id}',
    required: 'Required',
    imageMissing: 'Image could not be shown in this email',
    imagesSkipped: '{n} more image(s) are not shown in this email',
    footer: 'Each person can submit a form once, so your answers can no longer be edited. This is an automatic message from Aurora, please do not reply.',
    site: 'Visit Aurora',
    textImages: '{n} image(s) uploaded'
  },
  zh: {
    subject: '多謝你提交「{title}」',
    kicker: 'Aurora · 表格',
    heading: '多謝你的提交！',
    intro: '{name}，你好！我們已於 {date} 收到你對「{title}」的回覆。以下是附有你答案的表格副本。',
    copy: '你的答案',
    noAnswer: '沒有回答',
    responseId: '回覆編號：{id}',
    required: '必填',
    imageMissing: '此電郵無法顯示這張圖片',
    imagesSkipped: '另有 {n} 張圖片未能在此電郵顯示',
    footer: '每人只可提交一次，因此你的答案已無法再修改。這是 Aurora 的自動電郵，請勿回覆。',
    site: '前往 Aurora',
    textImages: '已上載 {n} 張圖片'
  }
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));

const nl2br = (value) => escapeHtml(value).replace(/\r?\n/g, '<br>');
const fill = (template, vars = {}) => template.replace(/\{(\w+)\}/g, (_, key) => String(vars[key] ?? ''));
const oneLine = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function formatHkt(ms, language) {
  if (!ms) return '';
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-HK' : 'en-GB', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Hong_Kong'
  }).format(new Date(ms)) + ' HKT';
}

function answerMap(answers) {
  const map = new Map();
  for (const answer of Array.isArray(answers) ? answers : []) {
    if (answer && typeof answer.id === 'string') map.set(answer.id, answer.value);
  }
  return map;
}

function imageIdsOf(value) {
  return (Array.isArray(value) ? value : []).filter((id) => parseFormImageId(id));
}

// Downloads each uploaded image so it travels inside the email itself. The
// images are private (signed Cloudinary delivery), so no long-lived link to
// them is ever put in an email.
async function embedImages(ids) {
  const embedded = new Map();
  await Promise.all(ids.map(async (id, index) => {
    let timer;
    try {
      const delivered = await Promise.race([
        fetchCloudinaryImage(signedFormImageUrl(id, 'thumb')),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('image timed out')), IMAGE_TIMEOUT_MS); })
      ]);
      embedded.set(id, {
        cid: `answer-image-${index + 1}@aurora`,
        content: delivered.buffer,
        contentType: delivered.contentType || 'image/jpeg'
      });
    } catch (error) {
      console.error('confirmation email image skipped:', error?.message || error);
    } finally {
      clearTimeout(timer);
    }
  }));
  return embedded;
}

const COLORS = {
  text: '#dff6f2', muted: '#91aaa8', line: '#28505a', panel: '#0d242b', accent: '#2fe6b8', cyan: '#7fe9f0', white: '#ffffff'
};
const BOX = `padding:10px 14px;border:1px solid ${COLORS.line};border-radius:10px;background:${COLORS.panel};color:${COLORS.white};font-size:14px;line-height:1.6`;

const WRAP = '(\\S(?:.*?\\S)?)';
const marker = (mark) => new RegExp(`${mark}${WRAP}${mark}`, 'g');
const INLINE_RULES = [
  [/\|\|(.+?)\|\|/g, `<span style="background:${COLORS.muted};color:${COLORS.muted};border-radius:4px;padding:0 3px">$1</span>`, '$1'],
  [marker('\\*\\*\\*'), '<strong><em>$1</em></strong>', '$1'],
  [marker('\\*\\*'), `<strong style="color:${COLORS.white}">$1</strong>`, '$1'],
  [marker('__'), '<u>$1</u>', '$1'],
  [marker('--'), '<s>$1</s>', '$1'],
  [marker('\\*'), '<em>$1</em>', '$1']
];
const inlineHtml = (line) => INLINE_RULES.reduce((out, [rule, html]) => out.replace(rule, html), escapeHtml(line));
const inlinePlain = (line) => INLINE_RULES.reduce((out, [rule, , plain]) => out.replace(rule, plain), line);

const BULLET = /^[ \t]*-[ \t]+(.*\S.*)$/;
const QUOTE = /^[ \t]*>[ \t]+(.*\S.*)$/;
const textLines = (value) => String(value ?? '').replace(/\r\n?/g, '\n').split('\n');

function richHtml(value) {
  const blocks = [];
  for (const line of textLines(value)) {
    const bullet = BULLET.exec(line);
    const quote = QUOTE.exec(line);
    const kind = bullet ? 'list' : quote ? 'quote' : 'plain';
    if (blocks.at(-1)?.kind !== kind) blocks.push({ kind, lines: [] });
    blocks.at(-1).lines.push(inlineHtml(bullet ? bullet[1].trim() : quote ? quote[1].trim() : line));
  }
  return blocks.map(({ kind, lines }) => {
    if (kind === 'list') return `<ul style="margin:6px 0;padding-left:22px">${lines.map((line) => `<li style="margin:2px 0">${line}</li>`).join('')}</ul>`;
    if (kind === 'quote') return `<blockquote style="margin:6px 0;padding:2px 0 2px 12px;border-left:3px solid ${COLORS.accent}">${lines.join('<br>')}</blockquote>`;
    return lines.join('<br>');
  }).join('');
}

const richPlain = (value) => textLines(value).map((line) => inlinePlain(line.replace(QUOTE, '$1'))).join('\n');

function scaleHtml(field, value) {
  const min = Number.isInteger(field.min) ? field.min : 1;
  const max = Number.isInteger(field.max) ? field.max : 5;
  const cells = [];
  for (let n = min; n <= max; n += 1) {
    const on = String(value) === String(n);
    cells.push(`<td style="padding:0 6px 0 0"><div style="min-width:34px;padding:8px 0;text-align:center;border-radius:10px;font-size:14px;${on
      ? `background:${COLORS.accent};color:#04121c;font-weight:bold;border:1px solid ${COLORS.accent}`
      : `background:${COLORS.panel};color:${COLORS.muted};border:1px solid ${COLORS.line}`}">${n}</div></td>`);
  }
  const labels = (field.minLabel || field.maxLabel)
    ? `<div style="margin-top:6px;color:${COLORS.muted};font-size:12px">${escapeHtml(field.minLabel || '')}${field.minLabel && field.maxLabel ? ' → ' : ''}${escapeHtml(field.maxLabel || '')}</div>`
    : '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>${cells.join('')}</tr></table>${labels}`;
}

function choicesHtml(field, value) {
  const checkbox = field.type === 'checkbox';
  const chosen = checkbox ? (Array.isArray(value) ? value.map(String) : []) : [String(value ?? '')];
  const on = checkbox ? '☑' : '◉';
  const off = checkbox ? '☐' : '○';
  return (Array.isArray(field.options) ? field.options : []).map((option) => {
    const selected = chosen.includes(String(option));
    return `<div style="margin:5px 0;font-size:14px;line-height:1.5;${selected ? `color:${COLORS.accent};font-weight:bold` : `color:${COLORS.muted}`}">${selected ? on : off}&nbsp; ${escapeHtml(option)}</div>`;
  }).join('');
}

function imagesHtml(ids, embedded, text) {
  if (!ids.length) return `<div style="${BOX};color:${COLORS.muted}">${escapeHtml(text.noAnswer)}</div>`;
  return ids.map((id) => {
    const image = embedded.get(id);
    if (!image) return `<div style="${BOX};color:${COLORS.muted};margin:0 0 8px">${escapeHtml(text.imageMissing)}</div>`;
    return `<img src="cid:${image.cid}" alt="" width="240" style="display:block;max-width:100%;height:auto;border-radius:10px;border:1px solid ${COLORS.line};margin:0 0 8px">`;
  }).join('');
}

const groupEntries = (field, value) => (Array.isArray(value) ? value : [])
  .filter((entry) => entry && typeof entry === 'object')
  .map((entry) => (Array.isArray(field.parts) ? field.parts : []).map((part) => `${part.label}: ${entry[part.id] ?? ''}`));

const fileLines = (value) => (Array.isArray(value) ? value : []).filter((file) => file?.name)
  .map((file) => `${file.name} (${(Number(file.size) / 1024 / 1024).toFixed(1)} MB)`);

function listHtml(items, text) {
  if (!items.length) return `<div style="${BOX};color:${COLORS.muted}">${escapeHtml(text.noAnswer)}</div>`;
  return items.map((item) => `<div style="${BOX};margin:0 0 8px">${item}</div>`).join('');
}

function answerHtml(field, value, embedded, text, attempted) {
  switch (field.type) {
    case 'group':
      return listHtml(groupEntries(field, value).map((cells, index) => `<b>${index + 1}.</b><br>${cells.map(escapeHtml).join('<br>')}`), text);
    case 'file':
      return listHtml(fileLines(value).map(escapeHtml), text);
    case 'radio':
    case 'checkbox':
      return choicesHtml(field, value);
    case 'scale':
      return value === '' || value === undefined || value === null
        ? `<div style="${BOX};color:${COLORS.muted}">${escapeHtml(text.noAnswer)}</div>`
        : scaleHtml(field, value);
    case 'image': {
      const ids = imageIdsOf(value);
      return imagesHtml(ids.filter((id) => attempted.has(id)), embedded, text);
    }
    default: {
      const empty = value === '' || value === undefined || value === null;
      return `<div style="${BOX}${empty ? `;color:${COLORS.muted}` : ''}">${empty ? escapeHtml(text.noAnswer) : nl2br(value)}</div>`;
    }
  }
}

function answerPlain(field, value, text) {
  switch (field.type) {
    case 'group': {
      const entries = groupEntries(field, value);
      return entries.length ? entries.map((cells, index) => `${index + 1}. ${cells.join(', ')}`).join('\n') : text.noAnswer;
    }
    case 'file':
      return fileLines(value).join('\n') || text.noAnswer;
    case 'checkbox':
      return Array.isArray(value) && value.length ? value.join(', ') : text.noAnswer;
    case 'image': {
      const ids = imageIdsOf(value);
      return ids.length ? fill(text.textImages, { n: ids.length }) : text.noAnswer;
    }
    default:
      return value === '' || value === undefined || value === null ? text.noAnswer : String(value);
  }
}

export function buildConfirmationEmail({ form, answers, language, name, submittedAtMs, responseId = '', embedded = new Map(), skippedImages = 0 }) {
  const lang = language === 'zh' ? 'zh' : 'en';
  const text = TEXT[lang];
  const values = answerMap(answers);
  const title = oneLine(form.title, 200);
  const when = formatHkt(submittedAtMs, lang);
  const displayName = oneLine(name, 100);
  const intro = fill(text.intro, { name: displayName, title, date: when });
  const idLine = responseId ? fill(text.responseId, { id: responseId }) : '';
  const attempted = new Set();
  for (const field of Array.isArray(form.fields) ? form.fields : []) {
    if (field?.type === 'image') imageIdsOf(values.get(field.id)).forEach((id) => attempted.add(id));
  }
  [...attempted].slice(MAX_EMBEDDED_IMAGES).forEach((id) => attempted.delete(id));

  let number = 0;
  const questionsHtml = [];
  const questionsText = [];
  for (const field of Array.isArray(form.fields) ? form.fields : []) {
    if (!field || typeof field !== 'object') continue;
    if (field.type === 'section') {
      questionsHtml.push(`<div style="margin:28px 0 12px"><h3 style="margin:0;color:${COLORS.cyan};font-size:18px">${escapeHtml(field.label)}</h3>${field.help ? `<div style="margin:6px 0 0;color:${COLORS.muted};font-size:13px;line-height:1.6">${richHtml(field.help)}</div>` : ''}</div>`);
      questionsText.push('', String(field.label || ''), '');
      continue;
    }
    number += 1;
    const value = values.get(field.id);
    questionsHtml.push(`<div style="margin:0 0 22px;padding:16px 18px;border:1px solid ${COLORS.line};border-radius:14px">
      <p style="margin:0 0 ${field.help ? '4' : '12'}px;color:${COLORS.white};font-size:15px;font-weight:bold;line-height:1.5"><span style="color:${COLORS.accent}">${number}.</span> ${escapeHtml(field.label)}${field.required ? ` <span title="${escapeHtml(text.required)}" style="color:#ff8f8f">*</span>` : ''}</p>
      ${field.help ? `<div style="margin:0 0 12px;color:${COLORS.muted};font-size:12px;line-height:1.5">${richHtml(field.help)}</div>` : ''}
      ${answerHtml(field, value, embedded, text, attempted)}
    </div>`);
    questionsText.push(`${number}. ${field.label || ''}`, `   ${answerPlain(field, value, text).replace(/\r?\n/g, '\n   ')}`, '');
  }

  const skippedNote = skippedImages > 0
    ? `<p style="margin:0 0 16px;color:${COLORS.muted};font-size:12px">${escapeHtml(fill(text.imagesSkipped, { n: skippedImages }))}</p>` : '';

  const html = `<!doctype html><html lang="${lang === 'zh' ? 'zh-Hant' : 'en'}"><head><meta charset="utf-8"></head><body style="margin:0;background:#050b12;color:${COLORS.text};font-family:Arial,'Noto Sans TC',sans-serif;padding:28px 12px">
    <div style="max-width:620px;margin:0 auto;background:#0a1a20;border:1px solid ${COLORS.line};border-radius:18px;overflow:hidden">
      <div style="padding:24px 28px;background:linear-gradient(120deg,#103840,#102520)">
        <p style="margin:0 0 8px;color:${COLORS.cyan};font-size:12px;letter-spacing:3px;text-transform:uppercase">${escapeHtml(text.kicker)}</p>
        <h1 style="margin:0;color:${COLORS.white};font-size:24px">${escapeHtml(text.heading)}</h1>
      </div>
      <div style="padding:28px">
        <p style="margin:0 0 24px;line-height:1.75">${escapeHtml(intro)}</p>
        <div style="margin:0 0 22px;padding-bottom:16px;border-bottom:1px solid ${COLORS.line}">
          <h2 style="margin:0;color:${COLORS.accent};font-size:22px">${escapeHtml(title)}</h2>
          ${form.description ? `<div style="margin:8px 0 0;color:${COLORS.muted};font-size:14px;line-height:1.7">${richHtml(form.description)}</div>` : ''}
          <p style="margin:12px 0 0;color:${COLORS.cyan};font-size:12px;letter-spacing:2px;text-transform:uppercase">${escapeHtml(text.copy)}</p>
        </div>
        ${questionsHtml.join('\n')}
        ${skippedNote}
        <p style="margin:24px 0 0"><a href="${SITE}" style="display:inline-block;padding:11px 18px;border-radius:999px;background:${COLORS.accent};color:#04121c;text-decoration:none;font-weight:bold">${escapeHtml(text.site)}</a></p>
      </div>
      <div style="padding:18px 28px;border-top:1px solid ${COLORS.line};color:${COLORS.muted};font-size:12px;line-height:1.6">${idLine ? `${escapeHtml(idLine)}<br>` : ''}${escapeHtml(text.footer)}</div>
    </div>
  </body></html>`;

  const plain = [
    text.heading,
    '',
    intro,
    '',
    title,
    ...(form.description ? [richPlain(form.description)] : []),
    '',
    `${text.copy}:`,
    '',
    ...questionsText,
    ...(idLine ? [idLine] : []),
    text.footer
  ].join('\n');

  return { subject: fill(text.subject, { title }).slice(0, 250), html, text: plain };
}

export async function sendFormConfirmation({ to, name, form, answers, language, submittedAtMs, responseId }) {
  try {
    const gmailUser = process.env.GMAIL_USER?.trim();
    const appPassword = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, '');
    if (!gmailUser || !appPassword) {
      console.error('confirmation email skipped: GMAIL_USER and GMAIL_APP_PASSWORD are not set');
      return { sent: false, reason: 'not_configured' };
    }
    if (typeof to !== 'string' || !/^[^@\s]+@gtcollege[.]edu[.]hk$/i.test(to)) {
      return { sent: false, reason: 'invalid_recipient' };
    }

    const values = answerMap(answers);
    const allImageIds = [];
    for (const field of Array.isArray(form.fields) ? form.fields : []) {
      if (field?.type === 'image') allImageIds.push(...imageIdsOf(values.get(field.id)));
    }
    const wanted = [...new Set(allImageIds)];
    const embedded = await embedImages(wanted.slice(0, MAX_EMBEDDED_IMAGES));

    const message = buildConfirmationEmail({
      form, answers, language, name, submittedAtMs, responseId, embedded,
      skippedImages: Math.max(0, wanted.length - MAX_EMBEDDED_IMAGES)
    });

    const nodemailerModule = await import('nodemailer');
    const nodemailer = nodemailerModule.default || nodemailerModule;
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: gmailUser, pass: appPassword },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });

    await transporter.sendMail({
      from: `"Aurora Student Union" <${gmailUser}>`,
      to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments: [...embedded.values()].map((image) => ({
        filename: `${image.cid.split('@')[0]}.jpg`,
        cid: image.cid,
        content: image.content,
        contentType: image.contentType,
        contentDisposition: 'inline'
      }))
    });
    return { sent: true };
  } catch (error) {
    console.error('confirmation email failed:', error?.message || error);
    return { sent: false, reason: 'send_failed' };
  }
}