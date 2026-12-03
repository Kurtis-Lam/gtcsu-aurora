import { verifyRequestAppCheck } from './_lib/app-check.js';
import { guard, body, bearerToken } from './_lib/http.js';
import { verifiedAdmin } from './_lib/auth.js';
import { getServices } from './_lib/firebase.js';
import { cloudinaryClient, GALLERY_ID_PATTERN, IMAGE_DOC_ID_PATTERN, invalidateGalleryIndex } from './_lib/photos.js';
import { RATE_LIMITS, takeRateLimit } from './_lib/ratelimit.js';
import { FieldValue } from 'firebase-admin/firestore';

export default async function handler(req, res) {
  if (!guard(req, res, 'POST')) return;
  if (!(await verifyRequestAppCheck(req, res))) return;

  try {
    const admin = await verifiedAdmin(bearerToken(req));
    if (!admin) return res.status(403).json({ error: 'Admins only.' });

    const { imageId } = body(req);
    if (typeof imageId !== 'string' || !IMAGE_DOC_ID_PATTERN.test(imageId)) {
      return res.status(400).json({ error: 'Invalid photo ID.' });
    }

    const { db } = getServices();
    const quota = await takeRateLimit(db, RATE_LIMITS.deletePhoto, String(admin.uid));
    if (!quota.allowed) {
      res.setHeader('Retry-After', String(quota.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many photo deletion requests.' });
    }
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
    batch.delete(imageRef);
    batch.delete(db.collection('photoDerivativeCache').doc(`${imageId}_thumb`));
    batch.delete(db.collection('photoDerivativeCache').doc(`${imageId}_view`));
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
    await batch.commit();
    await invalidateGalleryIndex(db);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('delete-photo error:', err.message);
    return res.status(500).json({ error: 'Could not delete photo.' });
  }
}