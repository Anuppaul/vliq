import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const root = new URL('../gnome-shell/vliq@wonderer.tech/', import.meta.url);
const [dock, popup, css, notification] = await Promise.all(
    ['liquidGlassDock.js', 'popupGlass.js', 'runtime.css', 'notificationGlass.js'].map(
        name => readFile(new URL(name, root), 'utf8')));
assert.doesNotMatch(dock, /barFilterOpacity\.toFixed/, 'dock wrappers must not stack translucent fills');
assert.doesNotMatch(dock, /filterOpacity\.toFixed\(3\)/, 'GPU shell cards must not receive a second white veil');
assert.doesNotMatch(popup, /root\.add_child\(filterLayer\)|this\._filterLayer/, 'popup shader must be the only outer material');
assert.match(dock, /buildMilkyAppearanceCss\(state\)/, 'Milky paint stays independent');
assert.match(popup, /vliq-quick-first-paint/, 'first-paint fallback retained');
assert.match(css, /vliq-native-panel-liquid-ready/, 'native panel readiness fallback retained');
assert.doesNotMatch(notification, /\bfilterLayer\b|vliq-notification-white-filter/, 'notification shader must own the entire material');
console.log('Single glass material regression PASS');

const spotlight = await readFile(new URL('spotlightGlass.js', root), 'utf8');
const start = spotlight.indexOf('    attach(target, resultsTarget, hostLayer) {');
const end = spotlight.indexOf('    _createLayer() {', start);
assert.ok(start >= 0 && end > start);
const SpotlightAttach = new Function('SPOTLIGHT_GLASS_ENTRY_CLASS',
    'SPOTLIGHT_GLASS_RESULTS_CLASS', 'return class {' + spotlight.slice(start, end) + '}')('entry', 'results');
const nativeSpotlight = Object.assign(new SpotlightAttach(), {
    _enabled: true, _root: null, _signals: [], allocations: 0,
    _detachTarget() {}, _createLayer() { this.allocations++; },
    _regions() { return []; }, _applyAppearance() {}, _syncLoopState() {},
});
const widget = {visible: true, mapped: true, connect() { return 1; }, add_style_class_name() {}};
assert.equal(nativeSpotlight.attach(widget, widget, widget), true);
assert.equal(nativeSpotlight.allocations, 0, 'native-only Spotlight must allocate zero shader scenes');
console.log('Native Spotlight allocation regression PASS');

const orb = await readFile(new URL('orbGlass.js', root), 'utf8');
const sampleStart = orb.indexOf('    _maybeSampleGlyph() {');
const sampleEnd = orb.indexOf('    cleanup() {', sampleStart);
assert.ok(sampleStart >= 0 && sampleEnd > sampleStart);
const OrbSample = new Function('VLIQ_GLASS_ADAPTERS', 'GLib', 'finiteRect',
    'return class {' + orb.slice(sampleStart, sampleEnd) + '}')(
    {orb: {adaptiveText: true}}, {get_monotonic_time: () => 10000000}, () => false);
const hiddenOrb = Object.assign(new OrbSample(), {
    _orbFace: {visible: false, mapped: false}, _orbGlyph: {},
    _lastSampleUs: 0, reads: 0,
    _vendor: {getTransformedRect() {hiddenOrb.reads++; return null;}},
});
hiddenOrb._maybeSampleGlyph();
assert.equal(hiddenOrb.reads, 0, 'hidden Orb must not request screenshot geometry');
hiddenOrb._orbFace = {visible: true, mapped: true, opacity: 255};
hiddenOrb._maybeSampleGlyph();
assert.equal(hiddenOrb.reads, 1, 'visible Orb keeps normal adaptive contrast');
console.log('Orb hidden sampling regression PASS');

const effectSource = await readFile(new URL('vendor/liquid-glass/dist/liquidEffect.js', root), 'utf8');
const paintStart = effectSource.indexOf('    vfunc_paint_target(_paintNode, paintContext) {');
const paintEnd = effectSource.indexOf('    _notePaint() {', paintStart);
assert.ok(paintStart >= 0 && paintEnd > paintStart);
class RawPaint { vfunc_paint_target() { this.rawPaints++; } }
const CaptureEffect = new Function('RawPaint', 'frameSerialIsLive', 'ensureFrameSerialHook',
    'frameSerial', 'isLiveGlassEffect', 'return class extends RawPaint {' +
    effectSource.slice(paintStart, paintEnd) + '}')(RawPaint, () => true, () => {}, 1, () => false);
for (const owner of ['vliq-popup', 'vliq-panel-local', 'dock', 'application']) {
    for (const failure of ['prepare', 'texture', 'resize']) {
        const effect = Object.assign(new CaptureEffect(), {
            rawPaints: 0, _owner: owner, _notePaint() {}, _runLiveGeometryHook() {},
            _preparePaint() { return failure !== 'prepare'; },
            get_texture() { return failure === 'texture' ? null : {}; },
            _captureLayout() { return {srcUV: [0, 0, 1, 1]}; },
            _blurReuse() { return {}; }, _cropSource(_node, tex) { return tex; },
            _resizeBlur() { return false; },
        });
        effect.vfunc_paint_target({}, {});
        assert.equal(effect.rawPaints, owner === 'application' ? 1 : 0,
            owner + ' raw capture fallback on ' + failure);
    }
}
console.log('Raw capture fallback regression PASS');

const preferences = await readFile(new URL('prefs.js', root), 'utf8');
assert.doesNotMatch(preferences, /settings, '(?:date-menu-)?glass-filter-opacity'/,
    'removed filter must not expose a no-op control');
const syncStart = dock.indexOf('    _setupSharedCardAppearanceSync() {');
const syncEnd = dock.indexOf('    _cleanupSharedCardAppearanceSync()', syncStart);
assert.ok(syncStart >= 0 && syncEnd > syncStart);
assert.doesNotMatch(dock.slice(syncStart, syncEnd), /'(?:date-menu-)?glass-filter-opacity'/,
    'retired setting must not schedule a renderer refresh');
console.log('Retired overlay settings regression PASS');

const notificationSource = await readFile(new URL('notificationGlass.js', root), 'utf8');
const pendingStart = notificationSource.indexOf('    _queueAttach(actor) {');
const pendingEnd = notificationSource.indexOf('    updateAppearance(', pendingStart);
assert.ok(pendingStart >= 0 && pendingEnd > pendingStart, 'notification attach queue must support cancellation');
const queued = new Map();
let nextId = 0;
const glib = {
    PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
    idle_add(_priority, fn) { queued.set(++nextId, fn); return nextId; },
    source_remove(id) { queued.delete(id); }
};
const AttachQueue = new Function('GLib', 'return class {' +
    notificationSource.slice(pendingStart, pendingEnd) + '}')(glib);
const bin = {};
let attached = 0;
const q = Object.assign(new AttachQueue(), {
    _enabled: true, _bannerBin: bin, _pendingAttaches: new Map(),
    _materials: new Map(), _attach() { attached++; }
});
const actor = {get_parent: () => bin};
q._queueAttach(actor);
q._queueAttach(actor);
assert.equal(queued.size, 1, 'duplicate child notifications coalesce');
q._cancelPendingAttach(actor);
assert.equal(queued.size, 0);
q._queueAttach(actor);
let fn = [...queued.values()][0];
queued.clear();
fn();
assert.equal(attached, 1);
assert.equal(q._pendingAttaches.size, 0);
q._queueAttach(actor);
q._cancelAllPendingAttaches();
assert.equal(queued.size, 0, 'cleanup cancels all pending work');
assert.equal(q._pendingAttaches.size, 0);
console.log('Notification attach lifecycle regression PASS');

const healthStart = dock.indexOf('    _watchShaderHealth() {');
const healthEnd = dock.indexOf('    refreshAdaptiveText()', healthStart);
assert.ok(healthStart >= 0 && healthEnd > healthStart);
let checkHealth;
const healthGlib = {
    PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
    timeout_add(_priority, _ms, fn) {checkHealth = fn; return 1;}
};
const Health = new Function('GLib', 'console', 'return class {' +
    dock.slice(healthStart, healthEnd) + '}')(healthGlib, {warn() {}});
const healthyEffect = {_shadersLoaded: true, _pipelines: {composite: {}}, _diagCompositedPaintCount: 1};
const failures = [];
const health = Object.assign(new Health(), {
    _enabled: true, _shaderHealthWatchId: 0, _shaderHealthReported: false,
    _onRendererFailure(error) {failures.push(error);},
    _vliqSettings: {get_string: () => 'liquid'},
    _topPanelIslands: {_regions: [
        {surface: {_effect: healthyEffect, _material: {mapped: true, opacity: 255}}},
        {surface: {_effect: {_shadersFailed: true}, _material: {mapped: true, opacity: 255}}},
    ]},
    _nativeDashEntries: [],
});
health._watchShaderHealth();
assert.equal(checkHealth(), false);
assert.equal(failures.length, 1, 'a healthy first region must not mask a failed second region');
console.log('Multi-region shader health regression PASS');

const allocationStart = notificationSource.indexOf('    _attach(actor) {');
const allocationEnd = notificationSource.indexOf('    _resolveBannerRoot(actor) {', allocationStart);
assert.ok(allocationStart >= 0 && allocationEnd > allocationStart);
const NotificationAttach = new Function('Main', 'VLIQ_GLASS_ADAPTERS', 'console',
    'return class {' + notificationSource.slice(allocationStart, allocationEnd) + '}')(
    {layoutManager: {uiGroup: {}}}, {notificationBanner: {}}, {error() {}});
const original = 'color: red;';
const banner = {
    style: original, classes: new Set(),
    get_style() {return this.style;}, set_style(style) {this.style = style;},
    add_style_class_name(name) {this.classes.add(name);},
    remove_style_class_name(name) {this.classes.delete(name);},
};
const notificationManager = Object.assign(new NotificationAttach(), {
    _enabled: true, _materials: new Map(),
    _readCornerRadius: () => 10, _resolveBannerRoot: () => null,
    _vendor: {UnpickableActor: class {constructor() {throw Error('allocation failed');}}},
});
assert.doesNotThrow(() => notificationManager._attach(banner));
assert.equal(banner.style, original, 'GPU allocation failure preserves native banner paint');
assert.equal(banner.classes.size, 0);
assert.equal(notificationManager._materials.size, 0);
console.log('Notification allocation rollback regression PASS');

for (const name of ['panelGlass.js','popupGlass.js','notificationGlass.js','orbGlass.js',
    'overviewCloseGlass.js','spotlightGlass.js','shellCards.js','overviewSearchGlass.js']) {
    const code = await readFile(new URL(name, root), 'utf8');
    assert.match(code, /(material|liquidBox)\.connect\?\.\('destroy', \(\) => effect\.cleanup\?\.\(\)\);\s*\1\.add_effect\(effect\)/,
        name + ' must release effect registration and GPU resources on actor teardown');
}
const cleanupStart = effectSource.indexOf('    cleanup() {');
const cleanupEnd = effectSource.indexOf('\n    /**', cleanupStart);
const loadStart = effectSource.indexOf('    async _loadAllShadersAsync() {');
const loadEnd = effectSource.indexOf('\n    /**', loadStart);
assert.ok(cleanupStart >= 0 && cleanupEnd > cleanupStart && loadStart >= 0 && loadEnd > loadStart);
let captureRemovals = 0, effectRemovals = 0, repaints = 0;
const ResourceEffect = new Function('unregisterCaptureOwner','unregisterGlassEffect','GLib',
    'return class {' + effectSource.slice(cleanupStart, cleanupEnd) +
    effectSource.slice(loadStart, loadEnd) + '}')(
    () => captureRemovals++, () => effectRemovals++, {get_monotonic_time: () => 1});
for (let cycle = 0; cycle < 100; cycle++) {
    let finishLoad, clears = 0;
    const resource = Object.assign(new ResourceEffect(), {
        _cleanedUp: false, _registeredCaptureTex: {}, _liveGeometryHook() {},
        _pipelines: {load: () => new Promise(resolve => {finishLoad = resolve;}), clear() {clears++;}},
        _material: {clear() {clears++;}}, _blur: {clear() {clears++;}},
        _crop: {clear() {clears++;}}, _passes: {clear() {clears++;}}, _uniforms: {clear() {clears++;}},
        queue_repaint() {repaints++;}, get_actor() {throw Error('stale actor access');},
    });
    const pending = resource._loadAllShadersAsync();
    resource.cleanup();
    resource.cleanup();
    finishLoad();
    await pending;
    assert.equal(clears, 6);
    assert.equal(resource._liveGeometryHook, null);
    assert.equal(resource._registeredCaptureTex, null);
    assert.notEqual(resource._shadersLoaded, true);
}
assert.equal(captureRemovals, 100);
assert.equal(effectRemovals, 100);
assert.equal(repaints, 0, 'late async shader completion must not repaint disposed actors');
console.log('100-cycle effect teardown and asynchronous load regression PASS');

const adaptive = await readFile(new URL('sharedAdaptiveText.js', root), 'utf8');
const fixedStart = adaptive.indexOf('    _fixedPanelPolarity() {');
const fixedEnd = adaptive.indexOf('    async _sampleEntries(', fixedStart);
assert.ok(fixedStart >= 0 && fixedEnd > fixedStart);
const panelActor = {classes: new Set(), has_style_class_name(n) {return this.classes.has(n);}};
const group = {classes: new Set(), has_style_class_name(n) {return this.classes.has(n);}};
const Adaptive = new Function('Main', 'finiteRect', 'return class {' +
    adaptive.slice(fixedStart, fixedEnd) + '}')({panel: panelActor, layoutManager: {uiGroup: group}}, () => true);
let reads = 0;
const adaptiveManager = Object.assign(new Adaptive(), {
    _targets: new Map([[panelActor, {kind: 'panel'}]]), _rootVisible: () => true,
    _vendor: {getTransformedRect() {reads++; return [0,0,1920,44];}}
});
assert.equal(adaptiveManager._visibleEntries('panel').length, 1);
group.classes.add('vliq-global-milky');
assert.equal(adaptiveManager._fixedPanelPolarity(), false);
assert.equal(adaptiveManager._visibleEntries('panel').length, 0);
panelActor.classes.add('vliq-bottom-taskbar');
assert.equal(adaptiveManager._fixedPanelPolarity(), true);
assert.equal(adaptiveManager._visibleEntries('panel').length, 0);
group.classes.clear();
panelActor.classes.add('vliq-system-dark-taskbar');
assert.equal(adaptiveManager._fixedPanelPolarity(), true);
assert.equal(adaptiveManager._visibleEntries('panel').length, 0);
panelActor.classes.clear();
assert.equal(adaptiveManager._visibleEntries('panel').length, 1);
assert.equal(reads, 2, 'fixed panels do not read screenshot geometry');
console.log('Fixed panel sampling isolation PASS');

const orbRuntime = await readFile(new URL('orbThemeRuntime.js', root), 'utf8');
const scanStart = orbRuntime.indexOf('    _collectDockPreviewContainers() {');
const scanEnd = orbRuntime.indexOf('    _dockPreviewSide(', scanStart);
let captureReads = 0;
const node = (name, children = []) => ({get_name: () => name, get_children: () => children});
const nativeDock = node('dashtodockDashContainer');
const captureRoot = {get_name: () => 'vliq-popup-glass-root',
    get_children() {captureReads++; return [node('dashtodockDashContainer')];}};
const vendorRoot = {get_name: () => 'lg-dock-background',
    get_children() {captureReads++; return [node('dashtodockDashContainer')];}};
const uiRoot = node('uiGroup', [captureRoot, vendorRoot, node('native-wrapper', [nativeDock])]);
const Scanner = new Function('Main','global','return class {' +
    orbRuntime.slice(scanStart, scanEnd) + '}')({layoutManager:{uiGroup:uiRoot}}, {window_group:{}});
assert.deepEqual(new Scanner()._collectDockPreviewContainers(), [nativeDock]);
assert.equal(captureReads, 0, 'native Dock scan never walks managed capture trees');
console.log('Dock discovery capture-tree pruning PASS');
