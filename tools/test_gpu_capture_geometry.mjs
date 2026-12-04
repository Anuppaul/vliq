import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const root=new URL('../gnome-shell/vliq@wonderer.tech/vendor/liquid-glass/dist/',import.meta.url);
const src=await readFile(new URL('liquidEffect.js',root),'utf8');
const passes=await readFile(new URL('rendering/passes.js',root),'utf8');
const start=src.indexOf('    vfunc_paint(node, paintContext, flags) {');
const end=src.indexOf('    _notePaint() {',start);
const stage={width:1920,height:1080};
let viewports=0, paints=0, rawActors=0, captures=0, composites=0;
let captureAvailable=true;
class Base {
    vfunc_paint(node, context, flags) {
        paints++;
        if (flags & 2) {
            rawActors++;
            return;
        }
        // OffscreenEffect uses the existing texture on a clean frame.
        if (this.hasCachedTexture && !(flags & 1)) {
            composites++;
            return;
        }
        // GNOME 50 ClutterEffect paints the original actor directly when pre_paint fails.
        if (!this.vfunc_pre_paint(node, context)) {
            rawActors++;
            return;
        }
        this.vfunc_paint_node(node, context, flags);
        this.vfunc_post_paint(node, context);
    }
    vfunc_pre_paint() { viewports++; return captureAvailable; }
    vfunc_paint_node() { this.hasCachedTexture=true; captures++; }
    vfunc_post_paint() { composites++; }
}
const Clutter={EffectPaintFlags:{ACTOR_DIRTY:1,BYPASS_EFFECT:2},LayerNode:{new_to_framebuffer(){return {add_child(){}};}},PipelineNode:{new(){return {add_texture_rectangle(){}};}},ActorBox:class{}};
const Effect=new Function('Base','Clutter','global','return class Effect extends Base {\n'+src.slice(start,end)+'\n}')(Base,Clutter,{stage});
const e=new Effect();e._owner='vliq-panel-local';e._recaptureSerial=0;
let w=0,h=40,opacity=255,volume=null;
e.get_actor=()=>({get_stage:()=>stage,has_allocation:()=>true,get_allocation_box:()=>({get_width:()=>w,get_height:()=>h}),get_paint_opacity:()=>opacity,get_paint_volume:()=>volume});
e._compositeReady = true;
e.vfunc_paint({}, {}, 1);assert.equal(paints,0,'zero width must not reach native capture');
assert.equal(e._compositeReady, false, 'skipped native capture clears historical readiness');
w=1920;h=NaN;e.vfunc_paint({}, {}, 1);assert.equal(paints,0);
h=40;e.vfunc_paint({}, {}, 1);assert.equal(paints,1);
stage.width=0;e.vfunc_paint({}, {}, 1);assert.equal(paints,1);stage.width=1920;
e._cleanedUp=true;e.vfunc_paint({}, {}, 1);assert.equal(paints,1);
e._cleanedUp=false;
for (const [vw, vh] of [[0, 40], [1920, 0], [NaN, 40], [1920, Infinity]]) {
    volume = {get_width: () => vw, get_height: () => vh, get_origin: () => ({x: 0, y: 0})};
    e.vfunc_paint({}, {}, 1);
    assert.equal(viewports, 1, 'invalid paint volume must not reach native viewport setup');
}
volume = {get_width: () => 45, get_height: () => 32, get_origin: () => ({x: 0, y: 0})};
e.vfunc_paint({}, {}, 0);
assert.equal(captures, 2, 'after an empty volume a clean frame must recapture the recovered contents');
e.vfunc_paint({}, {}, 0);
assert.equal(captures, 2, 'another clean frame keeps the normal native cache');
captureAvailable = false;
for (const owner of ['vliq-shell-card', 'dock', 'osd']) {
    e._owner = owner;
    e.vfunc_paint({}, {}, 1);
    assert.equal(rawActors, 0, owner + ' native allocation failure must never expose clones');
}
assert.equal(captures, 2);
assert.equal(composites, 3);
e._owner = 'application';
e.vfunc_paint({}, {}, 1);
assert.equal(rawActors, 1, 'real window remains visible on native capture failure');
captureAvailable = true;
e._owner = 'osd';
e.vfunc_paint({}, {}, 1);
assert.equal(captures, 3, 'OSD capture recovers on the next valid frame');
assert.equal(composites, 4);
e.vfunc_paint({}, {}, 2);
assert.equal(rawActors, 1, 'a bypass request must never expose the capture actor');
e.vfunc_paint({}, {}, 0);
assert.equal(captures, 4, 'recover from bypass with a new capture');
w = 0;
e.vfunc_paint({}, {}, 1);
w = 1920;
e.vfunc_paint({}, {}, 0);
assert.equal(captures, 5, 'discard the stale capture after a missing allocation');
opacity = 0;
e.vfunc_paint({}, {}, 1);
opacity = 255;
e.vfunc_paint({}, {}, 0);
assert.equal(captures, 6, 'discard the stale capture after zero opacity');
e._owner = 'desktop-menu';
e.vfunc_paint({}, {}, 2);
assert.equal(rawActors, 2, 'a real window keeps Clutter bypass semantics');
const Pass=new Function('Clutter',passes.replace(/^import .*;$/gm,'').replace(/^export /gm,'')+'\nreturn RenderPasses;')(Clutter);
let nodes=0,projections=0;
const p=new Pass();const parent={add_child(){nodes++;}},fb={orthographic(){projections++;}};
p.add(parent,fb,{},0,40,[0,0,1,1]);assert.equal(projections,0);assert.equal(nodes,0);
p.add(parent,fb,{},40,40,[NaN,0,1,1]);assert.equal(projections,0);
p.add(parent,fb,{},40,40,[0,0,1,1]);assert.equal(projections,1);assert.equal(nodes,1);
p.composite(parent,{},[0,0,0,40],[0,0,1,1],[0,0,1,1]);assert.equal(nodes,1);
p.composite(parent,{},[0,0,40,40],[0,0,1,1],[0,0,1,1]);assert.equal(nodes,2);
console.log('GPU capture and deferred pass geometry regression PASS');

const targetStart = src.indexOf('    vfunc_paint_target(_paintNode, paintContext) {');
const PaintTarget = new Function('Base', 'frameSerialIsLive', 'ensureFrameSerialHook',
    'frameSerial', 'isLiveGlassEffect', 'return class extends Base {' + src.slice(targetStart, end) + '}'
)(Base, () => true, () => {}, 1, () => false);
let shaderW = 0, shaderH = 0, compositesQueued = 0, blurChecks = 0;
const target = Object.assign(new PaintTarget(), {
    _owner: 'dock', _blur: {passCount: 0},
    _notePaint() {}, _runLiveGeometryHook() {}, _preparePaint() { return true; },
    get_texture() { return {get_width: () => 1920, get_height: () => 1080}; },
    _captureLayout() {
        return {
            effectiveW: 1920, effectiveH: 1080, resW: shaderW, resH: shaderH,
            blurW: 1920, blurH: 1080, layout: {dest: [0, 0, 1920, 1080]},
            srcUV: [0, 0, 1, 1], blurSrcUV: [0, 0, 1, 1],
        };
    },
    _blurReuse() { return {reuseBlur: true}; }, _cropSource(_node, tex) { return tex; },
    _resizeBlur() { blurChecks++; return true; }, _bindCompositeLayers() { return [0, 0, 1, 1]; },
    _compositePaint() { compositesQueued++; return null; },
});
for (const dimensions of [[0, 0], [1920, 0], [NaN, 1080], [Infinity, 1080], [1, 1], [1280, 720]]) {
    [shaderW, shaderH] = dimensions;
    target.vfunc_paint_target({}, {});
    assert.equal(compositesQueued, 0, 'stale shader resolution must never scale a mask across the monitor');
    assert.equal(blurChecks, 0, 'no blur work for an unpaintable capture');
}
[shaderW, shaderH] = [1919.75, 1080];
target.vfunc_paint_target({}, {});
assert.equal(compositesQueued, 1, 'normal fractional logical rounding still paints');

const prepareStart = src.indexOf('    _preparePaint() {');
const prepareEnd = src.indexOf('    _captureLayout(srcTex) {', prepareStart);
const PipelineEffect = new Function('return class {' + src.slice(prepareStart, prepareEnd) + '}')();
for (const failAt of ['install shader', 'seed uniforms']) {
    let attempts = 0;
    const pipelines = {
        initialize() {
            attempts++;
            this.downsample = {}; this.upsample = {}; this.composite = {};
            if (attempts === 1 && failAt === 'install shader') throw Error(failAt);
        },
        clear() { this.downsample = this.upsample = this.composite = null; },
    };
    const effect = Object.assign(new PipelineEffect(), {
        _shadersLoaded: true, _pipelineFailures: 0, _pipelines: pipelines, _blur: {},
        _getCoglContext() { return {}; },
        _uniforms: {attach(pipeline) {
            if (pipeline && attempts === 1 && failAt === 'seed uniforms') throw Error(failAt);
        }},
    });
    assert.equal(effect._preparePaint(), false);
    assert.equal(effect._preparePaint(), true);
    assert.equal(attempts, 2, 'the next paint must fully initialize after failure to ' + failAt);
}
console.log('GPU startup resolution and incomplete pipeline regressions PASS');

const shaderCode = await readFile(new URL('rendering/shaderSource.js', root), 'utf8');
const splitShader = new Function(shaderCode.replace(/^export /gm, '') + '\nreturn splitShader;')();
const pipelinesCode = await readFile(new URL('rendering/pipelines.js', root), 'utf8');
const Pipelines = new Function('splitShader', 'Cogl', pipelinesCode.replace(/^import .*;$/gm, '')
    .replace(/^export /gm, '') + '\nreturn ShaderPipelines;')(splitShader, {
        SnippetHook: {FRAGMENT: 1}, Snippet: {new() { return {set_replace() {}}; }},
    });
let attached = 0;
const bundle = new Pipelines();
bundle.composite = {add_snippet() { attached++; }};
for (const source of ['', 'uniform float bright;', 'void main() {}', 'void main() {']) {
    bundle._glassSource = source;
    assert.throws(() => bundle._loadCompositeShader(), /shader/i,
        'an unreadable mask must not publish an unmasked Cogl pipeline');
}
bundle._glassSource = 'void main() { cogl_color_out = vec4(0.0); }';
bundle._loadCompositeShader();
assert.equal(attached, 1);
