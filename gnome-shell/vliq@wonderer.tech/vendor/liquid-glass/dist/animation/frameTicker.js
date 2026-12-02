import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import { reportFrameLoopError } from '../diagnostics/logging.js';
import { SAME_FRAME_WINDOW_US } from './frameSync.js';
const MAX_INTERVAL_MS = 50;
let _nextId = 0;
const _tickers = new Map();
let _scheduled = null;
let _dispatching = false;

// One Mutter BEFORE_REDRAW callback for all live animations. Every ticker
// keeps its own cadence and remains individually cancellable.
function schedule() {
    if (_scheduled || _dispatching || _tickers.size === 0)
        return true;
    let pending = null;
    try {
        const laters = global.compositor?.get_laters?.();
        if (!laters)
            throw new Error('Compositor frame scheduler unavailable');
        pending = { laters, id: 0 };
        _scheduled = pending;
        pending.id = laters.add(Meta.LaterType.BEFORE_REDRAW, () => dispatch(pending));
        if (!pending.id)
            throw new Error('Unable to schedule animation frame');
        return true;
    } catch (error) {
        if (_scheduled === pending)
            _scheduled = null;
        // No live callback owns these closures after a scheduling failure.
        _tickers.clear();
        reportFrameLoopError('frameTicker.schedule', error);
        return false;
    }
}
function dispatch(pending) {
    // A queued callback may have survived cancellation or a Shell restart.
    if (_scheduled !== pending)
        return GLib.SOURCE_REMOVE;
    _scheduled = null;
    _dispatching = true;
    try {
        const now = GLib.get_monotonic_time();
        // Map iteration is insertion ordered. Do not step tickers created
        // from another animation callback until the next compositor frame.
        const cutoff = _nextId;
        for (const [id, ticker] of _tickers) {
            if (id > cutoff)
                break;
            if (ticker.last !== null && now >= ticker.last &&
                now - ticker.last < ticker.intervalUs)
                continue;
            ticker.last = now;
            try {
                if (!ticker.cb())
                    _tickers.delete(id);
            } catch (error) {
                _tickers.delete(id);
                reportFrameLoopError('frameTicker', error);
            }
        }
    } finally {
        _dispatching = false;
        schedule();
    }
    return GLib.SOURCE_REMOVE;
}
export function addFrameTicker(cb, minIntervalMs = 0) {
    const id = ++_nextId;
    const minUs = Number.isFinite(minIntervalMs) ? Math.max(0, minIntervalMs) * 1000 : 0;
    _tickers.set(id, {
        cb,
        intervalUs: Math.max(SAME_FRAME_WINDOW_US, minUs - SAME_FRAME_WINDOW_US),
        last: null,
    });
    return schedule() ? id : 0;
}
export function removeFrameTicker(id) {
    if (!_tickers.delete(id) || _tickers.size !== 0)
        return;
    const pending = _scheduled;
    _scheduled = null;
    if (pending?.id) {
        try { pending.laters.remove(pending.id); } catch {}
    }
}
/**
 * [PERF C1] The animation-interval-ms settings, reduced to what can actually
 * happen now that the animation is frame-driven: anything up to one 60Hz frame
 * (including the old 0/1ms values) means "every frame" (0); larger values are
 * a frame-rate cap, bounded to what the preferences offer.
 */
export function normalizeAnimationIntervalMs(v) {
    if (!Number.isFinite(v) || v <= 16)
        return 0;
    return Math.min(Math.round(v), MAX_INTERVAL_MS);
}
