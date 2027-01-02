import listPhotos from './_lib/handlers/list-photos.js';
import signUpload from './_lib/handlers/sign-upload.js';
import deletePhoto from './_lib/handlers/delete-photo.js';
import photoDownload from './_lib/handlers/photo-download.js';
import photoImage from './_lib/handlers/photo-image.js';

export const config = { maxDuration: 300 };

const handlers = Object.assign(Object.create(null), {
  'list-photos': listPhotos,
  'sign-upload': signUpload,
  'delete-photo': deletePhoto,
  'photo-download': photoDownload,
  'photo-image': photoImage
});

export default async function handler(req, res) {
  const selected = Array.isArray(req.query?.handler)
    ? req.query.handler[0]
    : req.query?.handler;
  const routeHandler = typeof selected === 'string' && Object.hasOwn(handlers, selected)
    ? handlers[selected]
    : null;

  if (!routeHandler) {
    return res.status(404).json({ error: 'Unknown photo API route.' });
  }

  return routeHandler(req, res);
}
