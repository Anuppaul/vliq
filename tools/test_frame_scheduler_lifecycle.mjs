import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const root = '../gnome-shell/vliq@wonderer.tech/vendor/liquid-glass/dist/';
const read = name => readFile(new URL(root + name, import.meta.url), 'utf8');
const clean = s => s.replace(/^import .*;$/gm, '').replace(/^export /gm, '');
function load(s, names, deps) {
    return new Function(...Object.keys(deps), clean(s) + '\nreturn {' + names + '};')(...Object.values(deps));
}
let now = 0, nextId = 0, adds = 0, fail = false;
const queued = new Map(), errors = [];
const laters = {
    add(_type, cb) {
        if (fail) throw Error('cannot schedule');
        adds++;
        const id = ++nextId;
        queued.set(id, cb);
        return id;
    },
    remove(id) { queued.delete(id); },
};
function frame(t) {
    now = t;
    for (const [id, cb] of [...queued]) {
        if (!queued.delete(id)) continue;
        assert.equal(cb(), false);
    }
}
class Stage {
    constructor() { this.handlers = new Map(); }
    connect(name, cb) {
        const id = ++nextId;
        this.handlers.set(id, {name, cb});
        return id;
    }
    disconnect(id) { this.handlers.delete(id); }
    emit(name) {
        for (const [id, h] of [...this.handlers])
            if (this.handlers.has(id) && h.name === name) h.cb();
    }
}
const global = {compositor: {get_laters: () => laters}, stage: new Stage()};
const deps = {
    GLib: {get_monotonic_time: () => now, SOURCE_REMOVE: false},
    Meta: {LaterType: {BEFORE_REDRAW: 1}},
    reportFrameLoopError: (tag, error) => errors.push({tag, error}),
    SAME_FRAME_WINDOW_US: 4000, global,
};
const ticker = load(await read('animation/frameTicker.js'),
    'addFrameTicker, removeFrameTicker, normalizeAnimationIntervalMs, _tickers', deps);
const {addFrameTicker: add, removeFrameTicker: remove} = ticker;
let calls = 0;
const ids = Array.from({length: 25}, () => add(() => {calls++; return true;}));
assert.equal(queued.size, 1);
assert.equal(adds, 1, '25 animations share one Mutter source');
frame(0);
assert.equal(calls, 25);
frame(1000);
assert.equal(calls, 25, 'zero clock and nearby stage views do not double step');
frame(16667);
assert.equal(calls, 50);
assert.equal(queued.size, 1);
for (const id of ids) remove(id);
assert.equal(queued.size, 0);
assert.equal(ticker._tickers.size, 0);
let slow = 0;
const slowId = add(() => {slow++; return true;}, 50);
frame(20000);
frame(35000);
frame(50000);
assert.equal(slow, 1);
frame(68000);
assert.equal(slow, 2);
frame(100); // monotonic reset
assert.equal(slow, 3);
remove(slowId);
let order = [];
let second;
add(() => {
    order.push('first');
    remove(second);
    add(() => {order.push('new'); return false;});
    return false;
});
second = add(() => {order.push('cancelled'); return true;});
frame(80000);
assert.deepEqual(order, ['first']);
frame(96000);
assert.deepEqual(order, ['first','new']);
assert.equal(queued.size, 0);
const id = add(() => {throw Error('stale');});
const stale = [...queued.values()][0];
remove(id);
let current = 0;
const newId = add(() => {current++; return true;});
assert.equal(stale(), false);
assert.equal(queued.size, 1);
assert.equal(current, 0);
add(() => {throw Error('animation failed');});
frame(112000);
assert.equal(current, 1);
assert.equal(ticker._tickers.size, 1);
remove(newId);
fail = true;
assert.equal(add(() => true), 0);
assert.equal(ticker._tickers.size, 0);
fail = false;
add(() => {fail = true; return true;});
frame(128000);
assert.equal(ticker._tickers.size, 0);
assert.equal(queued.size, 0);
fail = false;
assert.equal(ticker.normalizeAnimationIntervalMs(1), 0);
assert.equal(ticker.normalizeAnimationIntervalMs(100), 50);

let frozen = false;
const loops = load(await read('animation/frameLoops.js'),
    'startLaterLoop, stopLaterLoop, startStageLoop, stopStageLoop',
    {...deps, isFrameSyncFrozen: () => frozen});
const slot = () => { let n = 0; return {get: () => n, set: v => {n = v;}}; };
const later = slot();
let steps = 0;
const loop = {alive: () => true, step: () => {steps++;}, errorTag: 'loop', honourFreeze: true};
assert.equal(loops.startLaterLoop(later, loop), true);
assert.equal(loops.startLaterLoop(later, loop), false);
const staleLater = queued.get(later.get());
loops.stopLaterLoop(later);
loops.startLaterLoop(later, loop);
const replacement = later.get();
staleLater();
assert.equal(later.get(), replacement);
assert.equal(steps, 0);
frame(144000);
assert.equal(steps, 1);
frozen = true;
frame(160000);
assert.equal(steps, 1);
frozen = false;
loops.stopLaterLoop(later);
loops.startLaterLoop(later, {...loop, step() {steps++; loops.stopLaterLoop(later);}});
frame(176000);
assert.equal(steps, 2);
assert.equal(queued.size, 0);
fail = true;
assert.equal(loops.startLaterLoop(later, loop), false);
assert.equal(later.get(), 0);
fail = false;
const signal = slot(), first = slot();
let stageSteps = 0;
assert.equal(loops.startStageLoop(signal, first, () => {stageSteps++;}), true);
const oldPrime = queued.get(first.get());
const oldSignal = global.stage.handlers.get(signal.get()).cb;
global.stage.emit('before-update');
assert.equal(stageSteps, 1);
assert.equal(first.get(), 0);
assert.equal(queued.size, 0);
oldPrime();
assert.equal(stageSteps, 1);
loops.stopStageLoop(signal, first);
loops.startStageLoop(signal, first, () => {stageSteps++;});
oldSignal();
oldPrime();
assert.equal(stageSteps, 1);
frame(192000);
assert.equal(stageSteps, 2);
loops.stopStageLoop(signal, first);
assert.equal(global.stage.handlers.size, 0);
assert.equal(queued.size, 0);
fail = true;
assert.equal(loops.startStageLoop(signal, first, () => {stageSteps++;}), true);
assert.equal(first.get(), 0);
global.stage.emit('before-update');
assert.equal(stageSteps, 3);
loops.stopStageLoop(signal, first);
fail = false;

const fakeGlobal = {global};
const clock = load(await read('rendering/frameClock.js'),
    'ensureFrameSerialHook, frameSerialIsLive, releaseFrameSerialHook, serial: () => frameSerial',
    {globalThis: fakeGlobal});
assert.equal(clock.ensureFrameSerialHook(), true);
const oldStage = global.stage;
const oldPaint = [...oldStage.handlers.values()][0].cb;
const before = clock.serial();
oldStage.emit('after-paint');
assert.equal(clock.serial(), before + 1);
global.stage = new Stage();
assert.equal(clock.frameSerialIsLive(), false);
assert.equal(clock.ensureFrameSerialHook(), true);
assert.equal(oldStage.handlers.size, 0);
const reattached = clock.serial();
assert.ok(reattached > before + 1);
oldPaint();
assert.equal(clock.serial(), reattached);
global.stage.emit('after-paint');
assert.equal(clock.serial(), reattached + 1);
clock.releaseFrameSerialHook();
assert.equal(clock.frameSerialIsLive(), false);
assert.equal(global.stage.handlers.size, 0);
assert.ok(errors.some(e => e.tag === 'frameTicker.schedule'));
console.log('Frame scheduler: shared animation source, cadence, cancellation, failure recovery, stage priming and serial epochs PASS.');
