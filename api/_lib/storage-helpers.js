// Dependency-free Firebase Storage helpers shared by gallery, form uploads,
// and unit tests (CI runs `npm test` without `npm install`, so this module must
// import only Node built-ins).

export const GALLERY_ID_PATTERN = /^aurora\/gallery\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
export const IMAGE_DOC_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const MAX_GALLERY_UPLOAD_BYTES = 40 * 1024 * 1024;
export const MAX_GALLERY_THUMB_BYTES = 2 * 1024 * 1024;
export const ALLOWED_GALLERY_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const MAX_IMAGES_PER_FIELD = 5;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const ALLOWED_FORMATS = ['jpg', 'jpeg', 'png', 'webp'];
export const ALLOWED_FORM_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const IMAGE_ID = /^aurora\/forms\/([a-z0-9]{12})\/([A-Za-z0-9_-]{1,128})\/img_[a-f0-9]{32}$/;
export const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const MAX_FILES_PER_FIELD = 5;
export const FILE_TYPES = ['video', 'raw'];
export const MAX_FILE_BYTES = { video: 100 * 1024 * 1024, raw: 10 * 1024 * 1024 };
export const FILE_NAME_MAX = 200;

const MEDIA_EXT = new Set([
  'mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'aif', 'aiff', 'wma',
  'mp4', 'm4v', 'mov', 'webm', 'avi', 'mkv', '3gp', 'wmv', 'flv', 'mpeg', 'mpg'
]);

const FILE_ID = /^aurora\/forms\/([a-z0-9]{12})\/([A-Za-z0-9_-]{1,128})\/file_[a-f0-9]{32}\/[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}._-]{0,159}$/u;

const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  wma: 'audio/x-ms-wma',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  pdf: 'application/pdf',
  zip: 'application/zip',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

const EXT_BY_MIME = {
  'audio/mp3': 'mp3',
  'audio/x-mpeg': 'mp3',
  'audio/x-mp3': 'mp3',
  'audio/x-m4a': 'm4a',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-flac': 'flac',
  'audio/x-aac': 'aac',
  'video/x-m4v': 'm4v'
};
for (const [ext, mime] of Object.entries(MIME_BY_EXT)) {
  if (!EXT_BY_MIME[mime]) EXT_BY_MIME[mime] = ext;
}

export function extensionForMime(contentType) {
  const cleaned = typeof contentType === 'string'
    ? contentType.split(';', 1)[0].trim().toLowerCase()
    : '';
  return EXT_BY_MIME[cleaned] || '';
}

export function resolveFormFileMeta({ rt, originalName, contentType, format } = {}) {
  const cleanedMime = typeof contentType === 'string'
    ? contentType.split(';', 1)[0].trim().toLowerCase()
    : '';
  const nameExt = fileExtension(originalName);
  const mimeExt = extensionForMime(cleanedMime);
  const kind = FILE_TYPES.includes(rt)
    ? rt
    : nameExt
      ? fileKind(originalName)
      : (cleanedMime.startsWith('audio/') || cleanedMime.startsWith('video/') || MEDIA_EXT.has(mimeExt) ? 'video' : 'raw');
  const resolvedFormat = String(format || nameExt || (kind === 'video' ? mimeExt : '') || '');
  return { rt: kind, format: resolvedFormat };
}

export const uploadFolder = (formId, uid) => `aurora/forms/${formId}/${uid}`;

export function parseFormImageId(value) {
  if (typeof value !== 'string' || value.length > 300) return null;
  const match = IMAGE_ID.exec(value);
  return match ? { formId: match[1], uid: match[2] } : null;
}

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

export function mimeForFilename(name, fallback = 'application/octet-stream') {
  return MIME_BY_EXT[fileExtension(name)] || fallback;
}

export function normaliseGalleryMime(contentType, fileName = '') {
  const cleaned = typeof contentType === 'string'
    ? contentType.split(';', 1)[0].trim().toLowerCase()
    : '';
  if (cleaned === 'image/jpg') return 'image/jpeg';
  if (ALLOWED_GALLERY_MIMES.has(cleaned)) return cleaned;
  const guessed = mimeForFilename(fileName, '');
  if (ALLOWED_GALLERY_MIMES.has(guessed)) return guessed;
  return null;
}

export function normaliseUploadMime(contentType, fileName = '') {
  const cleaned = typeof contentType === 'string'
    ? contentType.split(';', 1)[0].trim().toLowerCase()
    : '';
  if (cleaned === 'application/octet-stream') {
    const guessed = mimeForFilename(fileName, '');
    if (guessed) return guessed;
  }
  if (/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(cleaned)) {
    return cleaned === 'image/jpg' ? 'image/jpeg' : cleaned;
  }
  return mimeForFilename(fileName, 'application/octet-stream');
}

export function galleryVariantKey(publicId, variant) {
  if (!['thumb', 'view'].includes(variant)) throw new Error('Unsupported photo variant');
  if (typeof publicId !== 'string' || !GALLERY_ID_PATTERN.test(publicId)) {
    throw new Error('Invalid gallery object key');
  }
  return `aurora/gallery-variants/${variant}/${publicId}.jpg`;
}

export function formVariantKey(publicId, variant) {
  if (!['thumb', 'view'].includes(variant)) throw new Error('Unsupported photo variant');
  if (typeof publicId !== 'string' || !parseFormImageId(publicId)) {
    throw new Error('Invalid form image key');
  }
  return `aurora/forms-variants/${variant}/${publicId}.jpg`;
}

export function isJpegBuffer(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 4
    && buffer[0] === 0xff
    && buffer[1] === 0xd8
    && buffer[2] === 0xff;
}

export function safeDispositionFilename(name, fallback = 'download') {
  const base = String(name || '')
    .split('/')
    .pop()
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9._ -]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 140);
  return base || fallback;
}
