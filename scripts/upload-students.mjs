// Imports the student roster into Firestore (collection: studentRoster) so the
// admin "Student Lookup" panel can search it. Admins can read the roster; no one
// else can, and it is never shipped as a static file.
//
// Usage:
//   node scripts/upload-students.mjs <roster.csv>
//
// The CSV is the sheet exported from Excel ("Save as CSV UTF-8" is safest).
// Required header row (any order; names must match):
//   Class, Class No., Name (Chinese), Name (English), Nickname, Gender,
//   Student ID, Class Teacher(s), Classroom
// Optional column: Email (the student's school account, e.g. name@gtcollege.edu.hk).
// With it, admin logs can show the student's name for that account. Without it,
// a school address whose part before @ is the Student ID still matches.
//
// The import REPLACES the whole roster: students missing from the CSV are deleted.
// Uses credentials/service-account.json, like the other scripts in this folder.

import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const COLLECTION = 'studentRoster';
const BATCH_SIZE = 400;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// Roster field -> CSV header
const OPTIONAL_COLUMNS = { email: 'Email' };

const COLUMNS = {
  classCode: 'Class',
  classNo: 'Class No.',
  nameZh: 'Name (Chinese)',
  nameEn: 'Name (English)',
  nickname: 'Nickname',
  gender: 'Gender',
  studentId: 'Student ID',
  teachers: 'Class Teacher(s)',
  classroom: 'Classroom'
};

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write('Usage: node scripts/upload-students.mjs <roster.csv>\n');
  process.exit(2);
}

// Small RFC 4180 CSV parser (handles quoted fields, "" escapes, CRLF, BOM).
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else { quoted = false; }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

const file = process.argv[2];
if (!file || !existsSync(file)) usage('Give the path to the roster CSV.');

const [header, ...body] = parseCsv(readFileSync(file, 'utf8'));
if (!header) usage('The CSV is empty.');

const headerIndex = {};
for (const [field, label] of Object.entries(COLUMNS)) {
  const index = header.findIndex((h) => h.trim().toLowerCase() === label.toLowerCase());
  if (index === -1) usage(`Missing column "${label}" in the CSV header.`);
  headerIndex[field] = index;
}
for (const [field, label] of Object.entries(OPTIONAL_COLUMNS)) {
  headerIndex[field] = header.findIndex((h) => h.trim().toLowerCase() === label.toLowerCase());
}

const students = new Map();
body.forEach((cells, line) => {
  const get = (field) => String(cells[headerIndex[field]] ?? '').trim();
  const studentId = get('studentId');
  const where = `row ${line + 2}`;
  if (!ID_PATTERN.test(studentId)) {
    usage(`${where}: invalid Student ID "${studentId}".`);
  }
  if (students.has(studentId)) {
    usage(`${where}: Student ID ${studentId} appears more than once.`);
  }
  const email = headerIndex.email === -1 ? '' : get('email').toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    usage(`${where}: invalid Email "${email}".`);
  }
  students.set(studentId, {
    studentId,
    email,
    classCode: get('classCode'),
    classNo: get('classNo'),
    nameZh: get('nameZh'),
    nameEn: get('nameEn'),
    nickname: get('nickname'),
    gender: get('gender'),
    teachers: get('teachers'),
    classroom: get('classroom'),
    updatedAt: new Date()
  });
});

if (students.size === 0) usage('No student rows found.');

try {
  const serviceAccountPath = path.join(process.cwd(), 'credentials/service-account.json');
  const app = getApps()[0] ?? initializeApp({ credential: cert(serviceAccountPath) });
  const db = getFirestore(app);
  const collection = db.collection(COLLECTION);

  // Write every current student.
  const ids = [...students.keys()];
  for (let start = 0; start < ids.length; start += BATCH_SIZE) {
    const batch = db.batch();
    for (const id of ids.slice(start, start + BATCH_SIZE)) {
      batch.set(collection.doc(id), students.get(id));
    }
    await batch.commit();
  }

  // Remove students who are no longer in the CSV.
  const existing = await collection.select().get();
  const stale = existing.docs.map((d) => d.id).filter((id) => !students.has(id));
  for (let start = 0; start < stale.length; start += BATCH_SIZE) {
    const batch = db.batch();
    for (const id of stale.slice(start, start + BATCH_SIZE)) batch.delete(collection.doc(id));
    await batch.commit();
  }

  process.stdout.write(`Imported ${ids.length} students. Removed ${stale.length} who are no longer listed.\n`);
} catch (error) {
  process.stderr.write(`Import failed: ${error.message || error}\n`);
  process.exit(2);
}