import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root = '../gnome-shell/vliq@wonderer.tech/vendor/liquid-glass/dist/';
const read = name => readFile(new URL(root + name, import.meta.url), 'utf8');
const clean = source => source.replace(/^import .*;$/gm, '').replace(/^export /gm, '');
function load(source, name, deps) {
    return new Function(...Object.keys(deps), clean(source) + '\nreturn ' + name + ';')(...Object.values(deps));
}
const [blurSource, passSource, cropSource, effectSource, blitSource] = await Promise.all(
    ['rendering/blur.js', 'rendering/passes.js', 'rendering/crop.js', 'liquidEffect.js', 'actors/textureBlit.js'].map(read)
);
let allocations = 0, failAt = Infinity;
class Texture {
    constructor(w, h) { this.w = w; this.h = h; }
    get_width() { return this.w; }
    get_height() { return this.h; }
}
class Pipeline {
    copy() { return new Pipeline(); }
    set_blend() {}
    set_layer_texture(_n, tex) { this.texture = tex; }
    set_layer_wrap_mode() {}
    set_layer_filters() {}
    get_uniform_location() { return 0; }
    set_uniform_float() {}
}
const Cogl = {
    Texture2D: {new_with_size(_ctx, w, h) {
        if (++allocations === failAt) throw Error('GPU allocation failure');
        return new Texture(w, h);
    }},
    Offscreen: {new_with_texture: texture => ({texture})},
    Pipeline: {new: () => new Pipeline()},
    PipelineWrapMode: {CLAMP_TO_EDGE: 0}, PipelineFilter: {LINEAR: 0},
};
const ctx = {};
const logs = [];
const logger = {error: line => logs.push(line)};
const RenderPasses = load(passSource, 'RenderPasses', {Clutter: {}});
const passes = new RenderPasses(logger);
const draws = [];
passes.add = (_parent, fbo, pipeline) => {
    assert.notEqual(fbo.texture, pipeline.texture, 'a pass must never sample its own target');
    draws.push({target: fbo.texture, input: pipeline.texture});
};
const pipelines = {
    downsample: new Pipeline(), upsample: new Pipeline(),
    passthrough: new Pipeline(), boxDown: new Pipeline(),
};
const BlurRenderer = load(blurSource, 'BlurRenderer', {
    Cogl, configureSamplerLayer() {}, setPipelineFloat() {}, setPipelineVec2() {},
    computeGaussianKernel: () => ({}), buildGaussianSnippet: () => '',
});
const blur = new BlurRenderer(pipelines, passes, () => {}, logger);
const src = new Texture(1920, 1080);
const uv = [0, 0, 1, 1];
const poolCount = () => blur._blurTextures.length + blur._upTextures.length + blur._gaussianTempTextures.length;

for (const n of [1, 2, 3, 4]) {
    blur.setBlurRadius(2 ** n - 1);
    assert.equal(blur.passCount, n);
    const before = allocations;
    blur.resize(ctx, 1920, 1080);
    assert.equal(allocations - before, 2*n - 1);
    assert.equal(poolCount(), 2*n - 1);
    assert.equal(blur._gaussianTempTextures.length, 0);
    assert.equal(blur.ready, true);
    blur.resize(ctx, 1920, 1080);
    assert.equal(allocations - before, 2*n - 1, 'same-size pool is reused');
    draws.length = 0;
    blur.render({}, src, uv, ['capture', n]);
    assert.equal(draws.length, 2*n - 1);
    assert.equal(blur.result, draws.at(-1).target);
    const completed = new Set([src]);
    for (const draw of draws) {
        assert.ok(completed.has(draw.input), 'pass reads an earlier target');
        assert.ok(!completed.has(draw.target), 'no cycle/reused destination');
        completed.add(draw.target);
    }
    assert.equal(blur.canReuse(['capture', n]), true);
    const crop = passes.pipeline('crop', pipelines.passthrough);
    blur.invalidate();
    assert.equal(poolCount(), 0);
    assert.equal(blur.result, null);
    assert.equal(blur.canReuse(['capture', n]), false);
    assert.equal(passes._passPipelines.size, 1, 'obsolete blur passes released, crop preserved');
    assert.equal(passes.pipeline('crop', pipelines.passthrough), crop);
}
blur.setBlurRadius(1);
blur.resize(ctx, 1920, 1080);
assert.equal(poolCount(), 1);
blur.setBlurMethod(0);
assert.equal(blur.passCount, 1);
assert.equal(poolCount(), 0, 'method switch invalidates even with same level count');
blur.resize(ctx, 1920, 1080);
assert.equal(poolCount(), 3);
blur._gaussianHPipeline = new Pipeline();
blur._gaussianVPipeline = new Pipeline();
draws.length = 0;
blur.render({}, src, uv, ['gaussian']);
assert.equal(draws.length, 3);
assert.equal(draws[1].input, draws[0].target);
assert.equal(draws[2].input, draws[1].target);
assert.notEqual(draws[0].target, draws[2].target);
blur.setBlurMethod(1);
assert.equal(poolCount(), 0);
blur.resize(ctx, 1920, 1080);
assert.equal(poolCount(), 1);
blur.setBlurRadius(15);
failAt = allocations + 2;
blur.resize(ctx, 1920, 1080);
assert.equal(blur.ready, false);
assert.equal(poolCount(), 0, 'partial GPU allocation is discarded');
assert.equal(blur.width, 0);
failAt = Infinity;
blur.resize(ctx, 1920, 1080);
assert.equal(blur.ready, true);
assert.equal(poolCount(), 7);
blur.setDownscale(4);
blur.resize(ctx, 1920, 1080);
assert.equal(blur._blurTextures[0].get_width(), 480);
assert.equal(blur._blurTextures[0].get_height(), 270);
blur.setBlurRadius(0);
assert.equal(poolCount(), 0);
assert.equal(blur.ready, true);
blur.resize(ctx, 1920, 1080);
assert.equal(poolCount(), 0);
assert.equal(passes._passPipelines.size, 1);

const CropPass = load(cropSource, 'CropPass', {Cogl});
const crop = new CropPass(pipelines, passes, logger);
const padded = new Texture(1923, 1083);
const first = crop.render({}, ctx, padded, 1923, 1083, 1920, 1080, uv);
const count = allocations;
assert.equal(crop.render({}, ctx, padded, 1923, 1083, 1920, 1080, uv), first);
assert.equal(allocations, count);
crop.clear();
assert.equal(crop._cropTexture, null);
assert.equal(passes._passPipelines.has('crop'), false);

// Actual LiquidEffect methods: a blur pool resize cannot discard a crop
// target just queued earlier in the same frame.
function method(name, next) {
    const a = effectSource.indexOf('    ' + name);
    const b = effectSource.indexOf(next, a);
    assert.ok(a >= 0 && b > a);
    return effectSource.slice(a, b);
}
const resize = new Function('return ({' + method('_resizeBlur(', '\n    // ─') + '})._resizeBlur;')();
const call = {
    _blur: {width: 10, height: 10, ready: true, resize() {this.width = 20;}},
    _crop: {clear() {throw Error('incorrect crop invalidation');}},
    _getCoglContext: () => ctx,
};
assert.equal(resize.call(call, 20, 10, false), true);
assert.equal(call._blur.width, 20);
const toggle = new Function('return ({' + method('setCropPassEnabled(', '\n    get paintCount') + '}).setCropPassEnabled;')();
let clearCount = 0, repaints = 0;
const effect = {_cropPassEnabled: true, _crop: {clear() {clearCount++;}}, queue_repaint() {repaints++;}};
toggle.call(effect, false);
toggle.call(effect, false);
assert.equal(clearCount, 1);
assert.equal(repaints, 1);

// Actual TextureBlitActor with mocked Clutter and Cogl ownership.
class Actor {
    _init() { this.handlers = new Map(); }
    connect(name, cb) { this.handlers.set(name, cb); }
    get_size() { return [100, 50]; }
    destroy() { this.handlers.get('destroy')?.(); }
}
const Blit = load(blitSource, 'TextureBlitActor', {
    GObject: {registerClass: (_opts, cls) => cls}, Clutter: {
        Actor, get_default_backend: () => ({get_cogl_context: () => ctx}),
    },
    Cogl, Shell: {util_set_hidden_from_pick() {}},
    getAllocatedSize: () => [100, 50],
    computeCaptureLayout: () => ({uv}),
    isActorValid: actor => !actor.destroyed,
});
const blit = new Blit();
blit._init();
const sourceActor = {};
const paint = {get_framebuffer: () => ({draw_textured_rectangle() {}})};
blit.setSourceActor(sourceActor);
blit.setTextureGetter(() => src);
blit.vfunc_paint(paint);
assert.equal(blit._pipeline.texture, src);
const retained = blit._pipeline;
blit.vfunc_paint(paint);
assert.equal(blit._pipeline, retained);
blit.setTextureGetter(() => null);
blit.vfunc_paint(paint);
assert.equal(blit._pipeline, null);
blit.setTextureGetter(() => {throw Error('lost texture');});
blit.vfunc_paint(paint);
assert.equal(blit._pipeline, null);
blit.setTextureGetter(() => src);
blit.vfunc_paint(paint);
sourceActor.destroyed = true;
blit.vfunc_paint(paint);
assert.equal(blit._getTexture, null);
assert.equal(blit._sourceActor, null);
assert.equal(blit._pipeline, null);
blit.setSourceActor({});
blit.setTextureGetter(() => src);
blit.vfunc_paint(paint);
blit.destroy();
assert.equal(blit._pipeline, null);
assert.equal(blit._sourceActor, null);
assert.equal(blit._getTexture, null);
console.log('GPU resource lifecycle: method-specific buffers, acyclic passes, failed allocations, crop reuse and blit teardown PASS.');
