// Admins panel: list admins, add or edit a limited admin (choose panels and
// permissions) and remove one. Everything goes through /api/list-admins, which
// records each change in the activity log. The "administrator" permission is
// only ever granted with scripts/set-admin-claims.js.
import { PANELS } from './admin-access.js';

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const fmt = (v) => (v ? new Date(v).toLocaleString('en-HK', { timeZone: 'Asia/Hong_Kong', hour12: false }) : '—');
const panelLabel = (key) => PANELS.find((panel) => panel.key === key)?.label || key;

export function initAdminAdmins({ auth, apiBase, apiFetch, toast, confirm, onChanged }) {
    let admins = [];
    let editing = null; // null | 'new' | uid
    let busy = false;
    let wired = false;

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

    function accessCell(admin) {
        if (admin.role === 'administrator') return '<span class="act-badge create">Administrator</span> <span class="adm-sub">All panels</span>';
        if (admin.legacy || !admin.panels.length) return '<span class="act-badge delete">No access</span> <span class="adm-sub">Re-grant with the offline script</span>';
        const perms = admin.perms.length ? `${admin.perms.length} permission${admin.perms.length === 1 ? '' : 's'}` : 'View only';
        return `<div class="adm-chips">${admin.panels.map((key) => `<span class="adm-chip">${esc(panelLabel(key))}</span>`).join('')}</div><span class="adm-sub">${esc(perms)}</span>`;
    }

    function render() {
        const body = $('admins-table-body');
        const me = auth.currentUser?.uid;
        $('admins-status').textContent = `${admins.length} admin account${admins.length === 1 ? '' : 's'}`;
        body.innerHTML = admins.length ? admins.map((a) => {
            const state = a.disabled ? 'Disabled' : (a.emailVerified ? 'Active' : 'Email not verified (no access)');
            let actions = '<span class="adm-sub">Offline script only</span>';
            if (a.uid === me) actions = '<span class="adm-sub">You</span>';
            else if (a.role !== 'administrator') {
                actions = `<button class="nav-btn sm" type="button" data-adm="edit" data-uid="${esc(a.uid)}">Edit</button>
          <button class="nav-btn nav-btn-danger sm" type="button" data-adm="remove" data-uid="${esc(a.uid)}">Remove</button>`;
            }
            return `<tr>
        <td>${esc(a.email || '(no email)')}${a.uid === me ? ' <strong style="color:var(--aurora-teal);">(you)</strong>' : ''}<div class="adm-sub">${esc(a.displayName || '')}</div></td>
        <td>${accessCell(a)}</td>
        <td>${esc(state)}</td>
        <td>${esc(fmt(a.lastSignInAt))}</td>
        <td class="adm-actions">${actions}</td>
      </tr>`;
        }).join('') : '<tr><td colspan="5" class="empty-cell">No admin accounts found.</td></tr>';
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
            $('admins-table-body').innerHTML = '<tr><td colspan="5" class="empty-cell">Unavailable.</td></tr>';
        }
    }

    function renderPanelPicker(selected = { panels: [], perms: [] }) {
        $('adm-panels').innerHTML = PANELS.map((panel) => {
            const on = selected.panels.includes(panel.key);
            const perms = panel.perms.map((perm) => `
        <label class="adm-perm"><input type="checkbox" data-perm="${esc(perm.key)}"${on && selected.perms.includes(perm.key) ? ' checked' : ''}${on ? '' : ' disabled'}> <span>${esc(perm.label)}</span></label>`).join('');
            return `<div class="adm-panel" data-panel="${esc(panel.key)}">
        <label class="adm-panel-head"><input type="checkbox" data-panel-box="${esc(panel.key)}"${on ? ' checked' : ''}> <b>${esc(panel.label)}</b> <span class="adm-sub">${esc(panel.desc)}${panel.perms.length ? '' : ' · view only'}</span></label>
        ${perms ? `<div class="adm-perms">${perms}</div>` : ''}
      </div>`;
        }).join('');
    }

    function openForm(mode, admin) {
        editing = mode === 'new' ? 'new' : admin.uid;
        $('adm-form-title').textContent = mode === 'new' ? 'Add an admin' : `Edit access for ${admin.email}`;
        $('adm-email').value = mode === 'new' ? '' : admin.email;
        $('adm-email').disabled = mode !== 'new';
        $('adm-save').textContent = mode === 'new' ? 'Add admin' : 'Save changes';
        $('adm-form-status').textContent = '';
        renderPanelPicker(mode === 'new' ? undefined : admin);
        $('adm-form-card').classList.remove('hidden');
        $('adm-form-card').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        if (mode === 'new') $('adm-email').focus();
    }

    function closeForm() {
        editing = null;
        $('adm-form-card').classList.add('hidden');
    }

    function selection() {
        const panels = [...$('adm-panels').querySelectorAll('[data-panel-box]:checked')].map((box) => box.dataset.panelBox);
        const perms = [...$('adm-panels').querySelectorAll('[data-perm]:checked')].map((box) => box.dataset.perm);
        return { panels, perms };
    }

    async function save() {
        if (busy || !editing) return;
        const { panels, perms } = selection();
        const status = $('adm-form-status');
        if (!panels.length) { status.textContent = 'Select at least one panel.'; return; }
        const isNew = editing === 'new';
        const email = $('adm-email').value.trim();
        if (isNew && !email) { status.textContent = 'Enter the Google account email.'; return; }
        busy = true;
        $('adm-save').disabled = true;
        status.textContent = 'Saving…';
        try {
            await request('POST', isNew ? { action: 'add', email, panels, perms } : { action: 'update', uid: editing, panels, perms });
            toast(isNew ? `${email} was added as an admin.` : 'Access updated. The admin must sign in again.');
            closeForm();
            await load();
            if (onChanged) onChanged();
        } catch (err) {
            status.textContent = err.message;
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
        $('adm-add-btn').addEventListener('click', () => openForm('new'));
        $('adm-cancel').addEventListener('click', closeForm);
        $('adm-save').addEventListener('click', save);
        $('adm-select-all').addEventListener('click', () => {
            $('adm-panels').querySelectorAll('input[type="checkbox"]').forEach((box) => { box.checked = true; box.disabled = false; });
        });
        $('adm-select-none').addEventListener('click', () => {
            $('adm-panels').querySelectorAll('input[type="checkbox"]').forEach((box) => { box.checked = false; box.disabled = !!box.dataset.perm; });
        });
        $('adm-panels').addEventListener('change', (event) => {
            const box = event.target.closest('[data-panel-box]');
            if (!box) return;
            const wrap = box.closest('.adm-panel');
            wrap.querySelectorAll('[data-perm]').forEach((perm) => {
                perm.disabled = !box.checked;
                if (!box.checked) perm.checked = false;
            });
        });
        $('admins-table-body').addEventListener('click', (event) => {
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