// Admins panel: list admins, add or edit a limited admin (choose panels and
// permissions) and remove one. Everything goes through /api/list-admins, which
// records each change in the activity log. The "administrator" permission is
// only ever granted with scripts/set-admin-claims.js.
import { PANELS } from './admin-panels.js';

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const fmt = (v) => (v ? new Date(v).toLocaleString('en-HK', { timeZone: 'Asia/Hong_Kong', hour12: false }) : '—');
const panelLabel = (key) => PANELS.find((panel) => panel.key === key)?.label || key;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function initAdminAdmins({ auth, apiBase, apiFetch, toast, confirm, onChanged }) {
    let admins = [];
    let editing = null; // null | 'new' | uid
    let busy = false;
    let wired = false;
    let emails = [];

    async function request(method, payload) {
        const token = await auth.currentUser.getIdToken();
        const response = await apiFetch(`${apiBase}/api/list-admins`, {
            method,
            headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
            body: payload ? JSON.stringify(payload) : undefined
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
        return data;
    }

    function accessList(admin) {
        if (admin.role === 'administrator') return '<li class="adm-grant"><b>Administrator</b>Every panel and action</li>';
        if (admin.legacy || !admin.panels.length) return '<li class="adm-grant"><b>No access</b>Re-grant with the offline script</li>';
        return admin.panels.map((key) => {
            const panel = PANELS.find((item) => item.key === key);
            const granted = (panel?.perms || []).filter((perm) => admin.perms.includes(perm.key)).map((perm) => perm.label);
            return `<li class="adm-grant"><b>${esc(panelLabel(key))}</b>${esc(granted.join(', ') || 'View only')}</li>`;
        }).join('');
    }

    function render() {
        const me = auth.currentUser?.uid;
        $('admins-status').textContent = `${admins.length} admin account${admins.length === 1 ? '' : 's'}`;
        $('admins-list').innerHTML = admins.length ? admins.map((a) => {
            const state = a.disabled ? 'Disabled' : !a.emailVerified ? 'Email not verified' : a.lastSignInAt ? 'Active' : 'Invited';
            const name = a.displayName || a.email || '(no email)';
            let actions = '<span class="adm-sub">Offline script only</span>';
            if (a.uid === me) actions = '<span class="adm-sub">You</span>';
            else if (a.role !== 'administrator') {
                actions = `<button class="nav-btn sm" type="button" data-adm="edit" data-uid="${esc(a.uid)}">Edit access</button>
          <button class="nav-btn nav-btn-danger sm" type="button" data-adm="remove" data-uid="${esc(a.uid)}">Remove</button>`;
            }
            return `<li class="adm-row${a.role === 'administrator' ? ' is-full' : ''}">
        <span class="adm-avatar" aria-hidden="true">${esc([...name][0].toUpperCase())}${String(a.photoURL).startsWith('https://') ? `<img src="${esc(a.photoURL)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>
        <div class="adm-who"><strong>${esc(name)}</strong><span class="adm-sub">${esc(a.email)}</span></div>
        <div class="adm-state${state === 'Active' ? '' : ' warn'}"><b>${state}</b><span class="adm-sub">Last sign-in ${esc(fmt(a.lastSignInAt))}</span></div>
        <div class="adm-actions">${actions}</div>
        <ul class="adm-access">${accessList(a)}</ul>
      </li>`;
        }).join('') : '<li class="adm-empty">No admin accounts found.</li>';
    }

    async function load() {
        wire();
        $('admins-status').textContent = 'Loading…';
        try {
            admins = (await request('GET')).admins || [];
            render();
        } catch (err) {
            console.error('Could not load admins:', err);
            $('admins-status').textContent = `Could not load admins: ${err.message}`;
            $('admins-list').innerHTML = '<li class="adm-empty">Unavailable. Press Refresh to try again.</li>';
        }
    }

    function renderPanelPicker(selected = { panels: [], perms: [] }) {
        $('adm-panels').innerHTML = PANELS.map((panel) => {
            const on = selected.panels.includes(panel.key);
            const perms = panel.perms.map((perm) => `
        <label class="adm-perm"><input type="checkbox" data-perm="${esc(perm.key)}"${on && selected.perms.includes(perm.key) ? ' checked' : ''}${on ? '' : ' disabled'}><span>${esc(perm.label)}</span></label>`).join('');
            return `<div class="adm-panel${on ? ' on' : ''}">
        <label class="adm-panel-head">
          <span class="adm-panel-name"><b>${esc(panel.label)}</b><span class="adm-sub">${esc(panel.desc)}${panel.perms.length ? '' : ' (view only)'}</span></span>
          <input type="checkbox" role="switch" data-panel-box="${esc(panel.key)}"${on ? ' checked' : ''}><span class="adm-switch" aria-hidden="true"></span>
        </label>
        ${perms ? `<div class="adm-perms">${perms}</div>` : ''}
      </div>`;
        }).join('');
    }

    function setStatus(message, isError = false) {
        const status = $('adm-form-status');
        status.textContent = message;
        status.classList.toggle('error', isError);
    }

    function updateSummary() {
        const { panels, perms } = selection();
        setStatus(panels.length ? `${panels.length} panel${panels.length === 1 ? '' : 's'}, ${perms.length} action${perms.length === 1 ? '' : 's'}` : 'No panels selected');
    }

    function setPanel(wrap, on) {
        wrap.classList.toggle('on', on);
        wrap.querySelector('[data-panel-box]').checked = on;
        wrap.querySelectorAll('[data-perm]').forEach((perm) => {
            perm.disabled = !on;
            if (!on) perm.checked = false;
        });
    }

    function setEverything(on) {
        $('adm-panels').querySelectorAll('.adm-panel').forEach((wrap) => {
            setPanel(wrap, on);
            if (on) wrap.querySelectorAll('[data-perm]').forEach((perm) => { perm.checked = true; });
        });
        updateSummary();
    }

    function renderChips() {
        $('adm-chips').innerHTML = emails.map((email, i) => `<span class="adm-chip${EMAIL.test(email) ? '' : ' bad'}">${esc(email)}<button type="button" data-chip="${i}" aria-label="Remove ${esc(email)}">&times;</button></span>`).join('');
        if (editing === 'new') $('adm-save').textContent = emails.length > 1 ? `Add ${emails.length} admins` : 'Add admin';
    }

    function addChips(text) {
        const found = String(text).split(/[\s,;<>]+/).map((part) => part.toLowerCase()).filter((part) => part.includes('@'));
        if (!found.length) return false;
        emails = [...new Set([...emails, ...found])];
        renderChips();
        return true;
    }

    function commitInput() {
        const input = $('adm-email');
        if (addChips(input.value)) input.value = '';
    }

    function openForm(mode, admin) {
        editing = mode === 'new' ? 'new' : admin.uid;
        $('adm-form-title').textContent = mode === 'new' ? 'Add an admin' : `Edit access for ${admin.displayName || admin.email}`;
        emails = [];
        $('adm-email').value = '';
        $('adm-emails').hidden = mode !== 'new';
        $('adm-save').textContent = mode === 'new' ? 'Add admin' : 'Save changes';
        renderChips();
        renderPanelPicker(mode === 'new' ? undefined : admin);
        updateSummary();
        if (!$('adm-dialog').open) $('adm-dialog').showModal();
        $('adm-dialog').querySelector('.adm-dialog-body').scrollTop = 0;
        if (mode === 'new') $('adm-email').focus();
    }

    function closeForm() {
        editing = null;
        if ($('adm-dialog').open) $('adm-dialog').close();
    }

    function selection() {
        const panels = [...$('adm-panels').querySelectorAll('[data-panel-box]:checked')].map((box) => box.dataset.panelBox);
        const perms = [...$('adm-panels').querySelectorAll('[data-perm]:checked')].map((box) => box.dataset.perm);
        return { panels, perms };
    }

    async function save() {
        if (busy || !editing) return;
        const { panels, perms } = selection();
        if (!panels.length) { setStatus('Select at least one panel.', true); return; }
        const isNew = editing === 'new';
        if (isNew) {
            commitInput();
            if ($('adm-email').value.trim() || emails.some((email) => !EMAIL.test(email))) { setStatus('Fix or remove the invalid email.', true); return; }
            if (!emails.length) { setStatus('Add at least one email.', true); return; }
        }
        busy = true;
        $('adm-save').disabled = true;
        setStatus('Saving…');
        try {
            const result = await request('POST', isNew ? { action: 'add', emails, panels, perms } : { action: 'update', uid: editing, panels, perms });
            const failed = result.failed || [];
            const added = result.added || [];
            if (!isNew) toast('Access updated. The admin must sign in again.');
            else if (added.length) toast(added.length === 1 ? `${added[0]} was added as an admin.` : `${added.length} admins were added.`);
            if (failed.length) {
                emails = failed.map((item) => item.email);
                renderChips();
                setStatus(failed.map((item) => `${item.email}: ${item.error}`).join(' '), true);
            } else closeForm();
            await load();
            if (onChanged && (!isNew || added.length)) onChanged();
        } catch (err) {
            setStatus(err.message, true);
        } finally {
            busy = false;
            $('adm-save').disabled = false;
        }
    }

    async function remove(uid) {
        const admin = admins.find((item) => item.uid === uid);
        if (!admin || busy) return;
        const ok = await confirm(`${admin.email} will lose all admin access and be signed out of the API straight away. The removal is recorded in the activity log under your name.`, { title: 'Remove admin?', okText: 'Remove' });
        if (!ok) return;
        busy = true;
        try {
            await request('POST', { action: 'remove', uid });
            toast(`${admin.email} is no longer an admin.`);
            if (editing === uid) closeForm();
            await load();
            if (onChanged) onChanged();
        } catch (err) {
            toast(err.message, true);
        } finally {
            busy = false;
        }
    }

    function wire() {
        if (wired) return;
        wired = true;
        $('admins-refresh-btn').addEventListener('click', load);
        $('admins-list').addEventListener('error', (event) => {
            if (event.target.tagName === 'IMG') event.target.remove();
        }, true);
        $('adm-add-btn').addEventListener('click', () => openForm('new'));
        $('adm-cancel').addEventListener('click', closeForm);
        $('adm-close').addEventListener('click', closeForm);
        $('adm-dialog').addEventListener('close', () => { editing = null; });
        $('adm-dialog').addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
        $('adm-save').addEventListener('click', save);
        $('adm-email').addEventListener('keydown', (event) => {
            if (event.isComposing) return;
            if (['Enter', ',', ';', ' '].includes(event.key)) {
                event.preventDefault();
                commitInput();
            } else if (event.key === 'Backspace' && !event.target.value && emails.length) {
                emails.pop();
                renderChips();
            }
        });
        $('adm-email').addEventListener('paste', (event) => {
            if (addChips(event.clipboardData.getData('text'))) event.preventDefault();
        });
        $('adm-email').addEventListener('blur', commitInput);
        $('adm-emails').addEventListener('click', (event) => {
            const button = event.target.closest('[data-chip]');
            if (button) {
                emails.splice(Number(button.dataset.chip), 1);
                renderChips();
            }
            $('adm-email').focus();
        });
        $('adm-select-all').addEventListener('click', () => setEverything(true));
        $('adm-select-none').addEventListener('click', () => setEverything(false));
        $('adm-panels').addEventListener('change', (event) => {
            const box = event.target.closest('[data-panel-box]');
            if (box) setPanel(box.closest('.adm-panel'), box.checked);
            updateSummary();
        });
        $('admins-list').addEventListener('click', (event) => {
            const button = event.target.closest('[data-adm]');
            if (!button) return;
            const uid = button.dataset.uid;
            if (button.dataset.adm === 'edit') openForm('edit', admins.find((item) => item.uid === uid));
            else remove(uid);
        });
    }

    function reset() {
        admins = [];
        closeForm();
    }

    return { load, reset };
}