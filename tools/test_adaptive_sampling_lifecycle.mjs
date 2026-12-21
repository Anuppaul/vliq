import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/sharedAdaptiveText.js', import.meta.url
), 'utf8');
let now = 1_000_000;
let captures = 0, active = 0, maxActive = 0, decoded = 0;
let inputCloses = 0, outputCloses = 0;
const pending = [];
const GLib = {get_monotonic_time: () => now};
class Screenshot {
    screenshot_area(_x, _y, _w, _h, stream, callback) {
        captures++; active++; maxActive = Math.max(maxActive, active);
        pending.push(() => {active--; callback(this, {});});
    }
    screenshot_area_finish() { return [true]; }
}
const Shell = {Screenshot};
const Gio = {
    MemoryOutputStream: {new_resizable: () => ({
        close() { outputCloses++; }, steal_as_bytes() {return {};},
    })},
    MemoryInputStream: {new_from_bytes: () => ({close() {inputCloses++;}})},
};
const GdkPixbuf = {Pixbuf: {new_from_stream() {
    decoded++;
    return {
        get_width: () => 20, get_height: () => 20, get_rowstride: () => 60,
        get_n_channels: () => 3, get_pixels: () => new Uint8Array(1200),
    };
}}};
const stage = {width: 1920, height: 1080, connect: () => 1, disconnect() {}};
const Main = {};
const Manager = new Function('GLib', 'Shell', 'Gio', 'GdkPixbuf', 'St', 'Main', 'global', 'GLASS_TEXT_PALETTE', 'console',
    source.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '') +
    '\nreturn SharedAdaptiveTextManager;'
)(GLib, Shell, Gio, GdkPixbuf, {}, Main, {stage},
    {light: '#F9F6F2', dark: '#19171D'}, {log() {}});
const manager = new Manager({vendor: {}});
manager._enabled = true;
manager._scan = () => {};
manager._clearStatusIconPolarity = () => {};
const surface = {visible: true, mapped: true, opacity: 255, get_paint_opacity() {return this.opacity;}};
const panel = {visible: true, mapped: true, opacity: 255, get_paint_opacity() {return this.opacity;}};
manager._targets.set(surface, {kind: 'surface'});
manager._targets.set(panel, {kind: 'panel'});
let geometryReads = 0;
manager._vendor = {getTransformedRect() {geometryReads++; return [0,0,20,20];}};
manager._luminance = () => 0.5;
manager._chooseDarkText = () => true;
const applied = [];
manager._applyRootPolarity = actor => applied.push(actor);
const flush = async () => {for (let i = 0; i < 20; i++) await Promise.resolve();};
async function finish() {
    assert.equal(pending.length, 1);
    pending.shift()();
    await flush();
}
manager.refresh();
assert.equal(captures, 1);
assert.equal(active, 1);
assert.equal(geometryReads, 1);
for (let i = 0; i < 50; i++) manager.refresh();
assert.equal(captures, 1, 'refresh storm must not create concurrent captures');
assert.equal(manager._sampleQueue.size, 2);
assert.equal(geometryReads, 1);
await finish();
assert.equal(decoded, 0, 'stale screenshot must not be decoded');
assert.equal(captures, 2);
assert.equal(active, 1);
await finish();
assert.deepEqual(applied, [surface]);
assert.equal(captures, 3);
await finish();
assert.deepEqual(applied, [surface, panel]);
assert.equal(decoded, 2);
assert.equal(inputCloses, 2);
assert.equal(outputCloses, 3);
assert.equal(maxActive, 1);
assert.equal(manager._sampleFlight, null);
assert.equal(manager._sampleQueue.size, 0);
const reads = geometryReads;
for (let i = 0; i < 100; i++) {
    now += 1000;
    manager._maybeSample('surface', now);
    manager._maybeSample('panel', now);
}
assert.equal(geometryReads, reads, 'cadence checked before geometry');

now += 2_000_000;
manager._maybeSample('surface');
assert.equal(captures, 4);
manager._targets.delete(surface);
await finish();
assert.deepEqual(applied, [surface, panel], 'removed actor never gets stale polarity');
manager.refresh();
assert.equal(captures, 5); // only panel remains
manager.cleanup();
const before = decoded;
await finish();
assert.equal(decoded, before);
assert.equal(manager._sampleFlight, null);
assert.equal(manager._sampleQueue.size, 0);
assert.equal(captures, 5);
manager.refresh();
assert.equal(captures, 5, 'disabled manager cannot start sampling');

// A cleanup/re-enable while the old native request is still pending must
// not allow a second screenshot before the first callback releases its slot.
manager._enabled = true;
manager._targets.set(panel, {kind: 'panel'});
manager.refresh();
assert.equal(captures, 6);
manager.cleanup();
manager._enabled = true;
manager._targets.set(panel, {kind: 'panel'});
manager.refresh();
assert.equal(captures, 6);
await finish();
assert.equal(captures, 7);
await finish();
assert.equal(maxActive, 1);
assert.equal(manager._sampleFlight, null);
manager.cleanup();
console.log('Adaptive sampling: serialized captures, refresh coalescing, stale decode rejection, actor ownership and cleanup PASS.');
