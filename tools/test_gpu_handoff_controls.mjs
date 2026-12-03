import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(
    new URL('../gnome-shell/vliq@wonderer.tech/orbThemeRuntime.js', import.meta.url), 'utf8');
const begin = source.indexOf('    _publishRendererStatus(value) {');
const end = source.indexOf('\n    disable() {', begin);
const buildRuntime = new Function(
    'LiquidGlassIntegration', 'NativeCssIntegration', 'loadLiquidGlassVendorModules',
    'console', 'Main', 'global', 'return class {' + source.slice(begin, end) + '}');

function fixture(stage, baseline = 'native') {
    const events = [];
    class Native {
        async enable() { events.push('start native'); }
        disable() { events.push('retire native'); }
    }
    class GPU {
        async enable() { events.push('start gpu'); }
        disable() { events.push('retire gpu'); }
    }
    const Runtime = buildRuntime(GPU, Native, async () => events.push('import'),
        {warn() {}, log() {}}, {layoutManager: {}}, {});
    const runtime = new Runtime();
    const settings = {'renderer-backend': 'auto', 'renderer-runtime-status': ''};
    const old = baseline === 'native' ? new Native() : baseline === 'gpu' ? new GPU() : null;
    Object.assign(runtime, {
        _liquidGlassIntegration: old,
        _rendererGeneration: 0,
        _settings: {
            get_int: () => stage,
            get_string: key => settings[key],
            set_string: (key, value) => { settings[key] = value; },
        },
        _syncOrbTaskbarMode() { events.push('sync orb'); },
    });
    return {runtime, old, events, status: () => settings['renderer-runtime-status']};
}

test('stage 15 imports with the existing native renderer in place', async () => {
    const {runtime, old, events, status} = fixture(15);
    await runtime._switchRendererBackend();
    assert.equal(runtime._liquidGlassIntegration, old);
    assert.deepEqual(events, ['import']);
    assert.match(status(), /import-only complete/);
});

for (const baseline of ['cold', 'gpu']) {
    test('stage 15 skips an unavailable native baseline (' + baseline + ')', async () => {
        const {runtime, old, events, status} = fixture(15, baseline);
        await runtime._switchRendererBackend();
        assert.deepEqual(events, []);
        assert.equal(runtime._liquidGlassIntegration, old);
        assert.match(status(), /skipped.*Native CSS/i);
    });
}

test('stage 16 retires native and syncs the Orb without importing', async () => {
    const {runtime, events, status} = fixture(16);
    await runtime._switchRendererBackend();
    assert.deepEqual(events, ['retire native', 'sync orb']);
    assert.equal(runtime._liquidGlassIntegration, null);
    assert.match(status(), /teardown-only complete/);
});

test('stage 17 retires native, imports and syncs without starting the GPU', async () => {
    const {runtime, events, status} = fixture(17);
    await runtime._switchRendererBackend();
    assert.deepEqual(events, ['retire native', 'import', 'sync orb']);
    assert.equal(runtime._liquidGlassIntegration, null);
    assert.match(status(), /combined complete/);
});

test('stage 0 identifies the import-only integration boundary', async () => {
    const {runtime, status} = fixture(0);
    await runtime._switchRendererBackend();
    assert.match(status(), /stage 0.*import.only/i);
});

test('the remaining diagnostic integrations report their activation boundary', async () => {
    for (let stage = 1; stage <= 14; stage++) {
        const {runtime, status} = fixture(stage);
        await runtime._switchRendererBackend();
        assert.match(status(), new RegExp('stage ' + stage + '\\b', 'i'));
    }
});

test('normal Auto startup retains the selected renderer status', async () => {
    const {runtime, events, status} = fixture(-1, 'cold');
    await runtime._switchRendererBackend();
    assert.deepEqual(events, ['start gpu', 'sync orb']);
    assert.equal(status(), 'Auto: Liquid/Frosted GPU renderer');
});
