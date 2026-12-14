import { FieldValue } from 'firebase-admin/firestore';

// Admin access model (stored in Firebase custom claims):
//   admin: true          base claim; every admin has it (firestore.rules isAdmin())
//   administrator: true  sees ALL panels and can manage admins. Only ever set by
//                        scripts/set-admin-claims.js, never from the website.
//   panels: [...]        panels a limited admin can open
//   perms:  [...]        actions a limited admin may perform inside those panels
// Keep the catalogue below identical to public/js/admin-access.js and firestore.rules.

export const LOG_COLLECTION = 'adminAccessLogs';
const REVOCATION_COLLECTION = 'adminRevocations';
export const SCHOOL_PANELS = ['analytics', 'status', 'news', 'forms', 'photos', 'downloads', 'feedback', 'supporters', 'students'];
export const PANEL_PERMS = {
    news: ['news.write', 'news.send'],
    forms: ['forms.write', 'forms.publish', 'forms.responses'],
    photos: ['photos.upload', 'photos.edit', 'photos.delete'],
    feedback: ['feedback.delete'],
    supporters: ['supporters.edit', 'supporters.delete']
};
const ALL_PERMS = Object.values(PANEL_PERMS).flat();
const ACCESS_CLAIMS = ['admin', 'administrator', 'panels', 'perms'];
const MAX_CLAIMS_BYTES = 900;

export const ACCESS_ACTIONS = ['admin.add', 'admin.update', 'admin.remove', 'admin.offline.grant', 'admin.offline.revoke'];

export class AccessError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.name = 'AccessError';
        this.status = status;
    }
}

const uniqueSorted = (list) => [...new Set(list)].sort();

export function accessFromClaims(claims = {}) {
    if (claims.admin !== true) return { role: 'none', panels: [], perms: [] };
    if (claims.administrator === true) return { role: 'administrator', panels: [...SCHOOL_PANELS], perms: [...ALL_PERMS] };
    const panels = Array.isArray(claims.panels) ? claims.panels.filter((p) => SCHOOL_PANELS.includes(p)) : [];
    const perms = Array.isArray(claims.perms) ? claims.perms.filter((p) => ALL_PERMS.includes(p)) : [];
    return { role: 'limited', panels: uniqueSorted(panels), perms: uniqueSorted(perms) };
}

// Validates what the website sends: only known panels, and every permission must
// belong to a panel that was selected.
export function normaliseAccess(input) {
    const panels = input?.panels;
    const perms = input?.perms ?? [];
    if (!Array.isArray(panels) || !Array.isArray(perms)) throw new AccessError('Choose the panels and permissions for this admin.');
    if (!panels.every((p) => typeof p === 'string' && SCHOOL_PANELS.includes(p))) throw new AccessError('Unknown panel selected.');
    if (!perms.every((p) => typeof p === 'string' && ALL_PERMS.includes(p))) throw new AccessError('Unknown permission selected.');
    const cleanPanels = uniqueSorted(panels);
    if (!cleanPanels.length) throw new AccessError('Select at least one panel.');
    const cleanPerms = uniqueSorted(perms);
    for (const perm of cleanPerms) {
        const panel = perm.split('.')[0];
        if (!cleanPanels.includes(panel)) throw new AccessError(`The “${perm}” permission needs the ${panel} panel.`);
    }
    return { panels: cleanPanels, perms: cleanPerms };
}

// Same requirement the Firestore rules and API apply to every admin session.
export function assertCanBeAdmin(user) {
    const ok = typeof user.email === 'string'
        && user.emailVerified === true
        && user.disabled !== true
        && Array.isArray(user.providerData)
        && user.providerData.some((provider) => provider.providerId === 'google.com');
    if (!ok) throw new AccessError('Admin access can only be granted to an active, verified Google account.');
}

// `access` is { administrator: true } | { panels, perms } | null (remove all admin access).
export function buildClaims(existing, access) {
    const claims = { ...(existing || {}) };
    for (const key of ACCESS_CLAIMS) delete claims[key];
    if (access?.administrator === true) {
        claims.admin = true;
        claims.administrator = true;
    } else if (access) {
        claims.admin = true;
        claims.panels = access.panels;
        claims.perms = access.perms;
    }
    if (Buffer.byteLength(JSON.stringify(claims), 'utf8') > MAX_CLAIMS_BYTES) {
        throw new AccessError('This account has too many custom claims to store the permissions.');
    }
    return claims;
}

const summary = (access) => (access.role === 'administrator'
    ? { role: 'administrator' }
    : { role: access.role, panels: access.panels, perms: access.perms });

// Applies an access change and records it in the activity log. The log entry is
// written first, so a change can never exist without a record; if the change
// itself then fails, the entry is marked as failed.
export async function changeAccess({ auth, db, actor, action, user, access, revokeSessions }) {
    const before = accessFromClaims(user.customClaims);
    const claims = buildClaims(user.customClaims, access);
    const after = accessFromClaims(claims);

    const logRef = db.collection(LOG_COLLECTION).doc();
    const entry = {
        action,
        actorUid: String(actor.uid || ''),
        actorEmail: String(actor.email || ''),
        actorName: String(actor.name || '').slice(0, 200),
        source: actor.source,
        createdAt: FieldValue.serverTimestamp(),
        target: String(user.email || user.uid).slice(0, 500),
        details: { targetUid: user.uid, before: summary(before), after: summary(after) }
    };
    if (actor.runBy) entry.details.runBy = String(actor.runBy).slice(0, 200);
    await logRef.set(entry);

    try {
        await auth.setCustomUserClaims(user.uid, claims);
        if (revokeSessions) {
            await db.collection(REVOCATION_COLLECTION).doc(user.uid).set({ revokedAfter: Math.floor(Date.now() / 1000) });
            await auth.revokeRefreshTokens(user.uid);
        }
    } catch (error) {
        await logRef.set({ details: { ...entry.details, failed: true, failure: String(error?.message || error).slice(0, 300) } }, { merge: true })
            .catch(() => { });
        throw error;
    }
    return { before, after };
}