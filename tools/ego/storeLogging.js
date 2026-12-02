// Production logging: quiet by default, bounded warnings/errors.
// No global object, timer, file I/O or network transmission.
let verbose = false;
const reported = new Set();
const MAX_REPORTS = 128;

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
    const key = level + ':' + args.map(String).join(' ');
    if (!verbose) {
        if (reported.has(key) || reported.size >= MAX_REPORTS)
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
