#!/usr/bin/env node
// VERSION.txt is the only place the version is edited. Everything else is
// generated from it:
//
//   node scripts/version.js sync
//     Copies VERSION.txt into APP_VERSION in public/js/info.js and into the
//     "Current version" line of README.md and README.zh-HK.md. LAST_UPDATED is
//     stamped only when the version in info.js actually changes.
//     GitHub Actions runs this on every push to main
//     (see .github/workflows/release.yml).
//
//   npm run bump patch|minor|major|<x.y.z>
//     Writes the next version to VERSION.txt, then runs sync.
//     Add --no-sync to only write VERSION.txt and let the workflow do the rest.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_FILE = resolve(root, 'VERSION.txt');
const INFO = resolve(root, 'public/js/info.js');
const READMES = [
  [resolve(root, 'README.md'), /(\*\*Current version: v)[\d.]+(\*\*)/],
  [resolve(root, 'README.zh-HK.md'), /(\*\*目前版本：v)[\d.]+(\*\*)/],
];

const VERSION_RE = /(export const APP_VERSION = ')([^']*)(')/;
const UPDATED_RE = /(export const LAST_UPDATED = ')([^']*)(')/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

// Hong Kong has no DST, so it is always UTC+8. Shift the clock and print it as +08:00.
function nowHongKong() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19) + '+08:00';
}

function readVersionFile() {
  if (!existsSync(VERSION_FILE)) throw new Error(`Not found: ${VERSION_FILE}`);
  const value = readFileSync(VERSION_FILE, 'utf8').trim().replace(/^v/, '');
  if (!SEMVER_RE.test(value)) throw new Error(`VERSION.txt must contain x.y.z, found "${value}"`);
  return value;
}

function nextVersion(current, arg) {
  const explicit = String(arg).replace(/^v/, '');
  if (SEMVER_RE.test(explicit)) return explicit;

  let [major, minor, patch] = current.split('.').map(Number);
  if (arg === 'major') { major++; minor = 0; patch = 0; }
  else if (arg === 'minor') { minor++; patch = 0; }
  else if (arg === 'patch') { patch++; }
  else throw new Error('Use: patch | minor | major | <x.y.z>');
  return `${major}.${minor}.${patch}`;
}

function sync() {
  const version = readVersionFile();
  if (!existsSync(INFO)) throw new Error(`Not found: ${INFO}`);

  let src = readFileSync(INFO, 'utf8');
  if (!VERSION_RE.test(src) || !UPDATED_RE.test(src)) {
    throw new Error('Could not find APP_VERSION / LAST_UPDATED in public/js/info.js');
  }

  const infoVersion = src.match(VERSION_RE)[2];
  let changed = false;
  if (infoVersion !== version) {
    const stamp = nowHongKong();
    src = src
      .replace(VERSION_RE, (_, a, __, c) => a + version + c)
      .replace(UPDATED_RE, (_, a, __, c) => a + stamp + c);
    writeFileSync(INFO, src);
    changed = true;
    console.log(`info.js: ${infoVersion} -> ${version} (updated ${stamp})`);
  }

  for (const [file, re] of READMES) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    const updated = text.replace(re, (_, a, b) => a + version + b);
    if (updated !== text) {
      writeFileSync(file, updated);
      changed = true;
      console.log(`${file.slice(root.length + 1)}: set to ${version}`);
    }
  }

  if (!changed) console.log(`Already in sync at ${version}`);
}

function main() {
  const args = process.argv.slice(2);
  const noSync = args.includes('--no-sync');
  const [cmd, arg] = args.filter(a => a !== '--no-sync');

  if (cmd === 'sync') return sync();

  if (cmd === 'bump' && arg) {
    const current = readVersionFile();
    const next = nextVersion(current, arg);
    writeFileSync(VERSION_FILE, next + '\n');
    console.log(`VERSION.txt: ${current} -> ${next}`);
    if (!noSync) sync();
    return;
  }

  console.error('Usage:\n  npm run sync\n  npm run bump patch|minor|major|<x.y.z> [--no-sync]');
  process.exit(1);
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }