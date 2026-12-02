import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import { reportFrameLoopError } from '../diagnostics/logging.js';
import { isFrameSyncFrozen } from './frameSync.js';
export function addBeforeRedraw(callback) {
    return global.compositor?.get_laters?.()?.add(Meta.LaterType.BEFORE_REDRAW, callback) ?? 0;
}
export function removeBeforeRedraw(id) {
    if (!id)
        return;
    try { global.compositor?.get_laters?.()?.remove(id); } catch {}
}
export function startLaterLoop(slot, loop) {
    if (slot.get() !== 0)
        return false;
    const schedule = () => {
        let id = 0;
        try {
            id = addBeforeRedraw(() => {
                // A removed callback must not reset or resurrect a new loop.
                if (!id || slot.get() !== id)
                    return GLib.SOURCE_REMOVE;
                slot.set(0);
                try {
                    if (!loop.alive())
                        return GLib.SOURCE_REMOVE;
                    // Rearm before the step so a stop inside it cancels the
                    // next callback and a step exception cannot freeze it.
                    schedule();
                    if (!loop.honourFreeze || !isFrameSyncFrozen())
                        loop.step();
                } catch (error) {
                    reportFrameLoopError(loop.errorTag, error);
                }
                return GLib.SOURCE_REMOVE;
            });
        } catch (error) {
            reportFrameLoopError(loop.errorTag, error);
        }
        slot.set(id);
        return id !== 0;
    };
    return schedule();
}
export function stopLaterLoop(slot) {
    const id = slot.get();
    slot.set(0);
    removeBeforeRedraw(id);
}
export function startStageLoop(signal, first, tick) {
    if (signal.get() !== 0)
        return false;
    const stage = global.stage;
    let signalId = 0;
    let firstId = 0;
    const run = () => {
        try { tick(); } catch (error) { reportFrameLoopError('stageLoop', error); }
    };
    try {
        if (!stage)
            return false;
        signalId = stage.connect('before-update', () => {
            if (!signalId || signal.get() !== signalId)
                return;
            // The stage already provides the initial update. Cancel the
            // redundant priming later when this event arrives first.
            if (firstId && first.get() === firstId)
                stopLaterLoop(first);
            run();
        });
        if (!signalId)
            return false;
        signal.set(signalId);
        try {
            firstId = addBeforeRedraw(() => {
                if (!firstId || first.get() !== firstId || signal.get() !== signalId)
                    return GLib.SOURCE_REMOVE;
                first.set(0);
                run();
                return GLib.SOURCE_REMOVE;
            });
            first.set(firstId);
        } catch (error) {
            // Still useful: the real stage signal will drive future frames.
            first.set(0);
            reportFrameLoopError('stageLoop.prime', error);
        }
        return true;
    } catch (error) {
        signal.set(0);
        stopLaterLoop(first);
        try { if (signalId) stage.disconnect(signalId); } catch {}
        reportFrameLoopError('stageLoop.connect', error);
        return false;
    }
}
export function stopStageLoop(signal, first) {
    const signalId = signal.get();
    signal.set(0);
    try {
        if (signalId)
            global.stage?.disconnect(signalId);
    } catch {} finally {
        stopLaterLoop(first);
    }
}
