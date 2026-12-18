import { randomBytes } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getServices, withTimeout } from './_lib/firebase.js';
import { body } from './_lib/http.js';
import { route } from './_lib/route.js';
import { verifySchoolUser } from './_lib/auth.js';
import { takeRateLimit, RATE_LIMITS } from './_lib/ratelimit.js';
import { isQuotaError, sendQuotaUnavailable } from './_lib/quota.js';
import {
  FILE_NAME_MAX, FILE_TYPES, MAX_FILES_PER_FIELD, MAX_IMAGES_PER_FIELD, fileExtension,
  parseFormFileId, parseFormImageId, typeAllowed, verifyFormFiles, verifyFormUploads
} from './_lib/form-uploads.js';
import { sendFormConfirmation } from './_lib/form-confirmation-email.js';
import { clampInteger } from './_lib/text.js';

export const config = { maxDuration: 60 };

const EMAIL_BUDGET_MS = 20000;

const FORM_ID = /^[a-z0-9]{12}$/;
const FIELD_ID = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_SHORT = 500;
const MAX_PARAGRAPH = 3000;
const MAX_ENTRIES = 30;
const MAX_PARTS = 10;
const MAX_PART_VALUE = 200;

class FormError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const isPlainObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// Image ids this student could legitimately have uploaded to this form.
function ownedImageIds(submitted, formId, uid) {
  const ids = new Set();
  if (!isPlainObject(submitted)) return [];
  for (const value of Object.values(submitted)) {
    if (!Array.isArray(value)) continue;
    for (const item of value.slice(0, MAX_IMAGES_PER_FIELD + 1)) {
      const parsed = parseFormImageId(item);
      if (parsed && parsed.formId === formId && parsed.uid === uid) ids.add(item);
    }
  }
  return [...ids];
}

function ownedFileIds(submitted, formId, uid) {
  const ids = new Set();
  if (!isPlainObject(submitted)) return [];
  for (const value of Object.values(submitted)) {
    if (!Array.isArray(value)) continue;
    for (const item of value.slice(0, MAX_FILES_PER_FIELD)) {
      const parsed = parseFormFileId(item?.id);
      if (parsed && parsed.formId === formId && parsed.uid === uid) ids.add(item.id);
    }
  }
  return [...ids];
}

function groupAnswer(field, raw) {
  const min = Number.isInteger(field.minEntries) ? clampInteger(field.minEntries, 1, MAX_ENTRIES, 1) : 1;
  const fallback = Math.max(min, 4);
  const max = Number.isInteger(field.maxEntries) ? clampInteger(field.maxEntries, min, MAX_ENTRIES, fallback) : fallback;
  const parts = (Array.isArray(field.parts) ? field.parts : [])
    .filter((part) => isPlainObject(part) && typeof part.id === 'string' && FIELD_ID.test(part.id))
    .slice(0, MAX_PARTS)
    .map((part) => ({ id: part.id, label: String(part.label || '').slice(0, 80) }));
  if (typeof raw !== 'undefined' && !Array.isArray(raw)) return { value: [], parts, error: 'invalid' };
  if (Array.isArray(raw) && raw.length > MAX_ENTRIES) return { value: [], parts, error: 'group_count' };
  let error = null;
  const value = [];
  for (const entry of raw || []) {
    if (!isPlainObject(entry)) return { value: [], parts, error: 'invalid' };
    const clean = Object.fromEntries(parts.map((part) => [part.id, typeof entry[part.id] === 'string' ? entry[part.id].trim() : '']));
    const cells = Object.values(clean);
    if (!cells.some(Boolean)) continue;
    if (cells.some((cell) => cell.length > MAX_PART_VALUE)) error = 'too_long';
    else if (cells.some((cell) => !cell)) error = 'group_incomplete';
    value.push(clean);
  }
  if (!error && value.length && (value.length < min || value.length > max)) error = 'group_count';
  if (!error && !value.length && field.required === true) error = 'required';
  return { value, parts, error };
}

function fileAnswer(field, raw, uploads) {
  const max = Number.isInteger(field.maxFiles) ? Math.min(MAX_FILES_PER_FIELD, Math.max(1, field.maxFiles)) : 1;
  if (typeof raw !== 'undefined' && !Array.isArray(raw)) return { value: [], error: 'invalid' };
  const items = raw || [];
  const owned = (item) => {
    const parsed = parseFormFileId(item?.id);
    return Boolean(parsed) && parsed.formId === uploads.formId && parsed.uid === uploads.uid;
  };
  if (items.length > max || !items.every(owned) || new Set(items.map((item) => item.id)).size !== items.length) return { value: [], error: 'invalid' };
  if (uploads.files.checked && items.some((item) => !uploads.files.found.has(item.id))) return { value: [], error: 'upload_missing' };
  const value = items.map((item) => {
    const name = String(item.name || item.id.split('/').pop()).slice(0, FILE_NAME_MAX);
    const stored = uploads.files.found.get(item.id);
    const rt = stored?.rt || (FILE_TYPES.includes(item.rt) ? item.rt : 'raw');
    return {
      id: item.id,
      name,
      rt,
      format: stored?.format || (rt === 'video' ? fileExtension(name) : ''),
      size: stored?.size || Math.max(0, Number(item.size) || 0)
    };
  });
  if (!value.every((file) => typeAllowed(field, file.name) && (file.rt !== 'raw' || typeAllowed(field, file.id)))) return { value: [], error: 'file_type' };
  return { value, error: field.required === true && !value.length ? 'required' : null };
}

// Checks the submitted answers against the form as it is stored right now.
// Returns the normalised answers to store, or a map of fieldId -> problem.
// `uploads` says which images belong to this student and which were confirmed.
function checkAnswers(fields, submitted, uploads) {
  const answers = [];
  const errors = {};
  const source = isPlainObject(submitted) ? submitted : {};

  for (const field of Array.isArray(fields) ? fields : []) {
    if (!isPlainObject(field) || typeof field.id !== 'string' || !FIELD_ID.test(field.id)) continue;
    if (field.type === 'section') continue;

    const required = field.required === true;
    const options = Array.isArray(field.options) ? field.options.map(String) : [];
    const raw = source[field.id];
    let value;
    let parts;

    switch (field.type) {
      case 'short':
      case 'paragraph': {
        const limit = field.type === 'short' ? MAX_SHORT : MAX_PARAGRAPH;
        value = typeof raw === 'string' ? raw.trim() : '';
        if (typeof raw !== 'undefined' && typeof raw !== 'string') errors[field.id] = 'invalid';
        else if (value.length > limit) errors[field.id] = 'too_long';
        else if (required && !value) errors[field.id] = 'required';
        break;
      }
      case 'radio':
      case 'dropdown': {
        value = typeof raw === 'string' ? raw : '';
        if (value && !options.includes(value)) errors[field.id] = 'invalid';
        else if (required && !value) errors[field.id] = 'required';
        break;
      }
      case 'checkbox': {
        value = Array.isArray(raw) ? raw : [];
        if (value.some((item) => typeof item !== 'string' || !options.includes(item)) || new Set(value).size !== value.length) {
          errors[field.id] = 'invalid';
        } else if (required && value.length === 0) {
          errors[field.id] = 'required';
        }
        break;
      }
      case 'image': {
        const max = Number.isInteger(field.maxImages) ? Math.min(MAX_IMAGES_PER_FIELD, Math.max(1, field.maxImages)) : 1;
        value = Array.isArray(raw) ? raw : [];
        const owned = (id) => {
          const parsed = parseFormImageId(id);
          return Boolean(parsed) && parsed.formId === uploads.formId && parsed.uid === uploads.uid;
        };
        if (typeof raw !== 'undefined' && !Array.isArray(raw)) errors[field.id] = 'invalid';
        else if (value.length > max || value.some((id) => !owned(id)) || new Set(value).size !== value.length) errors[field.id] = 'invalid';
        else if (uploads.verification.checked && value.some((id) => !uploads.verification.ok.has(id))) errors[field.id] = 'upload_missing';
        else if (required && value.length === 0) errors[field.id] = 'required';
        break;
      }
      case 'scale': {
        const min = Number.isInteger(field.min) ? field.min : 1;
        const max = Number.isInteger(field.max) ? field.max : 5;
        const number = typeof raw === 'string' && raw !== '' ? Number(raw) : (typeof raw === 'number' ? raw : null);
        if (number === null) {
          value = '';
          if (required) errors[field.id] = 'required';
        } else if (!Number.isInteger(number) || number < min || number > max) {
          value = '';
          errors[field.id] = 'invalid';
        } else {
          value = number;
        }
        break;
      }
      case 'date': {
        value = typeof raw === 'string' ? raw : '';
        if (value && !validDate(value)) errors[field.id] = 'invalid';
        else if (required && !value) errors[field.id] = 'required';
        break;
      }
      case 'group': {
        const result = groupAnswer(field, raw);
        ({ value, parts } = result);
        if (result.error) errors[field.id] = result.error;
        break;
      }
      case 'file': {
        const result = fileAnswer(field, raw, uploads);
        value = result.value;
        if (result.error) errors[field.id] = result.error;
        break;
      }
      default:
        continue;
    }

    answers.push({
      id: field.id,
      type: field.type,
      label: String(field.label || '').slice(0, 300),
      value: Array.isArray(value) ? value : (value ?? ''),
      ...(parts ? { parts } : {})
    });
  }

  return { answers, errors };
}

function describeClosed(form, now) {
  if (form.status === 'closed') return 'closed';
  const deadline = form.deadline?.toMillis?.();
  if (typeof deadline === 'number' && now >= deadline) return 'deadline';
  return 'full';
}

export default route({
  methods: 'POST',
  appCheck: true,
  auth: { resolve: ({ token }) => verifySchoolUser(token), error: 'Please log in with your school email.', code: 'NOT_SCHOOL_EMAIL' }
}, async function handler(req, res, { requireAuth }) {
  try {
    const user = await requireAuth();
    if (!user) return;

    const { db } = getServices();
    const quota = await takeRateLimit(db, RATE_LIMITS.submitForm, String(user.uid));
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many attempts. Please wait a moment and try again.', code: 'RATE_LIMITED', retryAfterSeconds: quota.retryAfterSeconds });
    }

    const { formId, answers: submitted, revision: seenRevision, language } = body(req);
    if (typeof formId !== 'string' || !FORM_ID.test(formId)) {
      return res.status(400).json({ error: 'This form link is not valid.', code: 'INVALID_INPUT' });
    }

    // Images are uploaded straight to Cloudinary beforehand. Confirm they exist
    // before the transaction, because it can retry and must not call out.
    const uploads = { formId, uid: user.uid, verification: { checked: true, ok: new Set() } };
    const candidates = ownedImageIds(submitted, formId, user.uid);
    if (candidates.length) uploads.verification = await verifyFormUploads(candidates);
    uploads.files = await verifyFormFiles(ownedFileIds(submitted, formId, user.uid));

    const formRef = db.collection('forms').doc(formId);
    const responseRef = formRef.collection('responses').doc(user.uid);
    const subscriptionRef = db.collection('newsSubscriptions').doc(user.uid);

    const responseId = `R-${randomBytes(6).toString('hex').toUpperCase()}`;

    const result = await withTimeout(db.runTransaction(async (transaction) => {
      const [formSnap, responseSnap, subscriptionSnap] = await transaction.getAll(formRef, responseRef, subscriptionRef);

      if (!formSnap.exists || formSnap.data().status === 'draft') {
        throw new FormError(404, 'FORM_NOT_FOUND', 'This form is not available.');
      }
      const form = formSnap.data();
      if (responseSnap.exists) {
        throw new FormError(409, 'ALREADY_SUBMITTED', 'You have already submitted this form. Each person can submit once.');
      }

      const now = Date.now();
      const deadline = form.deadline?.toMillis?.();
      const limit = Number.isInteger(form.maxResponses) ? form.maxResponses : null;
      const count = Number(form.responseCount) || 0;
      const isOpen = form.status === 'published'
        && !(typeof deadline === 'number' && now >= deadline)
        && !(limit !== null && count >= limit);
      if (!isOpen) {
        const reason = describeClosed(form, now);
        throw new FormError(409, reason === 'full' ? 'FORM_FULL' : 'FORM_CLOSED', 'This form is no longer accepting responses.', { reason });
      }

      const { answers, errors } = checkAnswers(form.fields, submitted, uploads);
      if (Object.keys(errors).length) {
        const stale = Number.isInteger(seenRevision) && seenRevision !== form.revision;
        throw new FormError(stale ? 409 : 400, stale ? 'FORM_UPDATED' : 'INVALID_INPUT',
          stale ? 'This form was updated while you were filling it in. Please reload the page.' : 'Please check your answers.',
          { errors });
      }

      transaction.create(responseRef, {
        responseId,
        uid: user.uid,
        email: user.email,
        name: String(user.name || user.email).slice(0, 200),
        formRevision: Number(form.revision) || 1,
        answers,
        submittedAt: FieldValue.serverTimestamp()
      });
      transaction.update(formRef, { responseCount: count + 1 });

      // Filling in a form also signs the student up for news emails. An earlier
      // explicit unsubscribe is respected: only a missing record is created.
      let subscribed = false;
      if (!subscriptionSnap.exists) {
        transaction.create(subscriptionRef, {
          uid: user.uid,
          email: user.email,
          language: language === 'zh' ? 'zh' : 'en',
          subscribed: true,
          createdAt: FieldValue.serverTimestamp()
        });
        subscribed = true;
      } else {
        subscribed = subscriptionSnap.data().subscribed === true;
      }

      return {
        subscribed,
        spotsLeft: limit === null ? null : Math.max(0, limit - count - 1),
        snapshot: { form: { title: form.title, description: form.description, fields: form.fields }, answers }
      };
    }, { maxAttempts: 8 }), 20000, 'form submission');

    const { snapshot, ...publicResult } = result;
    const submittedAt = Date.now();

    // The response is already saved. The confirmation email is best effort and
    // is awaited (a serverless function may be frozen once it responds), but
    // within a budget, and its outcome never changes the saved response.
    let budgetTimer;
    const mail = await Promise.race([
      sendFormConfirmation({
        to: user.email,
        name: user.name || user.email,
        form: snapshot.form,
        answers: snapshot.answers,
        language: language === 'zh' ? 'zh' : 'en',
        submittedAtMs: submittedAt,
        responseId
      }),
      new Promise((resolve) => { budgetTimer = setTimeout(() => resolve({ sent: false, reason: 'timeout' }), EMAIL_BUDGET_MS); })
    ]).finally(() => clearTimeout(budgetTimer));

    return res.status(200).json({ ok: true, ...publicResult, responseId, emailed: mail.sent === true, submittedAt });
  } catch (error) {
    if (error instanceof FormError) {
      return res.status(error.status).json({ error: error.message, code: error.code, ...error.extra });
    }
    if (isQuotaError(error)) return sendQuotaUnavailable(res, 'Your response could not be saved.');
    if (error?.code === 10 || error?.code === 'aborted' || /ABORTED|too much contention/i.test(String(error?.message))) {
      res.setHeader('Retry-After', '3');
      return res.status(503).json({ error: 'Many people are submitting right now. Please try again in a few seconds.', code: 'BUSY' });
    }
    console.error('Form submission failed:', error);
    return res.status(500).json({ error: 'Something went wrong. Your response was not saved, please try again.', code: 'SERVER_ERROR' });
  }
});
