import { withTimeout } from './firebase.js';
import { cloudinaryClient } from './cloudinary-gallery.js';

export const MAX_FILES_PER_FIELD = 5;
export const FILE_TYPES = ['video', 'raw'];
export const MAX_FILE_BYTES = { video: 100 * 1024 * 1024, raw: 10 * 1024 * 1024 };
export const FILE_NAME_MAX = 200;
const DOWNLOAD_TTL_SECONDS = 300;
const MEDIA_EXT = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'aif', 'aiff', 'wma', 'mp4', 'm4v', 'mov', 'webm', 'avi', 'mkv', '3gp', 'wmv', 'flv', 'mpeg', 'mpg']);

const FILE_ID = /^aurora\/forms\/([a-z0-9]{12})\/([A-Za-z0-9_-]{1,128})\/file_[a-f0-9]{32}\/[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}._-]{0,159}$/u;

export function parseFormFileId(value) {
    if (typeof value !== 'string' || value.length > 500) return null;
    const match = FILE_ID.exec(value);
    return match ? { formId: match[1], uid: match[2] } : null;
}

export const fileExtension = (name) => (/\.([A-Za-z0-9]{1,10})$/.exec(String(name || ''))?.[1] || '').toLowerCase();
export function typeAllowed(field, name) {
    const types = Array.isArray(field?.allowedTypes) ? field.allowedTypes.map((type) => String(type).toLowerCase()) : [];
    return !types.length || types.includes(fileExtension(name));
}
export const fileKind = (name) => (MEDIA_EXT.has(fileExtension(name)) ? 'video' : 'raw');

const clean = (value) => String(value || '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '_').replace(/^[._]+|[._]+$/g, '');

export function storedFileName(fileName, kind, owner) {
    const extension = fileExtension(fileName);
    const stem = clean(extension ? String(fileName).slice(0, -(extension.length + 1)) : fileName).replace(/\./g, '_').slice(0, 80) || 'file';
    const prefix = clean(String(owner || '').split('@')[0]).slice(0, 40);
    const name = prefix ? `${prefix}_${stem}` : stem;
    return kind === 'raw' && extension ? `${name}.${extension}` : name;
}

export async function verifyFormFiles(publicIds) {
    const ids = [...new Set(publicIds)].slice(0, 300);
    const found = new Map();
    if (!ids.length) return { checked: true, found };
    try {
        for (const kind of FILE_TYPES) {
            for (let start = 0; start < ids.length; start += 100) {
                const result = await withTimeout(
                    cloudinaryClient.api.resources_by_ids(ids.slice(start, start + 100), { type: 'authenticated', resource_type: kind }),
                    12000,
                    'file check'
                );
                for (const resource of result?.resources || []) {
                    const size = Number(resource.bytes) || 0;
                    if (size <= MAX_FILE_BYTES[kind]) found.set(resource.public_id, { rt: kind, format: String(resource.format || ''), size });
                }
            }
        }
        return { checked: true, found };
    } catch (error) {
        console.error('form file verification unavailable:', error?.http_code || '', error?.message || error);
        return { checked: false, found };
    }
}

export function signedFileDownloadUrl(publicId, kind, format) {
    return cloudinaryClient.utils.private_download_url(publicId, kind === 'video' ? format : '', {
        resource_type: kind,
        type: 'authenticated',
        attachment: true,
        expires_at: Math.floor(Date.now() / 1000) + DOWNLOAD_TTL_SECONDS
    });
}