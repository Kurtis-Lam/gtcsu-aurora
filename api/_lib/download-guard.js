import { FieldValue } from 'firebase-admin/firestore';
import { withTimeout } from './firebase.js';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

const MONTH_DAYS = 30;
const USER_WINDOW_MS = 10 * MINUTE_MS;
const USER_WINDOW_LIMIT = 40;
const USER_DAILY_LIMIT = 60;
const DEFAULT_MONTHLY_GB = 6;
const DEFAULT_DAILY_GB = 2;

const MAX_ACTIVE = 1;
const MAX_WAITING = 10;
const MAX_WAIT_MS = 45 * 1000;

let active = 0;
const waiting = [];

function createRelease() {
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const next = waiting.shift();
        if (next) next();
        else active -= 1;
    };
}

export function acquireProcessingSlot() {
    if (active < MAX_ACTIVE) {
        active += 1;
        return Promise.resolve(createRelease());
    }
    if (waiting.length >= MAX_WAITING) return Promise.resolve(null);
    return new Promise((resolve) => {
        const grant = () => {
            clearTimeout(timer);
            resolve(createRelease());
        };
        const timer = setTimeout(() => {
            waiting.splice(waiting.indexOf(grant), 1);
            resolve(null);
        }, MAX_WAIT_MS);
        waiting.push(grant);
    });
}

function limitBytes(name, fallbackGb) {
    const value = Number(process.env[name]);
    return (Number.isFinite(value) && value > 0 ? value : fallbackGb) * GB;
}

function dayKey(time) {
    return new Date(time).toISOString().slice(0, 10);
}

function recentDays(days, now) {
    const oldest = dayKey(now - (MONTH_DAYS - 1) * DAY_MS);
    return Object.fromEntries(Object.entries(days || {}).filter(([day]) => day >= oldest));
}

function denied(code, retryAt, now) {
    return { allowed: false, code, retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now) / 1000)) };
}

const siteRef = (db) => db.collection('photoDownloadQuota').doc('site');
const userRef = (db, accountHash) => db.collection('photoDownloadQuota').doc(`user_${accountHash}`);

export async function reserveDownload(db, { accountHash, admin, sourceBytes }) {
    const estimate = Number(sourceBytes) > 0 ? Math.min(Math.ceil(Number(sourceBytes) * 2), 30 * MB) : 12 * MB;
    return withTimeout(db.runTransaction(async (transaction) => {
        const [siteSnap, userSnap] = await transaction.getAll(siteRef(db), userRef(db, accountHash));
        const now = Date.now();
        const day = dayKey(now);
        const tomorrow = Date.parse(`${day}T00:00:00Z`) + DAY_MS;

        const days = recentDays(siteSnap.data()?.days, now);
        const monthBytes = Object.values(days).reduce((sum, bytes) => sum + (Number(bytes) || 0), 0);
        const todayBytes = Number(days[day]) || 0;
        if (monthBytes + estimate > limitBytes('PHOTO_MONTHLY_LIMIT_GB', DEFAULT_MONTHLY_GB)) return denied('SITE_MONTHLY_LIMIT', tomorrow, now);
        if (todayBytes + estimate > limitBytes('PHOTO_DAILY_LIMIT_GB', DEFAULT_DAILY_GB)) return denied('SITE_DAILY_LIMIT', tomorrow, now);

        const user = userSnap.data() || {};
        const dayCount = user.day === day ? Number(user.dayCount) || 0 : 0;
        const inWindow = now - (Number(user.windowStart) || 0) < USER_WINDOW_MS;
        const windowStart = inWindow ? Number(user.windowStart) : now;
        const windowCount = inWindow ? Number(user.windowCount) || 0 : 0;
        if (!admin && dayCount >= USER_DAILY_LIMIT) return denied('USER_DAILY_LIMIT', tomorrow, now);
        if (!admin && windowCount >= USER_WINDOW_LIMIT) return denied('RATE_LIMITED', windowStart + USER_WINDOW_MS, now);

        transaction.set(siteRef(db), { days: { ...days, [day]: todayBytes + estimate } });
        transaction.set(userRef(db, accountHash), {
            day,
            dayCount: dayCount + 1,
            windowStart,
            windowCount: windowCount + 1
        });
        return { allowed: true, reservation: { day, estimate, accountHash } };
    }), 10000, 'download quota check');
}

export async function settleDownload(db, { day, estimate, accountHash }, actualBytes) {
    try {
        const writes = [siteRef(db).set({ days: { [day]: FieldValue.increment(actualBytes - estimate) } }, { merge: true })];
        if (!actualBytes) {
            writes.push(userRef(db, accountHash).set({
                dayCount: FieldValue.increment(-1),
                windowCount: FieldValue.increment(-1)
            }, { merge: true }));
        }
        await withTimeout(Promise.all(writes), 5000, 'download quota update');
    } catch (error) {
        console.error('download quota update failed:', error.message);
    }
}