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
assert.match(prefs, /'Native Glass \(GNOME blur\)'/);
assert.match(prefs, /'Native CSS \(no VLIQ shaders\)'/);
assert.match(installer, /"nativeCssIntegration\.js"/);
assert.match(release, /"nativeCssIntegration\.js"/);
assert.match(distEffect, /this\._shadersFailed = true/);
assert.match(sourceEffect, /this\._shadersFailed = true/);
assert.match(distEffect, /this\._pipelineFailures >= 3/);
assert.doesNotMatch(runtime, /new LiquidGlassIntegration\(/);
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
assert.equal(guards, 1);
assert.equal(nativeBackend.isBottomTaskbarActive(), true);
assert.equal(topbarOptions.getDockEntries().length, 1,
    'reuse Ubuntu Dock rather than creating another dock');
interfaceSettings.color = 'prefer-dark';
listeners.get(21)();
assert.equal(host.classes.has('vliq-native-css-dark'), true);
let launches = 0;
nativeBackend.setBottomTaskbarLauncher(() => launches++);
nativeBackend._topPanelIslands.launcher();
assert.equal(launches, 1);
nativeBackend.disable();
assert.equal(host.classes.has('vliq-native-css'), false);
assert.equal(host.classes.has('vliq-native-css-dark'), false);
assert.equal(cleanupCalls, 1);
assert.equal(guards, 0);
assert.equal(listeners.size, 0);
nativeBackend.disable();
assert.equal(cleanupCalls, 1, 'cleanup is idempotent');

// Both persisted choices route only to the native backend.
const begin = runtime.indexOf('    _publishRendererStatus(value) {');
const end = runtime.indexOf('\n    disable() {', begin);
class FakeNative {
    constructor(opts){this.opts=opts;this.disables=0;}
    async enable(){if (gate) await gate; if (fails) throw Error('native failed');}
    disable(){this.disables++;}
}
let gate=null, fails=false;
const Runtime = new Function('NativeCssIntegration','console',
    'return class Runtime {\n'+runtime.slice(begin,end)+'\n}')(FakeNative,{warn(){}});
function makeRuntime(selected='auto'){
    const stored={'renderer-backend':selected,'glass-style':'frosted'};
    const obj=new Runtime();
    Object.assign(obj,{_rendererGeneration:0,_rendererSwitchPromise:Promise.resolve(),
        _settings:{get_string:k=>stored[k],set_string:(k,v)=>stored[k]=v},
        _syncOrbTaskbarMode(){}});
    return {obj,stored};
}
for (const selected of ['auto','native-css']) {
    const {obj,stored}=makeRuntime(selected);
    await obj._switchRendererBackend();
    assert.ok(obj._liquidGlassIntegration instanceof FakeNative);
    assert.equal(obj._liquidGlassIntegration.opts.nativeBlur,selected==='auto');
    assert.equal(stored['glass-style'],'frosted');
    assert.equal(stored['renderer-backend'],selected);
}
{
    const {obj,stored}=makeRuntime();
    let resolve;gate=new Promise(r=>resolve=r);
    const first=obj._switchRendererBackend();
    for(let i=0;i<8;i++)await Promise.resolve();
    const old=obj._startingBackend;
    assert.ok(old instanceof FakeNative);
    stored['renderer-backend']='native-css';
    const second=obj._switchRendererBackend();
    assert.equal(old.disables,1);
    gate=null;resolve();
    await Promise.all([first,second]);
    assert.equal(old.disables,1);
    assert.equal(obj._liquidGlassIntegration.opts.nativeBlur,false);
}
{
    const {obj,stored}=makeRuntime();fails=true;
    await obj._switchRendererBackend();fails=false;
    assert.equal(obj._liquidGlassIntegration,null);
    assert.match(stored['renderer-runtime-status'],/unavailable/);
}
assert.match(runtime, /this\._rendererSwitchPromise \?\?= Promise\.resolve\(\)/,
    'Store re-enable must retain the previous queue');
assert.match(runtime, /'changed::renderer-backend'/,
    'preferences must be observed before awaiting initial renderer');
console.log('Native CSS backend routing, no-shader path, GNOME dark state, Dock reuse, fallback, overlapping startup and cleanup PASS.');
