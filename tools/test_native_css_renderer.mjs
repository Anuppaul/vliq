import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root = new URL('../gnome-shell/vliq@wonderer.tech/', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');
const [native, runtime, topbar, panel, css, schema, prefs, installer,
    distEffect, sourceEffect, release, milkyPaint] = await Promise.all([
    'nativeCssIntegration.js', 'orbThemeRuntime.js', 'topBarIslands.js',
    'panelGlass.js', 'runtime.css',
    'schemas/org.gnome.shell.extensions.vliq.gschema.xml', 'prefs.js',
    '../install.sh', 'vendor/liquid-glass/dist/liquidEffect.js',
    'vendor/liquid-glass/src/liquidEffect.ts',
    '../../tools/build_ego_release.py', 'milkyPaint.js',
].map(read));

// Native mode must not depend on vendor imports, GLSL or framebuffer effects.
assert.doesNotMatch(native,
    /^\s*import[^\n]*\b(?:Cogl|liquidEffect|windowClones|ShaderPipelines)\b/m);
assert.doesNotMatch(native, /new\s+(?:LiquidEffect|WindowCloneManager|GLSLEffect)\b/);
assert.match(native, /forceCssOnly: true/);
assert.match(topbar, /if \(!this\._forceCssOnly\) \{\s*this\._stageSignal/);
assert.match(topbar, /cssOnly: this\._forceCssOnly/);
assert.match(topbar, /if \(region\.cssOnly\)\s*ready = false/);
assert.match(panel, /if \(this\._cssOnly\)\s*return true;/);
assert.match(schema, /name="renderer-backend" type="s"/);
assert.match(schema, /choice value="native-css"/);
assert.match(schema, /<default>'auto'<\/default>/);
assert.match(schema, /name="renderer-runtime-status" type="s"/);
assert.match(prefs, /'Auto \(GPU with fallback\)'/);
assert.match(prefs, /'Native CSS \(no VLIQ shaders\)'/);
assert.match(installer, /"nativeCssIntegration\.js"/);
assert.match(release, /"nativeCssIntegration\.js"/);
assert.match(distEffect, /this\._shadersFailed = true/);
assert.match(sourceEffect, /this\._shadersFailed = true/);
assert.match(distEffect, /this\._pipelineFailures >= 3/);
assert.match(runtime, /onRendererFailure: error =>/);
assert.match(css, /\.vliq-native-css \.popup-menu-content/);
assert.match(css, /\.vliq-native-css\.vliq-native-css-dark/);

// Active Quick Settings controls pair the theme's accent background
// with its accent foreground, even over the fixed light Milky popup.
for (const selector of [
    '.quick-toggle:checked StLabel',
    '.quick-toggle:checked StIcon',
    '.quick-toggle-menu-button:checked StIcon',
]) {
    const scoped = '.vliq-native-css .popup-menu-content.quick-settings ' + selector;
    const start = css.indexOf(scoped);
    assert.ok(start >= 0, 'missing checked Quick Settings color: ' + selector);
    const rule = css.slice(start, css.indexOf('}', start));
    assert.match(rule, /color:\s*-st-accent-fg-color\s*!important/);
}

// Run the same sensitivity callback that Preferences connects to GSettings.
const sensitivityStart = prefs.indexOf('        const syncModeControls = () => {');
const sensitivityEnd = prefs.indexOf('        syncModeControls();', sensitivityStart);
assert.ok(sensitivityStart >= 0 && sensitivityEnd > sensitivityStart,
    'Preferences has renderer-aware control sensitivity');
let mode = 'frosted';
let backend = 'auto';
let status = 'Auto: Liquid/Frosted GPU renderer';
const widgets = Array.from({length: 7}, () => ({
    sensitive: true,
    set_sensitive(value) {this.sensitive = value;},
}));
const syncModeControls = new Function(
    'settings', 'frost', 'glass', 'optics', 'dateMenu',
    'liveSceneFps', 'panelMenus', 'dock',
    prefs.slice(sensitivityStart, sensitivityEnd) + '\nreturn syncModeControls;'
)({get_string: key => ({
    'glass-style': mode,
    'renderer-backend': backend,
    'renderer-runtime-status': status,
})[key]}, ...widgets);
const sensitivity = () => {
    syncModeControls();
    return widgets.map(widget => widget.sensitive);
};
assert.deepEqual(sensitivity(), [true, true, true, true, true, true, true]);
mode = 'milky';
assert.deepEqual(sensitivity(), [false, false, false, false, false, true, true]);
mode = 'liquid';
assert.deepEqual(sensitivity(), [false, true, true, true, true, true, true]);
backend = 'native-css'; // The renderer status can still be GPU while switching.
assert.deepEqual(sensitivity(), Array(7).fill(false));
backend = 'auto';
status = 'Native CSS (shader unavailable: test)';
assert.deepEqual(sensitivity(), Array(7).fill(false));
status = 'Renderer unavailable: test';
assert.deepEqual(sensitivity(), Array(7).fill(false));
status = 'Auto: Liquid/Frosted GPU renderer';
assert.deepEqual(sensitivity(), [false, true, true, true, true, true, true]);

// Execute the shipped native integration, not a copy of its logic.
const nativeClass = native
    .replace(/^import[\s\S]*?;\s*$/gm, '')
    .replace(/^export\s+/gm, '');
const listeners = new Map();
const host = {
    classes: new Set(),
    add_style_class_name(name) {this.classes.add(name);},
    remove_style_class_name(name) {this.classes.delete(name);},
};
const nativeMain = {
    uiGroup: host,
    panel: {},
    layoutManager: {uiGroup: host},
    extensionManager: {
        lookup(uuid) {
            if (uuid !== 'ubuntu-dock@ubuntu.com') return null;
            return {stateObj: {dockManager: {_allDocks: [{
                dash: {_dashContainer: {name: 'ubuntu-icons'},
                    _background: {name: 'ubuntu-background'}},
            }]}}};
        },
    },
};
const interfaceSettings = {
    color: 'default',
    get_string() {return this.color;},
    connect(signal, fn) {listeners.set(21, fn);return 21;},
    disconnect(id) {listeners.delete(id);},
};
let topbarOptions, cleanupCalls = 0, guards = 0;
class MockTopBar {
    constructor(opts) {topbarOptions = opts;}
    setup() {return true;}
    cleanup() {cleanupCalls++;}
    updateAppearance() {}
    setLauncherCallback(callback) {this.launcher = callback;}
    isBottomTaskbarActive() {return true;}
    ownsBottomTaskbarChrome() {return true;}
}
class MockGuard {
    setup() {guards++;}
    cleanup() {guards--;}
}
const {MilkyActorPainter, milkyCardActors} =
    new Function(milkyPaint.replace(/^export /gm, '') +
        '\nreturn {MilkyActorPainter, milkyCardActors};')();
const NativeIntegration = new Function('Gio', 'Main', 'TopBarIslands',
    'FullscreenPanelChromeGuard', 'global', 'MilkyActorPainter',
    'milkyCardActors', nativeClass +
    '\nreturn NativeCssIntegration;')(
    {Settings: class {constructor() {return interfaceSettings;}}},
    nativeMain, MockTopBar, MockGuard, {display: {}},
    MilkyActorPainter, milkyCardActors
);
const nativeBackend = new NativeIntegration({vliqSettings: {}});
nativeBackend.enable();
assert.equal(topbarOptions.forceCssOnly, true);
assert.equal(topbarOptions.vendor, null);
assert.equal(topbarOptions.settings, null);
assert.equal(host.classes.has('vliq-native-css'), true);
assert.equal(host.classes.has('vliq-native-taskbar-dark'), false);
assert.equal(guards, 1);
assert.equal(nativeBackend.isBottomTaskbarActive(), true);
assert.equal(topbarOptions.getDockEntries().length, 1,
    'reuse Ubuntu Dock rather than creating another dock');
interfaceSettings.color = 'prefer-dark';
listeners.get(21)();
assert.equal(host.classes.has('vliq-native-css-dark'), true);
assert.equal(host.classes.has('vliq-native-taskbar-dark'), true);
interfaceSettings.color = 'default';
listeners.get(21)();
assert.equal(host.classes.has('vliq-native-taskbar-dark'), false);
interfaceSettings.color = 'prefer-dark';
listeners.get(21)();
assert.equal(host.classes.has('vliq-native-taskbar-dark'), true);
let launches = 0;
nativeBackend.setBottomTaskbarLauncher(() => launches++);
nativeBackend._topPanelIslands.launcher();
assert.equal(launches, 1);
nativeBackend.disable();
assert.equal(host.classes.has('vliq-native-css'), false);
assert.equal(host.classes.has('vliq-native-css-dark'), false);
assert.equal(host.classes.has('vliq-native-taskbar-dark'), false);
assert.equal(cleanupCalls, 1);
assert.equal(guards, 0);
assert.equal(listeners.size, 0);
nativeBackend.disable();
assert.equal(cleanupCalls, 1, 'cleanup is idempotent');

// Run the actual async runtime routing methods with controlled backends.
const begin = runtime.indexOf('    _publishRendererStatus(value) {');
const end = runtime.indexOf('\n    disable() {', begin);
assert.ok(begin >= 0 && end > begin);
const backendInstances = [];
let gpuFails = false;
let gpuConstructorFails = false;
let gpuGate = null;
let failDuringStartup = false;
let nativeGate = null;
let nativeFails = false;
class FakeGpu {
    constructor(opts) {
        if (gpuConstructorFails) throw Error('GPU constructor failed');
        this.opts = opts; this.disabled = false; this.disables = 0;
        backendInstances.push(this);
    }
    async enable() {
        if (failDuringStartup) this.opts.onRendererFailure('startup shader failure');
        if (gpuFails) throw Error('shader import failed');
        if (gpuGate) await gpuGate.promise;
    }
    disable() {this.disabled = true; this.disables++;}
    setBottomTaskbarLauncher(callback) {this.launcher = callback;}
}
class FakeNative {
    constructor() {this.disabled = false; this.disables = 0; backendInstances.push(this);}
    async enable() {
        if (nativeGate) await nativeGate.promise;
        if (nativeFails) throw Error('native startup failed');
    }
    disable() {this.disabled = true; this.disables++;}
    setBottomTaskbarLauncher(callback) {this.launcher = callback;}
}
const validVendor = {DashManager: class {}};
let importVendor = async () => validVendor;
const methods = new Function('LiquidGlassIntegration', 'NativeCssIntegration',
    'loadLiquidGlassVendorModules', 'validateVendorApi', 'console', 'return ({' + runtime.slice(begin, end).replace(
        /}\s*(_switchRendererBackend\()/, '}, $1') + '});')(
    FakeGpu, FakeNative, () => importVendor(), vendor => {
        if (!vendor?.DashManager)
            throw Error('incomplete renderer API');
    }, {warn() {}}
);
function makeRuntime(selected = 'auto') {
    const stored = {'renderer-backend': selected, 'glass-style': 'frosted',
        'renderer-runtime-status': ''};
    const obj = {
        _disabled: false, _rendererGeneration: 0,
        _rendererSwitchPromise: Promise.resolve(),
        _rendererFailureReason: '', _liquidGlassIntegration: null,
        _settings: {
            get_string: key => stored[key],
            set_string: (key, value) => {stored[key] = value;},
        },
        _showAllApps() {},
        _syncOrbTaskbarMode() {},
    };
    obj._publishRendererStatus = methods._publishRendererStatus;
    obj._switchRendererBackend = methods._switchRendererBackend;
    return {obj, stored};
}
{
    const {obj, stored} = makeRuntime('native-css');
    const before = backendInstances.length;
    await obj._switchRendererBackend();
    assert.equal(backendInstances.length, before + 1);
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative);
    assert.equal(stored['glass-style'], 'frosted',
        'CSS fallback MUST NOT overwrite Liquid/Frosted/Milky preference');
    assert.match(stored['renderer-runtime-status'], /Native CSS \(selected/);
}
{
    const {obj, stored} = makeRuntime();
    gpuFails = false;
    await obj._switchRendererBackend();
    const gpu = obj._liquidGlassIntegration;
    assert.ok(gpu instanceof FakeGpu);
    assert.match(stored['renderer-runtime-status'], /^Auto:/);
    // A late GLSL/Cogl compilation failure must replace the live GPU
    // backend after disabling it, never destroy actors inside shader paint.
    gpu.opts.onRendererFailure('Cogl unavailable');
    await obj._rendererSwitchPromise;
    assert.equal(gpu.disabled, true);
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative);
    assert.match(stored['renderer-runtime-status'], /shader unavailable/);
    assert.equal(stored['renderer-backend'], 'auto');
    assert.equal(stored['glass-style'], 'frosted');
    obj._rendererFailureReason = '';
    await obj._switchRendererBackend();
    assert.ok(obj._liquidGlassIntegration instanceof FakeGpu,
        'auto mode can retry GPU after a failure without schema rewrites');
}
{
    const {obj, stored} = makeRuntime();
    gpuFails = true;
    await obj._switchRendererBackend();
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative,
        'vendor startup exception must not remove native layout features');
    assert.match(stored['renderer-runtime-status'], /startup failed/);
    gpuFails = false;
    obj._disabled = true;
    obj._rendererGeneration++;
    const previous = obj._liquidGlassIntegration;
    await obj._switchRendererBackend();
    assert.equal(obj._liquidGlassIntegration, previous,
        'disable must prevent new async renderer initialization');
}
// Controlled startup races: test the actual routing code under overlapping
// requests, not independent happy-path backends.
const deferred = () => {
    let resolve;
    const promise = new Promise(r => {resolve = r;});
    return {promise, resolve};
};
const flush = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
};
for (const outcome of ['success', 'failure', 'incomplete', 'cancel']) {
    const {obj, stored} = makeRuntime('native-css');
    await obj._switchRendererBackend();
    const native = obj._liquidGlassIntegration;
    const loading = deferred();
    let imports = 0;
    importVendor = async () => {
        imports++;
        await loading.promise;
        if (outcome === 'failure')
            throw Error('module unavailable');
        return outcome === 'incomplete' ? {} : validVendor;
    };
    stored['renderer-backend'] = 'auto';
    const handoff = obj._switchRendererBackend();
    await flush();
    assert.equal(imports, 1);
    assert.equal(obj._liquidGlassIntegration, native, 'keep the original native chrome during import');
    assert.equal(native.disables, 0);
    let cancellation;
    if (outcome === 'cancel') {
        stored['renderer-backend'] = 'native-css';
        cancellation = obj._switchRendererBackend();
    }
    loading.resolve();
    await Promise.all([handoff, cancellation]);
    if (outcome === 'success') {
        assert.equal(native.disables, 1);
        assert.ok(obj._liquidGlassIntegration instanceof FakeGpu);
    } else {
        assert.equal(obj._liquidGlassIntegration, native);
        assert.equal(native.disables, 0);
        assert.match(stored['renderer-runtime-status'],
            outcome === 'cancel' ? /Native CSS.*selected/ : /Native CSS.*(module unavailable|incomplete renderer API)/);
    }
}
importVendor = async () => validVendor;
{
    const {obj, stored} = makeRuntime();
    gpuGate = deferred();
    const first = obj._switchRendererBackend();
    await flush();
    const gpu = obj._startingBackend;
    assert.ok(gpu instanceof FakeGpu);
    stored['renderer-backend'] = 'native-css';
    const second = obj._switchRendererBackend();
    assert.equal(gpu.disables, 1, 'superseded startup is cancelled immediately');
    assert.equal(obj._startingBackend, null);
    const before = backendInstances.length;
    await flush();
    assert.equal(backendInstances.length, before, 'new backend waits for prior startup settlement');
    gpu.opts.onRendererFailure('stale failure');
    gpuGate.resolve();
    gpuGate = null;
    await Promise.all([first, second]);
    assert.equal(gpu.disables, 1);
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative);
    assert.match(stored['renderer-runtime-status'], /selected/);
    assert.equal(obj._rendererFailureReason, '');
}
{
    const {obj, stored} = makeRuntime();
    failDuringStartup = true;
    await obj._switchRendererBackend();
    failDuringStartup = false;
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative);
    assert.match(stored['renderer-runtime-status'], /startup shader failure/);
    const failed = backendInstances.at(-2);
    const previous = obj._liquidGlassIntegration;
    failed.opts.onRendererFailure('obsolete GPU after fallback');
    await obj._rendererSwitchPromise;
    assert.equal(obj._liquidGlassIntegration, previous,
        'failed GPU callback cannot retire its CSS replacement');
}
{
    const {obj, stored} = makeRuntime();
    gpuConstructorFails = true;
    await obj._switchRendererBackend();
    gpuConstructorFails = false;
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative);
    assert.match(stored['renderer-runtime-status'], /startup failed/);
}
{
    const {obj, stored} = makeRuntime();
    gpuFails = true;
    nativeGate = deferred();
    const first = obj._switchRendererBackend();
    await flush();
    const fallback = obj._startingBackend;
    assert.ok(fallback instanceof FakeNative);
    stored['renderer-backend'] = 'native-css';
    const second = obj._switchRendererBackend();
    assert.equal(fallback.disables, 1);
    nativeGate.resolve();
    nativeGate = null;
    gpuFails = false;
    await Promise.all([first, second]);
    assert.equal(fallback.disables, 1);
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative);
    assert.notEqual(obj._liquidGlassIntegration, fallback);
    assert.match(stored['renderer-runtime-status'], /selected/);
}
{
    const {obj, stored} = makeRuntime('native-css');
    nativeFails = true;
    await obj._switchRendererBackend();
    assert.equal(obj._liquidGlassIntegration, null);
    assert.equal(obj._startingBackend, null);
    assert.match(stored['renderer-runtime-status'], /unavailable/);
    nativeFails = false;
    await obj._switchRendererBackend();
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative);
}
assert.match(runtime, /this\._rendererSwitchPromise \?\?= Promise\.resolve\(\)/,
    'Store re-enable must retain the previous queue');
assert.match(runtime, /'changed::renderer-backend'/,
    'preferences must be observed before awaiting initial renderer');
console.log('Native CSS backend routing, no-shader path, GNOME dark state, Dock reuse, fallback, overlapping startup and cleanup PASS.');
