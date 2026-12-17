import { API_BASE, apiFetch } from './api-config.js';
import { escapeHtml, fileByteLimit, fileKind, fileRowHtml, formatBytes, parseTypes, typeAllowed, typeList, uiText } from './forms-core.js';

const fail = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });
const ERROR_KEYS = { network: 'imgErrNet', rate: 'imgErrRate', server: 'imgErrServer', closed: 'imgErrClosed', empty: 'fileErrEmpty' };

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

function send(file, signed, onProgress, register) {
    const body = new FormData();
    body.append('file', file);
    body.append('api_key', signed.apiKey);
    ['timestamp', 'signature', 'folder', 'public_id', 'overwrite', 'type'].forEach((key) => body.append(key, String(signed[key])));
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        register(() => xhr.abort());
        xhr.open('POST', `https://api.cloudinary.com/v1_1/${encodeURIComponent(signed.cloudName)}/${signed.resourceType}/upload`);
        xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100)); };
        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                try { resolve(JSON.parse(xhr.responseText)); } catch { reject(fail('server')); }
            } else {
                reject(fail('server', { status: xhr.status }));
            }
        };
        xhr.onerror = () => reject(fail('network'));
        xhr.onabort = () => reject(fail('aborted'));
        xhr.send(body);
    });
}

async function upload(file, { formId, fieldId, getToken, onProgress, register }) {
    if (!file.size) throw fail('empty');
    const kind = fileKind(file.name);
    if (file.size > fileByteLimit(kind)) throw fail('size', { max: fileByteLimit(kind) });
    const request = { formId, fieldId, fileName: file.name, fileSize: file.size };
    let signed = await signFile(request, getToken);
    let result;
    try {
        result = await send(file, signed, onProgress, register);
    } catch (error) {
        if (signed.resourceType !== 'video' || error.status !== 400) throw error;
        if (file.size > fileByteLimit('raw')) throw fail('size', { max: fileByteLimit('raw') });
        signed = await signFile({ ...request, asRaw: true }, getToken);
        result = await send(file, signed, onProgress, register);
    }
    if (result.public_id !== signed.publicId) throw fail('server');
    return { id: signed.publicId, rt: signed.resourceType, format: result.format || '', size: file.size };
}

export function pendingFileFields(root) {
    const ids = new Set();
    root.querySelectorAll('.file-item[data-state="uploading"]').forEach((item) => {
        const id = item.closest('.q')?.dataset.qid;
        if (id) ids.add(id);
    });
    return ids;
}

export function bindFileUploads(root, { formId, getToken, getLang = () => 'en' }) {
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
            const done = await upload(file, {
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
            let message = text()[ERROR_KEYS[error.code] || 'imgErrServer'];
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