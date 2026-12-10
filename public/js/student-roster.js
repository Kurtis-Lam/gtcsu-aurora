// Shared student roster for the admin console. The roster lives in Firestore
// (studentRoster) and is readable by admins only, so it is never shipped to the
// public site. Every admin table that shows a student name reads from here.
import { collection, getDocs } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { db } from './firebase-config.js';

const SCHOOL_DOMAIN = 'gtcollege.edu.hk';
const ROSTER_CACHE_KEY = 'aurora_admin_roster_v1';
const ROSTER_CACHE_MS = 6 * 60 * 60 * 1000;

function readRosterCache() {
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(ROSTER_CACHE_KEY) || 'null');
    if (!parsed || !Array.isArray(parsed.list) || Date.now() - Number(parsed.savedAt) >= ROSTER_CACHE_MS) return null;
    return parsed.list;
  } catch {
    return null;
  }
}

function writeRosterCache(list) {
  try {
    window.sessionStorage.setItem(ROSTER_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), list }));
  } catch {}
}

function clearRosterCache() {
  try { window.sessionStorage.removeItem(ROSTER_CACHE_KEY); } catch {}
}

let students = null;
let byEmail = new Map();
let byId = new Map();
let pending = null;
let failed = false;
const listeners = new Set();

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const normalise = (text) => String(text ?? '').normalize('NFKC').toLowerCase().trim();

function classSort(a, b) {
  return a.classCode.localeCompare(b.classCode, undefined, { numeric: true })
    || a.classNo.localeCompare(b.classNo, undefined, { numeric: true })
    || a.studentId.localeCompare(b.studentId, undefined, { numeric: true });
}

export function toStudent(id, data) {
  const student = {
    studentId: String(data.studentId ?? id),
    classCode: String(data.classCode ?? ''),
    classNo: String(data.classNo ?? ''),
    nameZh: String(data.nameZh ?? ''),
    nameEn: String(data.nameEn ?? ''),
    nickname: String(data.nickname ?? ''),
    gender: String(data.gender ?? ''),
    teachers: String(data.teachers ?? ''),
    classroom: String(data.classroom ?? ''),
    email: normalise(data.email ?? '')
  };
  student._search = normalise([
    student.studentId,
    student.nameEn,
    student.nameZh,
    student.nickname,
    student.classCode,
    `${student.classCode}${student.classNo}`,
    `${student.classCode} ${student.classNo}`,
    student.teachers,
    student.classroom,
    student.email
  ].join(' '));
  return student;
}

function buildIndex(list) {
  byEmail = new Map();
  byId = new Map();
  for (const student of list) {
    byId.set(student.studentId, student);
    if (student.email) byEmail.set(student.email, student);
  }
}

function notify() {
  for (const listener of listeners) {
    try { listener(); } catch (error) { console.error('Student roster listener failed:', error); }
  }
}

export function onStudentRosterChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getStudents() {
  return students;
}

export function isStudentRosterFailed() {
  return failed;
}

// Finds the student for a school account. Uses the Email column when it is set;
// otherwise a school address whose part before @ is a student ID also matches.
export function studentForEmail(email) {
  if (!students || !email) return null;
  const key = normalise(email);
  if (byEmail.has(key)) return byEmail.get(key);
  const at = key.lastIndexOf('@');
  if (at > 0 && key.slice(at + 1) === SCHOOL_DOMAIN) return byId.get(key.slice(0, at)) || null;
  return null;
}

// Plain text such as "CHAK Yu To (201095)" for compact places like the preview list.
export function studentLabelText(email) {
  const student = studentForEmail(email);
  if (!student) return '';
  return `${student.nameEn || student.nameZh} (${student.studentId})`;
}

// Builds a search test for log rows. Every word typed must match the row text or
// the roster entry of a linked account. Random record IDs only match longer words.
export function studentSearch(term) {
  const tokens = normalise(term).split(/\s+/).filter(Boolean);
  return (emails, fields = [], ids = []) => {
    if (!tokens.length) return true;
    const text = normalise([...fields, ...emails, ...emails.map((email) => studentForEmail(email)?._search)].join(' '));
    const idText = normalise(ids.join(' '));
    return tokens.every((token) => text.includes(token) || (token.length >= 6 && idText.includes(token)));
  };
}

// Table cell content: English name, then ID and Chinese name underneath.
export function studentNameHtml(email) {
  if (!email) return '<span class="stu-muted">—</span>';
  if (failed) return '<span class="stu-muted">Roster unavailable</span>';
  if (!students) return '<span class="stu-muted">Loading…</span>';
  const student = studentForEmail(email);
  if (!student) return '<span class="stu-muted">Not in roster</span>';
  const classLabel = [student.classCode, student.classNo].filter(Boolean).join('-');
  const second = [classLabel, student.studentId, student.nameZh].filter(Boolean).join(' · ');
  return `<div class="stu-name">${esc(student.nameEn || student.nameZh)}</div><div class="stu-sub">${esc(second)}</div>`;
}

export function loadStudentRoster({ force = false } = {}) {
  if (students && !force) return Promise.resolve(students);
  if (pending) return pending;
  if (!force) {
    const cached = readRosterCache();
    if (cached) {
      students = cached;
      buildIndex(cached);
      failed = false;
      notify();
      return Promise.resolve(cached);
    }
  }
  pending = getDocs(collection(db, 'studentRoster'))
    .then((snapshot) => {
      const list = snapshot.docs.map((item) => toStudent(item.id, item.data())).sort(classSort);
      students = list;
      buildIndex(list);
      writeRosterCache(list);
      failed = false;
      notify();
      return list;
    })
    .catch((error) => {
      console.error('Could not load the student roster:', error);
      failed = true;
      notify();
      throw error;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

// Drops the roster from memory, for example on sign-out.
export function forgetStudentRosterCache() {
  clearRosterCache();
}

export function clearStudentRoster() {
  students = null;
  byEmail = new Map();
  byId = new Map();
  failed = false;
  notify();
}