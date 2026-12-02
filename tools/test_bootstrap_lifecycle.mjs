import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return {promise, resolve, reject};
}
const errors = [];
const log = error => errors.push(error);
const source = await read('gnome-shell/vliq@wonderer.tech/extension.js');
const Bootstrap = new Function('Extension', 'logError', source
    .replace(/^import .*;$/gm, '')
    .replace(/^export const /gm, 'const ')
    .replace('export default class', 'return class'))(class {}, log);
function settings(revision) {
    const values = new Map([['runtime-revision', revision]]);
    const signals = new Map();
    return {
        values, signals,
        set_string(key, value) { values.set(key, value); },
        get_string(key) { return values.get(key); },
        connect(_name, callback) { signals.set(1, callback); return 1; },
        disconnect(id) { assert.ok(signals.delete(id)); },
    };
}
function fixture() {
    const ext = new Bootstrap();
    const loads = [], plans = [], styles = new Set();
    ext.getSettings = () => ext.session;
    ext._readBootstrapRevision = () => ext.marker ?? Promise.resolve('marker');
    ext._resolveRuntime = revision => ({revision, styleFile: revision, moduleFile: revision, warning: ''});
    ext._importRuntime = async revision => {
        loads.push(revision);
        const plan = plans.shift();
        if (plan?.importGate) await plan.importGate.promise;
        return {default: class {
            enable() { if (plan) plan.enabled = (plan.enabled ?? 0) + 1; return plan?.enableGate?.promise; }
            disable() { if (plan) plan.disabled = (plan.disabled ?? 0) + 1; }
        }};
    };
    ext._loadStyle = style => {
        assert.ok(!styles.has(style), 'duplicate stylesheet load');
        styles.add(style);
        return style;
    };
    ext._unloadStyle = style => {
        if (style) assert.ok(styles.delete(style), 'unowned stylesheet unload');
    };
    return {ext, plans, styles, loads};
}
// Old marker callback cannot bind a second signal to the new session.
{
    const {ext, loads, styles} = fixture();
    const marker = deferred();
    ext.session = settings('old');
    ext.marker = marker.promise;
    const old = ext.enable();
    ext.disable();
    ext.marker = null;
    ext.session = settings('new');
    await ext.enable();
    marker.resolve('stale');
    await old;
    assert.deepEqual(loads, ['new']);
    assert.equal(ext.session.values.get('bootstrap-loaded-revision'), 'marker');
    assert.equal(ext.session.signals.size, 1);
    ext.disable();
    assert.equal(styles.size, 0);
}
// Stale import rejection cannot overwrite current session status.
{
    const {ext, plans, loads} = fixture();
    const importGate = deferred();
    plans.push({importGate});
    ext.session = settings('old');
    const old = ext.enable();
    await flush();
    ext.disable();
    ext.session = settings('new');
    const next = ext.enable();
    importGate.reject(Error('stale import'));
    await Promise.all([old, next]);
    assert.deepEqual(loads, ['old', 'new']);
    assert.equal(ext.session.values.get('runtime-error'), '');
    ext.disable();
}
// Pending runtime is cancelled synchronously, and styles are never shared.
{
    const {ext, plans, styles, loads} = fixture();
    const plan = {enableGate: deferred()};
    plans.push(plan);
    ext.session = settings('same');
    const old = ext.enable();
    await flush();
    assert.equal(plan.enabled, 1);
    ext.disable();
    assert.equal(plan.disabled, 1);
    assert.equal(styles.size, 0);
    ext.session = settings('same');
    const next = ext.enable();
    await flush();
    assert.deepEqual(loads, ['same']);
    plan.enableGate.resolve();
    await Promise.all([old, next]);
    assert.equal(plan.disabled, 1);
    assert.equal(styles.size, 1);
    ext.disable();
    assert.equal(styles.size, 0);
}
// Current failure rolls back; superseded failure must not roll back.
{
    const {ext, plans, styles} = fixture();
    const first = {};
    plans.push(first);
    ext.session = settings('base');
    await ext.enable();
    const fail = deferred();
    plans.push({enableGate: fail});
    ext.session.values.set('runtime-revision', 'bad');
    ext.session.signals.get(1)();
    await flush();
    fail.reject(Error('bad runtime'));
    await ext._reloadPromise;
    assert.equal(ext._runtimeRevision, 'base');
    assert.equal(first.enabled, 2);
    assert.deepEqual([...styles], ['base']);
    assert.match(ext.session.values.get('runtime-error'), /bad runtime/);
    const gate = deferred();
    plans.push({enableGate: gate});
    ext.session.values.set('runtime-revision', 'stale');
    ext.session.signals.get(1)();
    await flush();
    ext.session.values.set('runtime-revision', 'latest');
    ext.session.signals.get(1)();
    gate.reject(Error('stale failure'));
    await ext._reloadPromise;
    assert.equal(ext._runtimeRevision, 'latest');
    assert.deepEqual([...styles], ['latest']);
    assert.equal(first.enabled, 2);
    ext.disable();
}
const storeSource = await read('tools/ego/extension.js');
let verbose = false;
class Runtime {
    enable() { this.starts = (this.starts ?? 0) + 1; return this.startup.promise; }
    disable() { this.stops = (this.stops ?? 0) + 1; }
    getSettings() { if (this.settingsError) throw this.settingsError; return this.session; }
}
const Store = new Function('VLIQRuntime', 'resetStoreLogging', 'setStoreLogging', 'storeException',
    storeSource.replace(/^import .*;$/gm, '').replace('export default class', 'return class')
)(Runtime, () => { verbose = false; }, value => {verbose = value;}, log);
const storeSettings = () => Object.assign(settings('base'), {get_boolean: () => true});
{
    const ext = new Store();
    ext.session = storeSettings();
    ext.startup = deferred();
    ext.enable();
    ext.enable();
    assert.equal(ext.starts, 1);
    assert.equal(verbose, true);
    const staleSignal = ext.session.signals.get(1);
    const oldStartup = ext.startup;
    ext.disable();
    staleSignal();
    assert.equal(verbose, false);
    ext.session = storeSettings();
    ext.startup = deferred();
    ext.enable();
    oldStartup.reject(Error('obsolete startup'));
    await flush();
    assert.equal(ext.stops, 1);
    assert.equal(ext._storeEnabled, true);
    ext.startup.reject(Error('active startup failed'));
    await flush();
    assert.equal(ext.stops, 2);
    assert.equal(ext._storeEnabled, false);
    assert.equal(ext.session.signals.size, 0);
    assert.equal(verbose, false);
    assert.equal(errors.at(-1).message, 'active startup failed');
    ext.disable();
    assert.equal(ext.stops, 2);
}
{
    const ext = new Store();
    ext.settingsError = Error('schema missing');
    assert.throws(() => ext.enable(), /schema missing/);
    assert.equal(ext.stops, undefined);
    assert.equal(ext._storeEnabled, false);
}
const logging = await read('tools/ego/storeLogging.js');
const reports = [];
let now = 10000;
const logger = new Function('console', 'Date', logging.replace(/^export /gm, '') +
    '\nreturn {storeWarn, storeError, storeLog, storeException, setStoreLogging, resetStoreLogging, reported};')({
        warn: (...args) => reports.push(args),
        error: (...args) => reports.push(args),
        log: (...args) => reports.push(args),
    }, {now: () => now});
logger.storeWarn({toString() { throw Error('bad conversion'); }});
logger.storeWarn('x'.repeat(10000));
logger.storeWarn('x'.repeat(10000));
assert.equal(reports.length, 2);
assert.ok([...logger.reported].every(key => key.length <= 512));
for (let i = 0; i < 200; i++) logger.storeError(i);
assert.equal(reports.length, 128);
logger.resetStoreLogging();
logger.storeError('new session');
assert.equal(reports.length, 129);
logger.storeException(new Error('private window title'), 'sensitive context');
assert.ok(!JSON.stringify(reports).includes('private window title'));
assert.ok(![...logger.reported].some(key => key.includes('sensitive context')));
logger.setStoreLogging(true);
const beforeVerbose = reports.length;
for (let i = 0; i < 200; i++)
    logger.storeLog('x'.repeat(10000));
assert.equal(reports.length - beforeVerbose, 60);
assert.ok(reports.slice(beforeVerbose).every(args => args[0].length <= 512));
logger.storeError('bounded warning');
assert.equal(reports.length - beforeVerbose, 60);
now += 10000;
logger.storeError('new window');
assert.equal(reports.length - beforeVerbose, 61);
logger.resetStoreLogging();
logger.storeLog('not enabled');
assert.equal(reports.length - beforeVerbose, 61);
console.log('Bootstrap epochs, reload serialization, rollback, Store startup and logging PASS.');
