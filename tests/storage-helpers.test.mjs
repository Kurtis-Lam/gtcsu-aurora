import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GALLERY_ID_PATTERN,
  IMAGE_DOC_ID_PATTERN,
  galleryVariantKey,
  formVariantKey,
  normaliseGalleryMime,
  normaliseUploadMime,
  mimeForFilename,
  isJpegBuffer,
  safeDispositionFilename,
  parseFormImageId,
  parseFormFileId,
  storedFileName,
  fileKind,
  typeAllowed,
  extensionForMime,
  resolveFormFileMeta
} from '../api/_lib/storage-helpers.js';

test('galleryVariantKey builds canonical variant paths and rejects invalid inputs', () => {
  const pid = 'aurora/gallery/img_0123456789abcdef0123456789abcdef';
  assert.equal(galleryVariantKey(pid, 'thumb'), `aurora/gallery-variants/thumb/${pid}.jpg`);
  assert.equal(galleryVariantKey(pid, 'view'), `aurora/gallery-variants/view/${pid}.jpg`);
  assert.throws(() => galleryVariantKey(pid, 'original'), /Unsupported photo variant/);
  assert.throws(() => galleryVariantKey('../etc/passwd', 'thumb'), /Invalid gallery object key/);
});

test('formVariantKey builds canonical variant paths and validates form image IDs', () => {
  const pid = 'aurora/forms/9kkitrtvb4l6/OSCJtjDnTof5Tf4FQRq3EL3Peix2/img_dd4bf13c7bab4fcbac92c65f6cade862';
  assert.deepEqual(parseFormImageId(pid), {
    formId: '9kkitrtvb4l6',
    uid: 'OSCJtjDnTof5Tf4FQRq3EL3Peix2'
  });
  assert.equal(formVariantKey(pid, 'thumb'), `aurora/forms-variants/thumb/${pid}.jpg`);
  assert.equal(formVariantKey(pid, 'view'), `aurora/forms-variants/view/${pid}.jpg`);
  assert.throws(() => formVariantKey('aurora/gallery/img_abc', 'thumb'), /Invalid form image key/);
});

test('normaliseGalleryMime accepts jpg/png/webp and falls back to filename extension', () => {
  assert.equal(normaliseGalleryMime('image/jpeg'), 'image/jpeg');
  assert.equal(normaliseGalleryMime('image/jpg; charset=binary'), 'image/jpeg');
  assert.equal(normaliseGalleryMime('image/png'), 'image/png');
  assert.equal(normaliseGalleryMime('image/webp'), 'image/webp');
  assert.equal(normaliseGalleryMime('', 'photo.JPG'), 'image/jpeg');
  assert.equal(normaliseGalleryMime('application/octet-stream', 'shot.webp'), 'image/webp');
  assert.equal(normaliseGalleryMime('application/pdf', 'doc.pdf'), null);
  assert.equal(normaliseGalleryMime('image/svg+xml', 'icon.svg'), null);
});

test('normaliseUploadMime and mimeForFilename resolve media and document types', () => {
  assert.equal(mimeForFilename('song.mp3'), 'audio/mpeg');
  assert.equal(mimeForFilename('clip.mp4'), 'video/mp4');
  assert.equal(mimeForFilename('report.pdf'), 'application/pdf');
  assert.equal(normaliseUploadMime('audio/mpeg', 'song.mp3'), 'audio/mpeg');
  assert.equal(normaliseUploadMime('', 'song.mp3'), 'audio/mpeg');
  assert.equal(normaliseUploadMime('application/octet-stream', 'song.mp3'), 'audio/mpeg');
  assert.equal(normaliseUploadMime('application/octet-stream', 'unknown.xyz'), 'application/octet-stream');
  assert.equal(normaliseUploadMime('not-a-mime', 'unknown.xyz'), 'application/octet-stream');
});

test('extensionForMime and resolveFormFileMeta classify extensionless media uploads', () => {
  assert.equal(extensionForMime('audio/mpeg'), 'mp3');
  assert.equal(extensionForMime('audio/mp3; charset=binary'), 'mp3');
  assert.equal(extensionForMime('video/mp4'), 'mp4');
  assert.equal(extensionForMime('application/octet-stream'), '');

  assert.deepEqual(
    resolveFormFileMeta({ originalName: 's201131_10C_DanceConMusic', contentType: 'audio/mpeg' }),
    { rt: 'video', format: 'mp3' }
  );
  assert.deepEqual(
    resolveFormFileMeta({ originalName: 's201131_clip', contentType: 'video/mp4' }),
    { rt: 'video', format: 'mp4' }
  );
  assert.deepEqual(
    resolveFormFileMeta({ originalName: 's201131_essay.pdf', contentType: 'application/pdf' }),
    { rt: 'raw', format: 'pdf' }
  );
  assert.deepEqual(
    resolveFormFileMeta({ rt: 'video', originalName: 's201131_track', contentType: 'application/octet-stream', format: 'mp3' }),
    { rt: 'video', format: 'mp3' }
  );
  assert.deepEqual(
    resolveFormFileMeta({ originalName: 's201131_unknown', contentType: 'application/octet-stream' }),
    { rt: 'raw', format: '' }
  );
});

test('isJpegBuffer detects JPEG magic header accurately', () => {
  assert.equal(isJpegBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), true);
  assert.equal(isJpegBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47])), false);
  assert.equal(isJpegBuffer(Buffer.from([0xff, 0xd8])), false);
  assert.equal(isJpegBuffer('not a buffer'), false);
});

test('safeDispositionFilename strips unsafe characters and path segments', () => {
  assert.equal(safeDispositionFilename('dir/my "file"\r\n.mp3'), 'my _file___.mp3');
  assert.equal(safeDispositionFilename('   ... '), 'download');
  assert.equal(safeDispositionFilename('AUD-20260926-WA0007.mp3'), 'AUD-20260926-WA0007.mp3');
});

test('form file ID parsing, kind detection, and stored filename rules match existing schema', () => {
  const fid = 'aurora/forms/9kkitrtvb4l6/OSCJtjDnTof5Tf4FQRq3EL3Peix2/file_d3f6c47fd0684ddf96cfebe5cba7b573/s201131_AUD-20260926-WA0007';
  assert.deepEqual(parseFormFileId(fid), {
    formId: '9kkitrtvb4l6',
    uid: 'OSCJtjDnTof5Tf4FQRq3EL3Peix2'
  });
  assert.equal(fileKind('track.mp3'), 'video');
  assert.equal(fileKind('slides.pdf'), 'raw');
  assert.equal(storedFileName('AUD-20260926-WA0007.mp3', 'video', 's201131@gtcollege.edu.hk'), 's201131_AUD-20260926-WA0007');
  assert.equal(storedFileName('essay.pdf', 'raw', 's201131@gtcollege.edu.hk'), 's201131_essay.pdf');
  assert.equal(typeAllowed({ allowedTypes: ['mp3', 'pdf'] }, 'track.MP3'), true);
  assert.equal(typeAllowed({ allowedTypes: ['mp3', 'pdf'] }, 'track.exe'), false);
  assert.equal(GALLERY_ID_PATTERN.test('aurora/gallery/img_abc123'), true);
  assert.equal(IMAGE_DOC_ID_PATTERN.test('abc_123-XYZ'), true);
});
