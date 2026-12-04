import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root = new URL('../gnome-shell/vliq@wonderer.tech/vendor/liquid-glass/dist/', import.meta.url);
const source = await readFile(new URL('liquidEffect.js', root), 'utf8');
const passesSource = await readFile(new URL('rendering/passes.js', root), 'utf8');
const geometrySource = await readFile(new URL('rendering/geometry.js', root), 'utf8');
const Geometry = new Function(geometrySource.replace(/^export /gm, '') + '\nreturn GlassGeometry;')();
const Clutter = {
    ActorBox: class {constructor(box) {Object.assign(this, box);}},
    PipelineNode: {new() {return {add_texture_rectangle() {}};}},
};
const Passes = new Function('Clutter', passesSource.replace(/^import .*;$/gm, '')
    .replace(/^export /gm, '') + '\nreturn RenderPasses;')(Clutter);
const compositeStart = source.indexOf('    _compositePaint(');
const compositeEnd = source.indexOf('    getCaptureClipRect()', compositeStart);
const paintStart = source.indexOf('    vfunc_paint_target(');
const paintEnd = source.indexOf('    _notePaint()', paintStart);
const gettersStart = source.indexOf('    get paintCount()');
const gettersEnd = source.indexOf('    setNestedRoiEnabled(', gettersStart);
assert.ok(compositeStart >= 0 && gettersStart >= 0);
const Effect = new Function('Cogl', 'GLib', 'frameSerialIsLive', 'frameSerial', 'isLiveGlassEffect',
    'return class {' + source.slice(paintStart, paintEnd) + source.slice(compositeStart, compositeEnd) +
    source.slice(gettersStart, gettersEnd) + '}')(
    {Color: class {init_from_4f() {}}}, {get_monotonic_time: () => 0}, () => true, 1, () => false);
const geometry = new Geometry(new Map([['resolution_x', 1920], ['resolution_y', 1080]]));
const effect = Object.assign(new Effect(), {
    _owner: 'vliq-popup', _geometry: geometry, _diagCompositedPaintCount: 0, _diagLastSnapshotAt: 0,
    _passes: new Passes(), _pipelines: {composite: {set_color() {}}}, _blur: {passCount: 0},
    _notePaint() {}, _runLiveGeometryHook() {}, _preparePaint() {return true;},
    get_texture() {return {get_width: () => 1920, get_height: () => 1080};},
    _blurReuse() {return {reuseBlur: true};}, _cropSource(_node, texture) {return texture;},
    _resizeBlur() {return true;}, _bindCompositeLayers() {return [0, 0, 1, 1];},
});
let opacity = 255, shaderW = 1920, drawRect = [0, 0, 1920, 1080], queued = 0;
effect._captureLayout = () => ({
    actor: {get_paint_opacity: () => opacity}, effectiveW: 1920, effectiveH: 1080,
    resW: shaderW, resH: 1080, blurW: 1920, blurH: 1080,
    layout: {dest: drawRect}, srcUV: [0, 0, 1, 1], blurSrcUV: [0, 0, 1, 1],
});
const paint = () => effect.vfunc_paint_target({add_child() {queued++;}}, {});
geometry.rect = [1200, 40, 400, 450];
paint();
assert.equal(effect.compositeReady, true, 'a valid popup frame publishes readiness');
assert.equal(effect.compositeSerial, 1);
assert.equal(queued, 1);
for (const rect of [[0, 0, 0, 0], [0, 0, NaN, 400], [0, Infinity, 400, 400]]) {
    geometry.rect = rect;
    paint();
    assert.equal(effect.compositeReady, false, 'an empty or invalid mask cannot dismiss native fallback');
    assert.equal(effect.compositeSerial, 1, 'transparent invalid masks cannot count as a ready frame');
}
geometry.rect = [1200, 40, 400, 450];
for (const setup of [() => {opacity = 0;}, () => {shaderW = 0;}, () => {drawRect = [0, 0, 0, 0];}]) {
    opacity = 255; shaderW = 1920; drawRect = [0, 0, 1920, 1080];
    setup();
    paint();
    assert.equal(effect.compositeReady, false);
    assert.equal(effect.compositeSerial, 1);
}
opacity = 255; shaderW = 1920; drawRect = [0, 0, 1920, 1080];
paint();
assert.equal(effect.compositeReady, true, 'valid next frame restores readiness');
assert.equal(effect.compositeSerial, 2);
geometry.multiRegion = true;
geometry.regions = [];
paint();
assert.equal(effect.compositeReady, false);
assert.equal(effect.compositeSerial, 2);
geometry.regions = [[1200, 40, 150, 50]];
paint();
assert.equal(effect.compositeReady, true, 'multi-region Orb and Quick Settings can become ready');
assert.equal(effect.compositeSerial, 3);
console.log('GPU composite readiness tracks valid frames and recovers after skipped capture PASS');
