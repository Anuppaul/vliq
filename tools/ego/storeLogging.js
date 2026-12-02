// Store diagnostics stay local. Normal mode emits only a bounded event
// fingerprint, never raw window names, object descriptions or error text.
// Opt-in diagnostics are also rate- and length-limited.
let verbose = false;
const reported = new Set();
const MAX_REPORTS = 128;
const MAX_KEY_LENGTH = 512;
const MAX_VERBOSE_REPORTS = 60;
const VERBOSE_WINDOW_MS = 10_000;
let windowStart = 0;
let windowCount = 0;

export function resetStoreLogging() {
    verbose = false;
    reported.clear();
    windowStart = 0;
    windowCount = 0;
}

export function setStoreLogging(enabled) {
    verbose = Boolean(enabled);
}

function format(args) {
    let message = '';
    for (const arg of args) {
        if (message.length >= MAX_KEY_LENGTH)
            break;
        let value;
        try {
            // Avoid invoking arbitrary native GObject toString methods.
            if (arg instanceof Error)
                value = verbose ? arg.stack ?? arg.message : arg.message;
            else if (arg !== null && (typeof arg === 'object' || typeof arg === 'function'))
                value = '[object]';
            else
                value = String(arg);
        } catch {
            value = '<unprintable>';
        }
        message = (message + (message ? ' ' : '') +
            value.slice(0, MAX_KEY_LENGTH - message.length)).slice(0, MAX_KEY_LENGTH);
    }
    return message.replace(/[\x00-\x1f\x7f]/g, ' ');
}

function fingerprint(message) {
    let hash = 2166136261;
    for (let i = 0; i < message.length; i++)
        hash = Math.imul(hash ^ message.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function allowVerbose() {
    const now = Date.now();
    if (!windowCount || now < windowStart || now - windowStart >= VERBOSE_WINDOW_MS) {
        windowStart = now;
        windowCount = 0;
    }
    if (windowCount >= MAX_VERBOSE_REPORTS)
        return false;
    windowCount++;
    return true;
}

function report(level, args) {
    if (verbose) {
        if (!allowVerbose())
            return;
        const message = format(args);
        if (level === 'error')
            console.error(message);
        else if (level === 'warning')
            console.warn(message);
        else
            console.log(message);
        return;
    }
    if (level === 'log' || reported.size >= MAX_REPORTS)
        return;
    const code = fingerprint(level + ':' + format(args));
    const key = level + ':' + code;
    if (reported.has(key))
        return;
    reported.add(key);
    const message = '[VLIQ] ' + level + ' [' + code + '] (enable local diagnostics for details)';
    if (level === 'error')
        console.error(message);
    else
        console.warn(message);
}

export function storeLog(...args) {
    report('log', args);
}

export function storeWarn(...args) {
    report('warning', args);
}

export function storeError(...args) {
    report('error', args);
}

export function storeException(error, context = 'VLIQ runtime exception') {
    report('error', [context, error]);
}
