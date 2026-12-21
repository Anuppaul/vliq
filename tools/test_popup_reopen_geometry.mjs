import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/popupGlass.js', import.meta.url), 'utf8');

function method(signature) {
    const begin = source.indexOf('    ' + signature + ' {');
    assert.ok(begin >= 0, 'shipped popup method exists: ' + signature);
    const rest = source.slice(begin + 1);
    const next = rest.search(/\n    [A-Za-z_]\w*\([^\n]*\) \{/);
    assert.ok(next >= 0, 'shipped popup method boundary exists: ' + signature);
    return source.slice(begin, begin + 1 + next);
}

function fixture() {
    let nowUs = 1000000;
    let available = true;
    const nativeRect = [1450, 625, 400, 430];
    const monitor = {x: 0, y: 0, width: 1920, height: 1080};
    const events = {actorWrites: 0, redraws: 0, sceneSyncs: 0, captures: []};
    const uiGroup = {queue_relayout() {}};
    const Main = {layoutManager: {uiGroup}};
    const GLib = {get_monotonic_time: () => nowUs};
    const Surface = new Function('Main', 'GLib', 'global',
        'VLIQ_GLASS_ADAPTERS', 'DEFAULT_RADIUS', 'GLASS_EDGE_PAD',
        'SAMPLE_MARGIN_MIN', 'SAMPLE_MARGIN_MAX',
        'return class {' + [
            method('constructor(manager, menu)'),
            method('_invalidateGeometry()'),
            method('syncFrame()'),
            method('_sync(shaderOnly)'),
        ].join('\n') + '}')(
        Main, GLib, {stage: monitor},
        {quickMenu: {edgePadding: 0, sceneFpsCap: 60}},
        18, 20, 64, 200);

    function actor() {
        return {
            visible: false, mapped: false, opacity: 255,
            get_parent() {return uiGroup;},
            show() {
                this.visible = this.mapped = true;
                events.actorWrites++;
            },
            hide() {
                this.visible = this.mapped = false;
                events.actorWrites++;
            },
            queue_relayout() {},
            queue_redraw() {events.redraws++;},
        };
    }

    function setTuple(target, name, values) {
        if (JSON.stringify(target[name]) === JSON.stringify(values))
            return;
        target[name] = values;
        events.actorWrites++;
    }

    const vendor = {
        setPositionIfChanged(target, ...values) {setTuple(target, 'position', values);},
        setSizeIfChanged(target, ...values) {setTuple(target, 'size', values);},
        setClipIfChanged(target, ...values) {setTuple(target, 'clip', values);},
    };
    const menu = {isOpen: true, box: {style_class: 'quick-settings', get_style_class_name() {return this.style_class;}}};
    const surface = new Surface({_vendor: vendor, _appearance: {sceneFps: 24}}, menu);
    surface._root = actor();
    surface._liquidBox = actor();
    surface._dateInnerRoot = actor();
    surface._dateInnerLiquidBox = actor();
    surface._dateInnerClone = actor();
    surface._dateInnerRegionCount = 1;
    surface._effect = {
        setGlassGeometry() {}, setResolution() {}, setShadowMaxRadius() {},
        queue_repaint() {events.redraws++;},
    };
    surface._sceneManager = {
        setOffset() {}, applyBgCloneClip() {},
        setCullRect(rect) {events.captures.push([...rect]);},
        sync() {events.sceneSyncs++;},
    };
    surface._measure = () => available ? {rect: nativeRect, opacity: 255, monitor} : null;
    surface._resolvePaintRoot = () => null;
    surface._syncQuickFirstPaintFallback = () => {};
    surface._queueQuickCompositeCheck = () => {};
    surface._syncOverviewWindowCapture = () => false;
    surface._syncOverviewSceneGeometry = () => false;
    surface._suppressNativeBoxPointerBorder = () => {};
    surface._scanDateCardActors = () => {
        surface._dateCardActors = [{}];
        surface._quickNeedsRescan = false;
    };
    surface._syncQuickSelectedClasses = () => {};

    return {
        surface, events,
        measure(value) {available = value;},
        tick(elapsedUs = 100000) {
            nowUs += elapsedUs;
            surface.syncFrame();
        },
    };
}

function assertVisibleAndCaptured(surface, events) {
    assert.equal(surface._root.visible, true, 'outer glass becomes visible');
    assert.equal(surface._dateInnerRoot.visible, true, 'inner glass becomes visible');
    assert.ok(events.sceneSyncs > 0, 'the desktop scene is synchronized');
    assert.deepEqual(events.captures.at(-1), [1386, 561, 528, 558],
        'capture includes the current card and blur margin');
}

test('first opening waits for allocation and captures as soon as it is valid', () => {
    const {surface, events, measure, tick} = fixture();
    measure(false);
    tick();
    tick();
    assert.equal(surface._root.visible, false);
    assert.equal(events.sceneSyncs, 0);
    measure(true);
    tick();
    assertVisibleAndCaptured(surface, events);
});

test('the next native allocation frame repairs a pending popup inside the static FPS budget', () => {
    const {surface, events, measure, tick} = fixture();
    measure(false);
    tick();
    measure(true);
    // Native relayout can provide the final stage update before animation
    // stops. Retaining dirty state cannot depend on another user interaction.
    tick(8000);
    assertVisibleAndCaptured(surface, events);
});

for (const missingFrames of [1, 2]) {
    test('reopen recovers the same rectangle after ' + missingFrames + ' unallocated frames', () => {
        const {surface, events, measure, tick} = fixture();
        tick();
        assertVisibleAndCaptured(surface, events);
        const capturesBefore = events.captures.length;
        surface._menu.isOpen = false;
        surface._root.hide();
        surface._dateInnerRoot.hide();
        surface._invalidateGeometry();
        surface._menu.isOpen = true;
        measure(false);
        for (let frame = 0; frame < missingFrames; frame++) {
            tick();
            assert.equal(surface._root.visible, false);
        }
        measure(true);
        // A uniforms-only hook can learn the old coordinates before the
        // stage does its next full update. Matching caches must not hide it.
        surface._sync(true);
        tick();
        assertVisibleAndCaptured(surface, events);
        assert.ok(events.captures.length > capturesBefore,
            'reopening refreshes the capture even at the previous position');
    });
}

test('a transient lost allocation reaches the stage update and recovers', () => {
    const {surface, events, measure, tick} = fixture();
    tick();
    const writesBefore = events.actorWrites;
    measure(false);
    surface._sync(true);
    assert.equal(events.actorWrites, writesBefore,
        'paint-time geometry lookup never changes actor visibility or layout');
    tick();
    assert.equal(surface._root.visible, false,
        'a known invalid allocation must bypass the static capture shortcut');
    assert.equal(surface._dateInnerRoot.visible, false);
    measure(true);
    tick();
    assertVisibleAndCaptured(surface, events);
});

test('a hidden glass root cannot take the already-visible static shortcut', () => {
    const {surface, events, tick} = fixture();
    tick();
    surface._root.hide();
    surface._dateInnerRoot.hide();
    tick();
    assertVisibleAndCaptured(surface, events);
});

test('stable popup frames respect the capture budget without repeated layout or redraw', () => {
    const {surface, events, tick} = fixture();
    tick();
    assertVisibleAndCaptured(surface, events);
    const initial = {...events};
    for (let frame = 0; frame < 20; frame++)
        tick(1000);
    assert.equal(events.sceneSyncs, initial.sceneSyncs,
        'frames inside the scene budget reuse the capture');
    for (let frame = 0; frame < 5; frame++)
        tick();
    assert.equal(events.sceneSyncs, initial.sceneSyncs + 5,
        'due frames still synchronize live desktop content');
    assert.equal(events.actorWrites, initial.actorWrites,
        'stable geometry does not repeatedly mutate actors');
    assert.equal(events.redraws, initial.redraws,
        'stable geometry does not schedule a repaint loop');
});
