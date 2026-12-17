// Student image and file uploads for forms, secure image display and response
// file downloads. Uploads live in Cloudinary (type=authenticated); images and
// downloads are served through /api/photo-image, which checks who is asking.
import { API_BASE, apiFetch } from './api-config.js';
import {
    escapeHtml, fileByteLimit, fileKind, fileRowHtml, formatBytes, imageMimes, parseTypes, typeAllowed, typeList, uiText
} from './forms-core.js';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_EDGE = 2400;
const RETRYABLE = [408, 425, 429, 500, 502, 503, 504];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });

// ------------------------------------------------------------ loading ----
let active = 0;
const waiters = [];
async function limited(task) {
    if (active >= 6) await new Promise((resolve) => waiters.push(resolve));
    active += 1;
    try { return await task(); } finally { active -= 1; waiters.shift()?.(); }
}

const urlCache = new Map(); // "variant:publicId" -> Promise<object URL>

export function imageObjectUrl(publicId, variant, getToken) {
    const key = `${variant}:${publicId}`;
    if (urlCache.has(key)) return urlCache.get(key);
    const promise = limited(async () => {
        let last = new Error('Could not load image');
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                const token = await getToken();
                const response = await apiFetch(`${API_BASE}/api/photo-image?publicId=${encodeURIComponent(publicId)}&variant=${variant}`, {
                    headers: { Authorization: `Bearer ${token}` },
                    cache: 'no-store',
                    credentials: 'omit',
                    referrerPolicy: 'no-referrer'
                });
                if (response.ok) return URL.createObjectURL(await response.blob());
                last = Object.assign(new Error(`Could not load image (${response.status})`), { status: response.status });
                if (!RETRYABLE.includes(response.status)) break;
            } catch (error) {
                last = error;
            }
            await sleep(600 * 2 ** attempt + Math.random() * 300);
        }
        throw last;
    });
    urlCache.set(key, promise);
    promise.catch(() => urlCache.delete(key));
    return promise;
}

function showThumb(el, url) {
    el.querySelector('.img-ph')?.remove();
    el.querySelector('img')?.remove();
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.src = url;
    el.prepend(img);
}

const jobs = new WeakMap();
async function loadThumb(el) {
    const job = jobs.get(el);
    if (!job) return;
    jobs.delete(el);
    try {
        showThumb(el, await imageObjectUrl(el.dataset.imgPid, 'thumb', job.getToken));
    } catch (error) {
        el.classList.add('img-fail');
        el.title = uiText(job.lang()).imgLoadFail;
        const ph = el.querySelector('.img-ph');
        if (ph) ph.textContent = '!';
    }
}

const observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer.unobserve(entry.target);
            loadThumb(entry.target);
        }
    }, { rootMargin: '240px' })
    : null;

// Fills every image placeholder under `root`. Thumbnails load as they scroll
// into view; clicking an interactive one opens the large version.
export function hydrateImages(root, getToken, { lang = () => 'en' } = {}) {
    root.querySelectorAll('[data-img-pid]:not([data-img-ready])').forEach((el) => {
        el.dataset.imgReady = '1';
        jobs.set(el, { getToken, lang });
        if (el.tagName === 'BUTTON') el.addEventListener('click', () => openLightbox(el.dataset.imgPid, getToken, lang));
        if (observer) observer.observe(el); else loadThumb(el);
    });
}

// ----------------------------------------------------------- lightbox ----
let lightbox = null;
function ensureLightbox() {
    if (lightbox) return lightbox;
    lightbox = document.createElement('dialog');
    lightbox.className = 'img-lightbox';
    lightbox.innerHTML = '<button type="button" class="img-lightbox-close" aria-label="Close">×</button><p class="img-lightbox-status"></p><img alt="">';
    document.body.appendChild(lightbox);
    lightbox.addEventListener('click', (event) => {
        if (event.target === lightbox || event.target.closest('.img-lightbox-close')) lightbox.close();
    });
    return lightbox;
}

async function openLightbox(publicId, getToken, lang) {
    const dialog = ensureLightbox();
    const text = uiText(lang());
    const status = dialog.querySelector('.img-lightbox-status');
    const img = dialog.querySelector('img');
    dialog.querySelector('.img-lightbox-close').setAttribute('aria-label', text.imgClose);
    img.removeAttribute('src');
    img.hidden = true;
    status.hidden = false;
    status.textContent = text.imgLoading;
    if (!dialog.open) dialog.showModal();
    try {
        const url = await imageObjectUrl(publicId, 'view', getToken);
        img.src = url;
        img.hidden = false;
        status.hidden = true;
    } catch {
        status.textContent = text.imgLoadFail;
    }
}

// ------------------------------------------------------------- upload ----
// Re-encodes the photo: caps its size, applies the camera rotation and drops
// metadata such as GPS location before anything leaves the device.
export async function prepareImage(file) {
    if (!ACCEPTED.includes(file.type)) throw fail('type');
    let bitmap = null;
    try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { bitmap = null; }
    if (!bitmap) {
        if (file.size > MAX_IMAGE_BYTES) throw fail('size');
        return file;
    }
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob) throw fail('read');
    if (blob.size > MAX_IMAGE_BYTES) throw fail('size');
    return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
}

async function signUpload(formId, fieldId, getToken) {
    let last = fail('server');
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const token = await getToken();
            const response = await apiFetch(`${API_BASE}/api/sign-upload`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ formId, fieldId })
            });
            const data = await response.json().catch(() => ({}));
            if (response.ok) return data;
            if (response.status === 429) throw fail('rate', { status: 429 });
            if (data.code === 'FORM_CLOSED' || data.code === 'FORM_NOT_FOUND' || data.code === 'ALREADY_SUBMITTED') throw fail('closed', { status: response.status });
            last = fail('server', { status: response.status });
            if (!RETRYABLE.includes(response.status)) throw last;
        } catch (error) {
            if (error.code === 'rate' || error.code === 'closed') throw error;
            last = error.code ? error : fail('network');
            if (last.status && !RETRYABLE.includes(last.status)) throw last;
        }
        await sleep(800 * 2 ** attempt);
    }
    throw last;
}

function sendToCloudinary(file, signed, resourceType, onProgress, register) {
    const form = new FormData();
    form.append('file', file);
    form.append('api_key', signed.apiKey);
    ['timestamp', 'signature', 'folder', 'public_id', 'overwrite', 'type', 'allowed_formats']
        .forEach((key) => { if (signed[key] !== undefined) form.append(key, String(signed[key])); });
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        register(() => xhr.abort());
        xhr.open('POST', `https://api.cloudinary.com/v1_1/${encodeURIComponent(signed.cloudName)}/${resourceType}/upload`);
        xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100)); };
        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                try { resolve(JSON.parse(xhr.responseText)); } catch { reject(fail('server')); }
            } else {
                reject(fail(resourceType === 'image' && xhr.status === 400 ? 'type' : 'server', { status: xhr.status }));
            }
        };
        xhr.onerror = () => reject(fail('network'));
        xhr.ontimeout = () => reject(fail('network'));
        xhr.onabort = () => reject(fail('aborted'));
        xhr.send(form);
    });
}

async function uploadImage(file, { formId, fieldId, getToken, onProgress, register }) {
    let lastError = fail('network');
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            const signed = await signUpload(formId, fieldId, getToken);
            const result = await sendToCloudinary(file, signed, 'image', onProgress, register);
            if (result.public_id !== signed.publicId) throw fail('server');
            return signed.publicId;
        } catch (error) {
            lastError = error;
            if (!['network', 'server'].includes(error.code) || (error.status && !RETRYABLE.includes(error.status))) throw error;
            await sleep(1000);
        }
    }
    throw lastError;
}

// ------------------------------------------------------ student control ----
const IMAGE_ERROR_KEYS = {
    type: 'imgErrType', size: 'imgErrSize', read: 'imgErrRead', network: 'imgErrNet',
    rate: 'imgErrRate', server: 'imgErrServer', closed: 'imgErrClosed'
};

function bindImageUploads(root, { formId, getToken, getLang = () => 'en' }) {
    const text = () => uiText(getLang());

    const refresh = (box) => {
        const wrap = box.querySelector('.img-up');
        const max = Number(wrap?.dataset.max) || 1;
        const used = box.querySelectorAll('.img-item:not([data-state="error"])').length;
        const pick = box.querySelector('.img-pick');
        if (pick) {
            pick.hidden = used >= max;
            pick.querySelector('.img-pick-text').textContent = used > 0 ? text().imgAddMore : text().imgAdd;
        }
    };

    const note = (box, message) => {
        const el = box.querySelector('.img-note');
        if (!el) return;
        el.textContent = message || '';
        el.hidden = !message;
    };

    const changed = (box) => {
        refresh(box);
        box.querySelector('.img-up')?.dispatchEvent(new Event('input', { bubbles: true }));
    };

    async function startUpload(box, file) {
        const fieldId = box.dataset.qid;
        const list = box.querySelector('.img-grid');
        const item = document.createElement('li');
        item.className = 'img-item';
        item.dataset.state = 'uploading';
        const localUrl = URL.createObjectURL(file);
        item.innerHTML = `<span class="img-thumb"><img alt="" src="${localUrl}"><span class="img-bar"><i></i></span></span><button type="button" class="img-remove" aria-label="${escapeHtml(text().imgRemove)}">×</button>`;
        list.appendChild(item);
        let abort = () => { };
        item._abort = () => abort();
        refresh(box);

        const types = parseTypes(box.querySelector('.img-up').dataset.types);

        try {
            if (!imageMimes(types).includes(file.type)) throw fail('type');
            const prepared = await prepareImage(file);
            const publicId = await uploadImage(prepared, {
                formId, fieldId, getToken,
                onProgress: (percent) => { const bar = item.querySelector('.img-bar i'); if (bar) bar.style.width = `${percent}%`; },
                register: (fn) => { abort = fn; }
            });
            if (!item.isConnected) return;
            item.dataset.pid = publicId;
            item.dataset.state = 'done';
            item.querySelector('.img-bar')?.remove();
            item.querySelector('.img-thumb').dataset.imgPid = publicId;
            urlCache.set(`thumb:${publicId}`, Promise.resolve(localUrl));
            changed(box);
        } catch (error) {
            if (!item.isConnected || error.code === 'aborted') return;
            item.dataset.state = 'error';
            item.querySelector('.img-bar')?.remove();
            const message = document.createElement('span');
            message.className = 'img-error';
            message.textContent = text()[IMAGE_ERROR_KEYS[error.code] || 'imgErrServer']
                .replace('{types}', types.length ? typeList(types) : text().imgAnyType);
            item.appendChild(message);
            refresh(box);
        }
    }

    root.addEventListener('change', (event) => {
        const input = event.target.closest?.('.img-file');
        if (!input) return;
        const box = input.closest('.q');
        const max = Number(box.querySelector('.img-up')?.dataset.max) || 1;
        const files = [...input.files];
        input.value = '';
        const used = box.querySelectorAll('.img-item:not([data-state="error"])').length;
        const room = Math.max(0, max - used);
        note(box, files.length > room ? text().imgTooMany.replace('{n}', max) : '');
        files.slice(0, room).forEach((file) => { startUpload(box, file); });
    });

    root.addEventListener('click', (event) => {
        const button = event.target.closest?.('.img-remove');
        if (!button) return;
        const item = button.closest('.img-item');
        const box = item.closest('.q');
        item._abort?.();
        item.remove();
        note(box, '');
        changed(box);
    });

    root.querySelectorAll('.q[data-type="image"]').forEach(refresh);
    hydrateImages(root, getToken, { lang: getLang });
}

// -------------------------------------------------------------- files ----

const FILE_ERROR_KEYS = { network: 'imgErrNet', rate: 'imgErrRate', server: 'imgErrServer', closed: 'imgErrClosed', empty: 'fileErrEmpty' };

async function signFile(body, getToken) {
    const token = await getToken();
    let response;
    try {
        response = await apiFetch(`${API_BASE}/api/sign-upload`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(body)
        });
    } catch {
        throw fail('network');
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    if (response.status === 429) throw fail('rate');
    if (data.code === 'FILE_TYPE') throw fail('type');
    if (['FORM_CLOSED', 'FORM_NOT_FOUND', 'ALREADY_SUBMITTED'].includes(data.code)) throw fail('closed');
    throw fail('server');
}

async function uploadFile(file, { formId, fieldId, getToken, onProgress, register }) {
    if (!file.size) throw fail('empty');
    const kind = fileKind(file.name);
    if (file.size > fileByteLimit(kind)) throw fail('size', { max: fileByteLimit(kind) });
    const request = { formId, fieldId, fileName: file.name, fileSize: file.size };
    let signed = await signFile(request, getToken);
    let result;
    try {
        result = await sendToCloudinary(file, signed, signed.resourceType, onProgress, register);
    } catch (error) {
        if (signed.resourceType !== 'video' || error.status !== 400) throw error;
        if (file.size > fileByteLimit('raw')) throw fail('size', { max: fileByteLimit('raw') });
        signed = await signFile({ ...request, asRaw: true }, getToken);
        result = await sendToCloudinary(file, signed, signed.resourceType, onProgress, register);
    }
    if (result.public_id !== signed.publicId) throw fail('server');
    return { id: signed.publicId, rt: signed.resourceType, format: result.format || '', size: file.size };
}

function bindFileUploads(root, { formId, getToken, getLang = () => 'en' }) {
    const text = () => uiText(getLang());
    const used = (box) => box.querySelectorAll('.file-item:not([data-state="error"])').length;
    const refresh = (box) => {
        const pick = box.querySelector('.file-pick');
        if (!pick) return;
        pick.hidden = used(box) >= Number(box.querySelector('.file-up').dataset.max);
        pick.querySelector('.file-pick-text').textContent = used(box) ? text().fileAddMore : text().fileAdd;
    };
    const changed = (box) => {
        refresh(box);
        box.querySelector('.file-up')?.dispatchEvent(new Event('input', { bubbles: true }));
    };

    async function start(box, file) {
        const list = box.querySelector('.file-list');
        list.insertAdjacentHTML('beforeend', fileRowHtml({ name: file.name, size: file.size }, { lang: getLang() }));
        const item = list.lastElementChild;
        item.dataset.state = 'uploading';
        item.insertAdjacentHTML('beforeend', '<span class="img-bar"><i></i></span>');
        let abort = () => { };
        item._abort = () => abort();
        refresh(box);
        const types = parseTypes(box.querySelector('.file-up').dataset.types);
        try {
            if (!typeAllowed(types, file.name)) throw fail('type');
            const done = await uploadFile(file, {
                formId, fieldId: box.dataset.qid, getToken,
                onProgress: (percent) => { const bar = item.querySelector('.img-bar i'); if (bar) bar.style.width = `${percent}%`; },
                register: (fn) => { abort = fn; }
            });
            if (!item.isConnected) return;
            Object.assign(item.dataset, { fid: done.id, rt: done.rt, format: done.format, state: 'done' });
            item.querySelector('.img-bar')?.remove();
            changed(box);
        } catch (error) {
            if (!item.isConnected || error.code === 'aborted') return;
            item.dataset.state = 'error';
            item.querySelector('.img-bar')?.remove();
            let message = text()[FILE_ERROR_KEYS[error.code] || 'imgErrServer'];
            if (error.code === 'size') message = text().fileErrSize.replace('{max}', formatBytes(error.max));
            if (error.code === 'type') message = text().fileErrType.replace('{types}', typeList(types));
            item.querySelector('.file-info').insertAdjacentHTML('beforeend', `<span class="img-error">${escapeHtml(message)}</span>`);
            refresh(box);
        }
    }

    root.addEventListener('change', (event) => {
        const input = event.target.closest?.('.file-input');
        if (!input) return;
        const box = input.closest('.q');
        const max = Number(box.querySelector('.file-up').dataset.max) || 1;
        const files = [...input.files];
        input.value = '';
        const room = Math.max(0, max - used(box));
        const note = box.querySelector('.file-note');
        note.textContent = files.length > room ? text().imgTooMany.replace('{n}', max) : '';
        note.hidden = files.length <= room;
        files.slice(0, room).forEach((file) => { start(box, file); });
    });

    root.addEventListener('click', (event) => {
        const button = event.target.closest?.('.file-remove');
        if (!button) return;
        const item = button.closest('.file-item');
        const box = item.closest('.q');
        item._abort?.();
        item.remove();
        changed(box);
    });

    root.querySelectorAll('.q[data-type="file"]').forEach(refresh);
}

// ------------------------------------------------------------- shared ----
export function pendingUploadFields(root) {
    const ids = new Set();
    root.querySelectorAll('.img-item[data-state="uploading"], .file-item[data-state="uploading"]').forEach((item) => {
        const id = item.closest('.q')?.dataset.qid;
        if (id) ids.add(id);
    });
    return ids;
}

export function bindUploads(root, options) {
    bindImageUploads(root, options);
    bindFileUploads(root, options);
}

// ---------------------------------------------------------- downloads ----

export async function downloadFormFile(file, getToken) {
    const token = await getToken();
    const query = new URLSearchParams({ fileId: file.id, rt: file.rt || 'raw', format: file.format || '' });
    const response = await apiFetch(`${API_BASE}/api/photo-image?${query}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.url) throw new Error(data.error || `Download failed (${response.status})`);
    const link = document.createElement('a');
    link.href = data.url;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
}

async function authorisedGet(query, getToken) {
    let response;
    for (let attempt = 0; attempt < 4; attempt += 1) {
        const token = await getToken();
        response = await apiFetch(`${API_BASE}/api/photo-image?${new URLSearchParams(query)}`, {
            headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit'
        });
        if (!RETRYABLE.includes(response.status)) break;
        await sleep(2000 * 2 ** attempt);
    }
    if (!response.ok) throw new Error(`Download failed (${response.status})`);
    return response.json();
}

async function fetchBlob(url) {
    const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error(`Download failed (${response.status})`);
    return response.blob();
}

// The uploaded bytes themselves, for packing into a ZIP. `upload` is either a
// file answer object or an image public id.
export async function fetchUploadBlob(upload, getToken) {
    const query = typeof upload === 'string'
        ? { publicId: upload, original: '1' }
        : { fileId: upload.id, rt: upload.rt || 'raw', format: upload.format || '' };
    const data = await authorisedGet(query, getToken);
    try {
        return await fetchBlob(data.source);
    } catch (error) {
        if (!data.url) throw error;
        return fetchBlob(data.url);
    }
}

export function bindFileDownloads(root, getToken, onError) {
    root.addEventListener('click', async (event) => {
        const button = event.target.closest?.('.file-download');
        if (!button) return;
        const { dataset } = button.closest('.file-item');
        button.disabled = true;
        try {
            await downloadFormFile({ id: dataset.fid, rt: dataset.rt, format: dataset.format }, getToken);
        } catch (error) {
            onError(error.message);
        }
        button.disabled = false;
    });
}