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