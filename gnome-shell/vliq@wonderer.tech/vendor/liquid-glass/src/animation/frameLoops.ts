import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import { reportFrameLoopError } from '../diagnostics/logging.js';
import { isFrameSyncFrozen } from './frameSync.js';

export type IdSlot = { get(): number; set(id: number): void };
export type LaterLoop = {
  alive: () => boolean; step: () => void; errorTag: string; honourFreeze?: boolean;
};

export function addBeforeRedraw(callback: GLib.SourceFunc): number {
  return global.compositor?.get_laters?.()?.add(Meta.LaterType.BEFORE_REDRAW, callback) ?? 0;
}
export function removeBeforeRedraw(id: number): void {
  if (!id) return;
  try { global.compositor?.get_laters?.()?.remove(id); } catch {}
}
export function startLaterLoop(slot: IdSlot, loop: LaterLoop): boolean {
  if (slot.get() !== 0) return false;
  const schedule = (): boolean => {
    let id = 0;
    try {
      id = addBeforeRedraw(() => {
        if (!id || slot.get() !== id) return GLib.SOURCE_REMOVE;
        slot.set(0);
        try {
          if (!loop.alive()) return GLib.SOURCE_REMOVE;
          schedule();
          if (!loop.honourFreeze || !isFrameSyncFrozen()) loop.step();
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
export function stopLaterLoop(slot: IdSlot): void {
  const id = slot.get();
  slot.set(0);
  removeBeforeRedraw(id);
}
export function startStageLoop(signal: IdSlot, first: IdSlot, tick: () => void): boolean {
  if (signal.get() !== 0) return false;
  const stage = global.stage;
  let signalId = 0;
  let firstId = 0;
  const run = () => {
    try { tick(); } catch (error) { reportFrameLoopError('stageLoop', error); }
  };
  try {
    if (!stage) return false;
    signalId = stage.connect('before-update', () => {
      if (!signalId || signal.get() !== signalId) return;
      if (firstId && first.get() === firstId) stopLaterLoop(first);
      run();
    });
    if (!signalId) return false;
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
export function stopStageLoop(signal: IdSlot, first: IdSlot): void {
  const signalId = signal.get();
  signal.set(0);
  try {
    if (signalId) global.stage?.disconnect(signalId);
  } catch {} finally {
    stopLaterLoop(first);
  }
}
