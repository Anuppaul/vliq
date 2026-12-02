// Production logging: quiet by default, bounded warnings/errors.
// No global object, timer, file I/O or network transmission.
let verbose = false;
const reported = new Set();
const MAX_REPORTS = 128;
const MAX_KEY_LENGTH = 512;

export function resetStoreLogging() {
    verbose = false;
    reported.clear();
}

export function setStoreLogging(enabled) {
    verbose = Boolean(enabled);
}

export function storeLog(...args) {
    if (verbose)
        console.log(...args);
}

function report(level, args) {
    if (!verbose) {
        if (reported.size >= MAX_REPORTS)
            return;
        // Bound retained diagnostic data and tolerate a broken toString().
        let key = level + ':';
        for (const arg of args) {
            if (key.length >= MAX_KEY_LENGTH)
                break;
            let value;
            try { value = String(arg); } catch { value = '<unprintable>'; }
            key = (key + value.slice(0, MAX_KEY_LENGTH - key.length) + ' ')
                .slice(0, MAX_KEY_LENGTH);
        }
        if (reported.has(key))
            return;
        reported.add(key);
    }
    if (level === 'error')
        console.error(...args);
    else
        console.warn(...args);
}

export function storeWarn(...args) {
    report('warning', args);
}

export function storeError(...args) {
    report('error', args);
}
