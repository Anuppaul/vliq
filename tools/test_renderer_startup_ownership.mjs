import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const dock = await readFile(
    new URL('../gnome-shell/vliq@wonderer.tech/liquidGlassDock.js', import.meta.url), 'utf8');
const enable = dock.slice(dock.indexOf('    async enable() {'),
    dock.indexOf('    _ensureFullGlassOpticsProfile() {'));
const disable = dock.slice(dock.indexOf('    disable() {'), dock.lastIndexOf('\n}'));
const debugKey = Symbol('renderer startup ownership');

function integration(failure, upstreamActive) {
    const released = [];
    const failAt = step => {
        if (failure === step)
            throw new Error(step);
    };
    const vendor = {
        root: 'vendor',
        Logger: class {
            constructor() { failAt('logger'); }
            cleanup() { released.push('own logger'); }
        },
        setUtilsLogger(logger) { if (!logger) released.push('shared logger'); },
        stopGlassRingSampler() { released.push('sampler'); },
        adaptiveColorTweener: {stopAll() { released.push('animations'); }},
        destroySharedBackgroundSource() { released.push('background'); },
        releaseAllClonedWindowActors() { released.push('clones'); },
    };
    const bindings = {
        loadLiquidGlassVendorModules: async () => vendor,
        canonicalVendorRoot: () => vendor.root,
        validateVendorApi() { failAt('validation'); },
        createLiquidGlassSettings() { failAt('settings'); return {}; },
        activeUpstreamExtensionRoot: () => upstreamActive ? vendor.root : null,
        DEBUG_STATE_KEY: debugKey,
        console: {log() {}, warn() {}},
    };
    const Runtime = new Function(...Object.keys(bindings),
        'return class {' + enable + disable + '}')(...Object.values(bindings));
    const runtime = Object.assign(new Runtime(), {
        _nativeDashEntries: [],
        _ensureFullGlassOpticsProfile() {},
        _applyFrostedCrystalSettings() {},
        _loadStylesheet() {},
        _syncMilkyAppearanceClass() {},
        _setupTopPanelGlass() { failAt('panel'); },
        _stopShaderHealthWatch() {},
        _stopDumpLoop() {},
    });
    return {runtime, released};
}

for (const step of ['validation', 'settings', 'logger']) {
    test('startup failure during ' + step + ' leaves existing renderer resources alone', async () => {
        const {runtime, released} = integration(step, true);
        const owner = {};
        globalThis[debugKey] = owner;
        try {
            await assert.rejects(runtime.enable(), {message: step});
            runtime.disable();
            runtime.disable();
            assert.equal(globalThis[debugKey], owner);
            assert.deepEqual(released, []);
        } finally {
            delete globalThis[debugKey];
        }
    });
}

for (const upstreamActive of [false, true]) {
    const mode = upstreamActive ? 'upstream' : 'standalone';
    test('partial ' + mode + ' setup releases only owned resources once', async () => {
        const {runtime, released} = integration('panel', upstreamActive);
        await assert.rejects(runtime.enable(), {message: 'panel'});
        runtime.disable();
        runtime.disable();
        assert.deepEqual(released, upstreamActive ? ['own logger'] :
            ['sampler', 'animations', 'background', 'clones', 'shared logger', 'own logger']);
    });
}
