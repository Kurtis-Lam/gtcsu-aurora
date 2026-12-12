// Shared student roster for the admin console. The roster lives in Firestore
// (studentRoster) and is readable by admins only, so it is never shipped to the
// public site. Every admin table that shows a student name reads from here.
import { collection, getDocs } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';
import { db } from './firebase-config.js';

const SCHOOL_DOMAIN = 'gtcollege.edu.hk';
const ROSTER_CACHE_KEY = 'aurora_admin_roster_v2';
const OLD_ROSTER_CACHE_KEYS = ['aurora_admin_roster_v1'];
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
  try {
    window.sessionStorage.removeItem(ROSTER_CACHE_KEY);
    OLD_ROSTER_CACHE_KEYS.forEach((key) => window.sessionStorage.removeItem(key));
  } catch {}
}

let students = null;
let byEmail = new Map();
let byId = new Map();
let classCodes = [];
let pending = null;
let failed = false;
const listeners = new Set();

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const normalise = (text) => String(text ?? '').normalize('NFKC').toLowerCase().trim();
const compact = (text) => normalise(text).replace(/[\s\-_.,;/()'"]+/g, '');
const stripZeros = (text) => String(text ?? '').trim().replace(/^0+(?=\d)/, '');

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
    student.email,
    compact(student.nameEn),
    compact(student.nickname),
    compact(student.teachers),
    student.email.split('@')[0]
  ].join(' '));
  return student;
}

function buildIndex(list) {
  byEmail = new Map();
  byId = new Map();
  const codes = new Set();
  for (const student of list) {
    byId.set(student.studentId, student);
    if (student.email) byEmail.set(student.email, student);
    const code = compact(student.classCode);
    if (code) codes.add(code);
  }
  classCodes = [...codes].sort((a, b) => b.length - a.length);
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

const CLASS_SEPARATORS = /^[-_./#]+/;

// Reads one typed word as a class reference: "11a", "11a23", "11A-12". Returns the
// class code and whatever number follows it, or null when it is not a class.
function readClassToken(token) {
  for (const code of classCodes) {
    if (!token.startsWith(code)) continue;
    const rest = token.slice(code.length).replace(CLASS_SEPARATORS, '');
    if (rest === '' || /^\d{1,3}$/.test(rest)) return { code, rest };
  }
  const match = /^(\d{1,2}[a-z])(?:[-_./#]*(\d{1,3}))?$/.exec(token);
  return match ? { code: match[1], rest: match[2] || '' } : null;
}

// Turns what the admin typed into clauses that must ALL match. A class code with a
// class number ("11a 23", "11a23", "11A-12") is one clause, so the number only
// matches that class's number and not a student ID that happens to contain it.
export function parseStudentQuery(term) {
  const words = normalise(term).split(/[\s,;\uFF0C\u3001]+/).filter(Boolean);
  const clauses = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const found = readClassToken(word);
    if (found) {
      let number = found.rest;
      if (!number && /^\d{1,3}$/.test(words[i + 1] || '')) {
        i += 1;
        number = words[i];
      }
      clauses.push({ type: 'class', code: found.code, number, raw: `${found.code}${number}` });
      continue;
    }
    const idMatch = /^s(\d+)$/.exec(word);
    clauses.push({ type: 'text', token: word, idDigits: idMatch ? idMatch[1] : '' });
  }
  return clauses;
}

function studentHasClass(student, clause) {
  if (compact(student.classCode) !== clause.code) return false;
  return !clause.number || stripZeros(student.classNo) === stripZeros(clause.number);
}

function studentHasText(student, clause) {
  if (student._search.includes(clause.token)) return true;
  // "s232080" finds student ID 232080 even when the roster stores it without the s.
  return Boolean(clause.idDigits) && normalise(student.studentId).includes(clause.idDigits);
}

function studentSatisfies(student, clause) {
  return clause.type === 'class' ? studentHasClass(student, clause) : studentHasText(student, clause);
}

// Builds a test for one roster entry. Student ID (with or without "s"), class and
// class number, nickname, teacher and name (English or Chinese) all work together.
export function studentMatcher(term) {
  const clauses = parseStudentQuery(term);
  return (student) => clauses.every((clause) => studentSatisfies(student, clause));
}

// Builds a search test for log rows. Every typed clause must match the row text or
// ONE roster entry of a linked account, so "jasper 11a 23" cannot be satisfied by
// two different students. Random record IDs only match longer words.
export function studentSearch(term) {
  const clauses = parseStudentQuery(term);
  return (emails = [], fields = [], ids = []) => {
    if (!clauses.length) return true;
    const list = Array.isArray(emails) ? emails : [emails];
    const rowText = normalise([...fields, ...list].join(' '));
    const compactText = compact(rowText);
    const idText = normalise(ids.join(' '));
    const linked = [...new Set(list.map((email) => studentForEmail(email)).filter(Boolean))];
    const candidates = linked.length ? linked : [null];
    const rowHas = (clause) => {
      if (clause.type === 'class') return compactText.includes(clause.raw);
      return rowText.includes(clause.token) || (clause.token.length >= 6 && idText.includes(clause.token));
    };
    return candidates.some((student) => clauses.every((clause) => (student && studentSatisfies(student, clause)) || rowHas(clause)));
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
  classCodes = [];
  failed = false;
  notify();
}