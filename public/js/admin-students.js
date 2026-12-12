// Admin "Student Lookup" panel. Uses the shared roster in student-roster.js.
import { getStudents, loadStudentRoster, onStudentRosterChange, isStudentRosterFailed, studentMatcher } from './student-roster.js';

const MAX_RESULTS = 200;

let loading = false;
let loadError = '';
let wired = false;

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

function rowHtml(s) {
  return `<tr>
    <td><strong>${esc(s.studentId)}</strong></td>
    <td>${esc(s.nameEn)}<div class="stu-sub">${esc(s.nameZh)}</div></td>
    <td>${esc(s.nickname)}</td>
    <td>${esc(s.classCode)}${s.classNo ? ` · ${esc(s.classNo)}` : ''}</td>
    <td>${esc(s.gender)}</td>
    <td>${esc(s.teachers)}</td>
    <td>${esc(s.classroom)}</td>
  </tr>`;
}

function render() {
  const body = $('stu-body');
  const count = $('stu-count');
  if (!body || !count) return;
  const students = getStudents();

  if (loading && !students) {
    count.textContent = '';
    body.innerHTML = '<tr><td colspan="7" class="empty-cell">Loading students…</td></tr>';
    return;
  }
  if (loadError || (isStudentRosterFailed() && !students)) {
    count.textContent = '';
    body.innerHTML = `<tr><td colspan="7" class="empty-cell">${esc(loadError || 'Could not load the student roster. Try Refresh.')}</td></tr>`;
    return;
  }
  if (!students) {
    count.textContent = '';
    body.innerHTML = '<tr><td colspan="7" class="empty-cell">No students yet. Run scripts/upload-students.mjs to import the roster.</td></tr>';
    return;
  }

  const term = $('stu-search').value;
  if (!term.trim()) {
    count.textContent = `${students.length.toLocaleString()} students in the roster.`;
    body.innerHTML = '<tr><td colspan="7" class="empty-cell">Type a student ID (232080 or s232080), class and number (11a 23), nickname, teacher or name.</td></tr>';
    return;
  }

  const matches = studentMatcher(term);
  const hits = students.filter(matches);
  if (!hits.length) {
    count.textContent = '0 results.';
    body.innerHTML = '<tr><td colspan="7" class="empty-cell">No student matches that search.</td></tr>';
    return;
  }

  const shown = hits.slice(0, MAX_RESULTS);
  count.textContent = `${hits.length.toLocaleString()} result${hits.length === 1 ? '' : 's'}`
    + (hits.length > MAX_RESULTS ? `. Showing the first ${MAX_RESULTS}; narrow the search to see more.` : '.');
  body.innerHTML = shown.map(rowHtml).join('');
}

async function refresh(force) {
  loadError = '';
  loading = true;
  render();
  try {
    await loadStudentRoster({ force });
  } catch (error) {
    loadError = error?.code === 'permission-denied'
      ? 'Your account is not allowed to read the student roster.'
      : 'Could not load the student roster. Try Refresh.';
  } finally {
    loading = false;
    render();
  }
}

function wire() {
  if (wired) return;
  wired = true;
  let timer = null;
  $('stu-search').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(render, 120);
  });
  $('stu-search').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.target.value = '';
      render();
    }
  });
  $('stu-refresh-btn').addEventListener('click', () => refresh(true));
  onStudentRosterChange(render);
}

// Called each time the Student Lookup tab opens.
export function initAdminStudents() {
  wire();
  if (!getStudents()) refresh(false);
  else render();
  $('stu-search').focus({ preventScroll: true });
}