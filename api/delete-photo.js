import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, body, bearerToken } from './_lib/http.js';
import { verifiedAdmin, hasPerm } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { cloudinaryClient, GALLERY_ID_PATTERN, IMAGE_DOC_ID_PATTERN, removeFromGalleryIndex } from './_lib/cloudinary-gallery.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';
import { FieldValue } from 'firebase-admin/firestore';

const MAX_BULK_DELETE = 100;

function queuePhotoDeletion(db, batch, admin, imageId, image) {
  batch.delete(db.collection('galleryImages').doc(imageId));
  batch.delete(db.collection('photoDerivativeCache').doc(`${imageId}_thumb`));
  batch.delete(db.collection('photoDerivativeCache').doc(`${imageId}_view`));
  // Replaced or removed folder thumbnails are covered by the folder.thumbnail entry.
  if (image.thumbnailOnly === true) return;
  // Audit trail: written by the server in the same commit as the deletion, so a
  // photo can never be removed without a record of which admin removed it.
  batch.set(db.collection('photoAdminLogs').doc(), {
    action: 'photo.delete',
    actorUid: String(admin.uid),
    actorEmail: String(admin.email || ''),
    actorName: String(admin.name || '').slice(0, 200),
    createdAt: FieldValue.serverTimestamp(),
    target: String(image.title || image.name || imageId).slice(0, 500),
    details: {
      imageId,
      fileName: String(image.name || '').slice(0, 300),
      folderPath: String(image.folderPath || '').slice(0, 500),
      folderId: String(image.folderId || '')
    }
  });
}

const storedPublicId = (image) =>
  (typeof image.publicId === 'string' && GALLERY_ID_PATTERN.test(image.publicId) ? image.publicId : null);

async function deleteMany(db, res, admin, imageIds) {
  const snapshots = await db.getAll(...imageIds.map((id) => db.collection('galleryImages').doc(id)));
  const found = snapshots.filter((snapshot) => snapshot.exists)
    .map((snapshot) => ({ id: snapshot.id, image: snapshot.data() || {} }));
  const publicIds = found.map(({ image }) => storedPublicId(image)).filter(Boolean);

  let outcome = {};
  if (publicIds.length) {
    const result = await cloudinaryClient.api.delete_resources(publicIds, {
      type: 'authenticated',
      resource_type: 'image',
      invalidate: true
    });
    outcome = result?.deleted || {};
  }

  const failed = [];
  const batch = db.batch();
  const removed = [];
  for (const { id, image } of found) {
    const publicId = storedPublicId(image);
    if (publicId && !['deleted', 'not_found'].includes(outcome[publicId])) {
      failed.push(id);
      continue;
    }
    queuePhotoDeletion(db, batch, admin, id, image);
    removed.push(id);
  }
  if (removed.length) {
    await batch.commit();
    await removeFromGalleryIndex(db, removed);
  }
  return res.status(200).json({ ok: true, failed });
}

export default async function handler(req, res) {
  if (!guard(req, res, 'POST')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  try {
    const admin = await verifiedAdmin(bearerToken(req));
    if (!admin) return res.status(403).json({ error: 'Admins only.' });
    if (!hasPerm(admin, 'photos.delete')) return res.status(403).json({ error: 'You do not have permission to delete photos.' });

    const { imageId, imageIds } = body(req);
    const bulk = imageIds !== undefined;
    const ids = bulk ? imageIds : [imageId];
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BULK_DELETE
      || !ids.every((id) => typeof id === 'string' && IMAGE_DOC_ID_PATTERN.test(id))) {
      return res.status(400).json({ error: 'Invalid photo ID.' });
    }

    const { db } = getServices();
    const quota = await takeRateLimit(db, RATE_LIMITS.deletePhoto, String(admin.uid));
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many photo deletion requests.' });
    }
    if (bulk) return await deleteMany(db, res, admin, [...new Set(ids)]);

    const imageRef = db.collection('galleryImages').doc(imageId);
    const snapshot = await imageRef.get();
    if (!snapshot.exists) return res.status(404).json({ error: 'Photo not found.' });
    const image = snapshot.data() || {};

    if (typeof image.publicId === 'string' && GALLERY_ID_PATTERN.test(image.publicId)) {
      const result = await cloudinaryClient.uploader.destroy(image.publicId, {
        type: 'authenticated',
        resource_type: 'image',
        invalidate: true
      });
      if (!['ok', 'not found'].includes(result?.result)) {
        return res.status(502).json({ error: 'The photo provider could not delete this file.' });
      }
    }

    const batch = db.batch();
    queuePhotoDeletion(db, batch, admin, imageId, image);
    await batch.commit();
    await removeFromGalleryIndex(db, [imageId]);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('delete-photo error:', err.message);
    return res.status(500).json({ error: 'Could not delete photo.' });
  }
}