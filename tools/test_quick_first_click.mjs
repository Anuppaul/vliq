import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Regression for the real shipped PopupGlassManager/PopupGlassSurface paths.
// No native input or animation may wait for expensive shader initialization.
const root = new URL('../gnome-shell/vliq@wonderer.tech/', import.meta.url);
const source = await readFile(new URL('popupGlass.js', root), 'utf8');
const css = await readFile(new URL('runtime.css', root), 'utf8');

const openStart = source.indexOf('        this._patchedOpen = function (...args) {');
const openEnd = source.indexOf('\n        this._patchedDestroy = function', openStart);
assert.ok(openStart >= 0 && openEnd > openStart);
const openBlock = source.slice(openStart, openEnd).trim();
const quickMenu = {isOpen: false};
const dateMenu = {isOpen: false};
const events = [];
const manager = {
    _enabled: true,
    _surfaces: new Map(),
    _originalOpen(...args) {
        events.push('GNOME-native-open');
        this.isOpen = true;
        return args[0] ?? 'opened';
    },
    _scheduleIdleAttach(menu) {
        events.push('idle-material-attach');
        assert.ok(menu === quickMenu || menu === dateMenu);
    },
    _scheduleDeferredAttach() {events.push('delayed-120ms-attach');},
    _cancelDeferredAttach() {events.push('cancel-deferred');},
    _cancelPanelHoverSwitch() {},
    attach() {events.push('synchronous-shader-attach');},
};
const Main = {panel: {statusArea: {quickSettings: {menu: quickMenu}, dateMenu: {menu: dateMenu}}}};
const BoxPointer = {PopupAnimation: {FADE: Symbol('fade')}};
const patched = new Function('manager', 'Main', 'BoxPointer',
    openBlock + '\nreturn this._patchedOpen;').call(
    manager, manager, Main, BoxPointer);
patched.call(quickMenu, 'clicked');
assert.deepEqual(events, ['GNOME-native-open', 'idle-material-attach'],
    'first click opens GNOME now and defers costly shader/material setup');
events.length = 0;
quickMenu.isOpen = false;
patched.call(quickMenu, BoxPointer.PopupAnimation.FADE);
assert.deepEqual(events, ['GNOME-native-open', 'idle-material-attach'],
    'first Quick FADE must not wait for the generic 120ms hover path');
events.length = 0;
manager._surfaces.set(quickMenu, {});
patched.call(quickMenu, 'clicked');
assert.equal(events.includes('idle-material-attach'), false,
    'already attached Quick Settings does not reallocate a glass scene');
events.length = 0;
patched.call(dateMenu, BoxPointer.PopupAnimation.FADE);
assert.deepEqual(events, ['GNOME-native-open', 'idle-material-attach'],
    'Calendar opens natively before expensive material attachment');

// In setup prewarm Quick Settings first, not Calendar 350ms ahead of it.
const prewarmStart = source.indexOf('    _scheduleSystemPopupPrewarm() {');
const prewarmEnd = source.indexOf('\n    _ensureStageSync() {', prewarmStart);
const prewarm = source.slice(prewarmStart, prewarmEnd);
assert.ok(prewarm.indexOf('statusArea?.quickSettings?.menu') <
    prewarm.indexOf('statusArea?.dateMenu?.menu'));
assert.match(prewarm, /this\._surfaces\.has\(menu\)/);

// Check real first-frame CSS state transitions. Shader file loading alone
// cannot suppress the fallback: only the first successfully composited
// GPU frame may do that. Milky is already painted by native CSS.
const fStart = source.indexOf('    _syncQuickFirstPaintFallback() {');
const fEnd = source.indexOf('\n    updateAppearance(state) {', fStart);
assert.ok(fStart > 0 && fEnd > fStart);
const refresh = new Function('return ({' +
    source.slice(fStart, fEnd) + '})._syncQuickFirstPaintFallback;')();
const classes = new Set();
const popup = {
    _isQuickSettings: true, _milky: false,
    _quickFirstPaintFallback: false,
    _quickCompositeBaseline: 0,
    _root: {visible: true},
    _effect: {_shadersLoaded: true, _diagCompositedPaintCount: 0},
    _box: {
        add_style_class_name(name) {classes.add(name);},
        remove_style_class_name(name) {classes.delete(name);},
    },
};
refresh.call(popup);
assert.equal(classes.has('vliq-quick-first-paint'), true,
    'first Quick popup card must remain visible before first GPU composite');
popup._effect._diagCompositedPaintCount = 1;
refresh.call(popup);
assert.equal(classes.has('vliq-quick-first-paint'), false,
    'remove first-frame CSS after shader actually painted');
popup._quickCompositeBaseline = 1;
refresh.call(popup);
assert.equal(classes.has('vliq-quick-first-paint'), true,
    'a previous opening cannot dismiss the current opening fallback');
popup._effect.compositeSerial = 2;
popup._effect.compositeReady = false;
refresh.call(popup);
assert.equal(classes.has('vliq-quick-first-paint'), true,
    'a skipped capture after a successful frame restores a readable body');
popup._effect.compositeReady = true;
popup._root.visible = false;
refresh.call(popup);
assert.equal(classes.has('vliq-quick-first-paint'), true,
    'a hidden material root never counts as a visible backdrop');
popup._root.visible = true;
refresh.call(popup);
assert.equal(classes.has('vliq-quick-first-paint'), false,
    'a fresh valid composite of the visible popup completes the handoff');
popup._effect._diagCompositedPaintCount = 0;
popup._milky = true;
refresh.call(popup);
assert.equal(classes.size, 0, 'Milky uses its ordinary CSS body only');
assert.match(source, /syncFrame\(\) \{[\s\S]*?this\._syncQuickFirstPaintFallback\(\);/);
assert.match(source, /remove_style_class_name\('vliq-quick-first-paint'\)/);
const firstFrame = css.match(
    /\.vliq-liquid-popup-content\.quick-settings\.vliq-quick-first-paint\s*\{([^}]*)\}/
)?.[1];
assert.ok(firstFrame, 'Quick first-frame CSS material is present');
assert.match(firstFrame, /background-color: rgba\(231, 235, 244, 0\.52\) !important/);
assert.match(firstFrame, /border: 0 !important/);
assert.match(firstFrame, /box-shadow: none !important/);

// A shader may finish after the native opening animation has stopped. The
// final frame checks readiness before paint, then composites successfully.
// Its one idle check must finish the handoff without another native frame.
const readinessIdles = new Map();
let nextReadinessId = 0;
const readinessGLib = {
    PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false,
    get_monotonic_time: () => 1_000_000,
    idle_add(priority, callback) {
        assert.equal(priority, 200);
        readinessIdles.set(++nextReadinessId, callback);
        return nextReadinessId;
    },
    source_remove(id) {readinessIdles.delete(id);},
};
const Surface = new Function('GLib', 'Main', 'GLASS_TEXT_PALETTE', 'VLIQ_GLASS_ADAPTERS',
    source.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '') +
    '\nreturn PopupGlassSurface;'
)(readinessGLib, Main, {light: '#F9F6F2', dark: '#32343b'}, {
    quickMenu: {adaptiveText: true},
});
const closeStart = source.indexOf('                    if (!isOpen) {',
    source.indexOf('this._openStateId = this._menu.connect'));
const closeEnd = source.indexOf('\n                    if (this._milky)', closeStart);
assert.ok(closeStart >= 0 && closeEnd > closeStart);
const nativeClosed = new Function('isOpen', source.slice(closeStart, closeEnd));

function readinessFixture() {
    assert.equal(readinessIdles.size, 0);
    const bodyClasses = new Set(['quick-settings']);
    const body = {
        get_style_class_name: () => [...bodyClasses].join(' '),
        add_style_class_name: name => bodyClasses.add(name),
        remove_style_class_name: name => bodyClasses.delete(name),
    };
    const surface = new Surface({_vendor: {}, _settings: {}, _syncStageLoopState() {}, _ensureStageSync() {}}, {
        box: body, actor: {}, isOpen: true,
    });
    const calls = {frames: 0, samples: 0, redraws: 0};
    surface._root = {
        visible: true, mapped: true,
        hide() {this.visible = false;},
        queue_redraw() {calls.redraws++;},
    };
    surface._effect = {compositeReady: false, compositeSerial: 0};
    surface._fullSyncDirty = false;
    surface._lastFullSyncUs = 999_999;
    surface._syncOverviewWindowCapture = () => {};
    surface._sync = () => assert.fail('readiness must also work inside the static frame cap');
    surface._scheduleDateTextSample = () => {calls.samples++;};
    return {
        surface, bodyClasses, calls,
        frame() {calls.frames++; surface.syncFrame();},
    };
}

function runReadinessIdle() {
    assert.equal(readinessIdles.size, 1);
    const [id, callback] = [...readinessIdles][0];
    readinessIdles.delete(id);
    assert.equal(callback(), readinessGLib.SOURCE_REMOVE);
    assert.equal(readinessIdles.size, 0,
        'a still-pending check cannot poll or reschedule itself');
}

{
    const {surface, bodyClasses, calls, frame} = readinessFixture();
    frame();
    assert.equal(bodyClasses.has('vliq-quick-first-paint'), true);
    assert.equal(readinessIdles.size, 1);
    // The real effect publishes these values later in the same native frame.
    surface._effect.compositeSerial++;
    surface._effect.compositeReady = true;
    runReadinessIdle();
    assert.equal(calls.frames, 1, 'handoff needs no second native update');
    assert.equal(bodyClasses.has('vliq-quick-first-paint'), false);
    assert.equal(surface._quickCompositeCheckId, 0);
    assert.equal(calls.samples, 1, 'sample the completed material after handoff');
    frame();
    assert.equal(readinessIdles.size, 0, 'ready frames need no idle work');
    assert.equal(calls.redraws, 0, 'readiness checks never drive the compositor');
}

{
    const {surface, bodyClasses, calls, frame} = readinessFixture();
    for (let i = 0; i < 4; i++)
        frame();
    assert.equal(readinessIdles.size, 1, 'pending native frames share one idle');
    runReadinessIdle();
    assert.equal(bodyClasses.has('vliq-quick-first-paint'), true);
    assert.equal(surface._quickCompositeCheckId, 0);
    assert.equal(calls.samples, 0);
    assert.equal(calls.redraws, 0);
    frame();
    assert.equal(readinessIdles.size, 1, 'a later native frame may check once again');
    runReadinessIdle();
}

for (const cleanup of ['close', 'detach']) {
    const {surface, bodyClasses, calls, frame} = readinessFixture();
    frame();
    const callback = [...readinessIdles.values()][0];
    if (cleanup === 'close') {
        surface._menu.isOpen = false;
        nativeClosed.call(surface, false);
    } else {
        surface.detach();
        assert.equal(surface._destroyed, true);
    }
    assert.equal(readinessIdles.size, 0, cleanup + ' removes the pending idle');
    assert.equal(surface._quickCompositeCheckId, 0);
    const classesAfterCleanup = [...bodyClasses];
    // An already-dispatched callback is also harmless after native teardown.
    assert.equal(callback(), readinessGLib.SOURCE_REMOVE);
    assert.deepEqual([...bodyClasses], classesAfterCleanup);
    assert.equal(calls.samples, 0);
    surface._queueQuickCompositeCheck();
    assert.equal(readinessIdles.size, 0, cleanup + ' cannot queue a new check');
}

console.log('Quick Settings: native first click, prioritized prewarm, post-paint CSS handoff without polling, and cleanup PASS.');

// Quick Settings can destroy a slider before the renderer shuts down.
{
    const {surface} = readinessFixture();
    const signals = new Map();
    const card = {
        connect(name, fn) {signals.set(name, fn); return name;},
        disconnect(id) {signals.delete(id);},
    };
    surface._dateCardActors = [card];
    surface._quickSelectedState.set(card, true);
    surface._dateCardTextState.set(card, true);
    surface._dateCardResponses.set(card, 1);
    surface._watchQuickActor(card);
    surface._clearQuickSignalEntries();
    assert.equal(signals.size, 0);
    surface._watchQuickActor(card);
    surface._quickNeedsRescan = false;
    signals.get('destroy')();
    signals.clear();
    card.disconnect = () => assert.fail('disconnect after destroy');
    surface._clearQuickSignalEntries();
    assert.deepEqual(surface._dateCardActors, []);
    assert.equal(surface._quickSelectedState.size, 0);
    assert.equal(surface._dateCardTextState.size, 0);
    assert.equal(surface._dateCardResponses.size, 0);
    assert.equal(surface._quickNeedsRescan, true);
}
