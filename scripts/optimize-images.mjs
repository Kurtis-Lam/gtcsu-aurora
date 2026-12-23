#!/usr/bin/env node
/**
 * Losslessly / high-quality optimize static images in public/assets using sharp.
 * Usage:
 *   node scripts/optimize-images.mjs          # optimize in place if smaller
 *   node scripts/optimize-images.mjs --check  # report potential savings without writing
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const ASSETS_DIR = path.resolve('public/assets');
const CHECK_ONLY = process.argv.includes('--check');
const EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

async function optimizeFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (!EXTS.has(ext)) return null;

  const original = await fs.readFile(filePath);
  const pipeline = sharp(original, { failOn: 'none' });
  let optimized;

  if (ext === '.png') {
    optimized = await pipeline.png({ compressionLevel: 9, adaptiveFiltering: true, palette: true, quality: 92 }).toBuffer();
  } else if (ext === '.jpg' || ext === '.jpeg') {
    optimized = await pipeline.jpeg({ quality: 84, mozjpeg: true }).toBuffer();
  } else {
    optimized = await pipeline.webp({ quality: 84 }).toBuffer();
  }

  const saved = original.length - optimized.length;
  if (saved <= 512) return { file: path.basename(filePath), before: original.length, after: original.length, saved: 0 };

  if (!CHECK_ONLY) await fs.writeFile(filePath, optimized);
  return { file: path.basename(filePath), before: original.length, after: optimized.length, saved };
}

const entries = await fs.readdir(ASSETS_DIR);
let totalSaved = 0;

for (const name of entries.sort()) {
  const res = await optimizeFile(path.join(ASSETS_DIR, name));
  if (!res) continue;
  totalSaved += res.saved;
  const pct = res.before ? ((res.saved / res.before) * 100).toFixed(1) : '0.0';
  const verb = res.saved > 0 ? (CHECK_ONLY ? 'can save' : 'saved') : 'already optimal';
  console.log(`${res.file}: ${(res.before / 1024).toFixed(1)} KB -> ${(res.after / 1024).toFixed(1)} KB (${verb}${res.saved > 0 ? ` ${pct}%` : ''})`);
}

console.log(`Total ${CHECK_ONLY ? 'potential ' : ''}savings: ${(totalSaved / 1024).toFixed(1)} KB`);
