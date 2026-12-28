// Uploads a member profile photo uncompressed to Firebase Storage and prints
// its public download URL for public/aboutus.html.
//
// Usage:
//   node scripts/upload-profiles.mjs <path-to-image> <username>
//
// Uses credentials/service-account.json.

import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';

const [imagePath, username] = process.argv.slice(2);

if (!imagePath || !existsSync(imagePath) || !username || !/^[A-Za-z0-9._-]+$/.test(username)) {
  console.error('Usage: node scripts/upload-profiles.mjs <path-to-image> <username>');
  process.exit(1);
}

const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
};
const ext = path.extname(imagePath).toLowerCase();
const contentType = MIME[ext];
if (!contentType) {
  console.error('Supported formats: .jpg, .jpeg, .png, .webp');
  process.exit(1);
}

const serviceAccountPath = path.join(process.cwd(), 'credentials/service-account.json');
const account = JSON.parse(readFileSync(serviceAccountPath, 'utf8'));
const bucketName = process.env.FIREBASE_STORAGE_BUCKET || `${account.project_id}.firebasestorage.app`;
const app = getApps()[0] ?? initializeApp({ credential: cert(account), storageBucket: bucketName });
const bucket = getStorage(app).bucket(bucketName);

const objectPath = `aurora/profiles/${username}`;
const file = bucket.file(objectPath);

let token = crypto.randomUUID();
try {
  const [meta] = await file.getMetadata();
  if (meta?.metadata?.firebaseStorageDownloadTokens) {
    token = String(meta.metadata.firebaseStorageDownloadTokens).split(',')[0];
  }
} catch {
  // New profile object
}

const buffer = readFileSync(imagePath);
await file.save(buffer, {
  resumable: false,
  contentType,
  metadata: {
    cacheControl: 'public, max-age=31536000',
    metadata: { firebaseStorageDownloadTokens: token }
  }
});

const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucketName)}/o/${encodeURIComponent(objectPath)}?alt=media&token=${encodeURIComponent(token)}`;
console.log('Uploaded:', objectPath);
console.log('URL:', url);
