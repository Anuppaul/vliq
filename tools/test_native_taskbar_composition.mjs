import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

// Compose the shipped Native CSS -> TopBarIslands -> BottomTaskbar paths.
// Only GI objects and inactive hover previews are mocked; no replacement
// backend or unconditional-success panel manager can hide startup gaps.
const root = new URL('../gnome-shell/vliq@wonderer.tech/', import.meta.url);
const names = ['nativeCssIntegration.js', 'topBarIslands.js', 'bottomTaskbar.js',
    'panelGlass.js', 'fullscreenPanelGuard.js', 'frameBudget.js', 'milkyPaint.js',
    'orbThemeRuntime.js'];
const sources = Object.fromEntries(await Promise.all(names.map(async name => [
    name, (await readFile(new URL(name, root), 'utf8'))
        .replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, ''),
])));
function load(name, context, result) {
    return new Function(...Object.keys(context), sources[name] + '\nreturn ' + result + ';')(
        ...Object.values(context));
}
function runtimeMethod(signature) {
    const source = sources['orbThemeRuntime.js'];
    const start = source.indexOf('    ' + signature + ' {');
    const next = source.slice(start + 1).search(/\n    [A-Za-z_]\w*\([^\n]*\) \{/);
    assert.ok(start >= 0 && next >= 0);
    return source.slice(start, start + 1 + next);
}
const settingsCallbackStart = sources['orbThemeRuntime.js'].indexOf(
    "        this._settingsChangedId = this._settings.connect('changed',");
const settingsCallbackEnd = sources['orbThemeRuntime.js'].indexOf(
    '\n        });', settingsCallbackStart) + '\n        });'.length;
assert.ok(settingsCallbackStart >= 0 && settingsCallbackEnd > settingsCallbackStart);
const OrbOwnership = new Function('return class OrbOwnership {' +
    runtimeMethod('_isBottomTaskbarMode()') + '\n' + runtimeMethod('_syncOrbTaskbarMode()') +
    '\nconnectSettings() {' + sources['orbThemeRuntime.js'].slice(settingsCallbackStart, settingsCallbackEnd) + '}};')();

function fixture({missingPanel = false, missingRight = false,
    indicators = true, dockManager = true, dockPresent = true,
    monitorWidth = 1920, appCount = 2, dateWidth = 40} = {}) {
    let nextId = 0, nowUs = 1_000_000;
    const actors = [], timers = new Map(), warnings = [], disposedAccesses = [];
    class Actor {
        constructor(properties = {}) {
            this.children = [];
            this.parent = null;
            this.handlers = new Map();
            this.classes = new Set((properties.style_class ?? '').split(' ').filter(Boolean));
            Object.assign(this, {visible: true, mapped: true, opacity: 255,
                reactive: true, x: 0, y: 0, width: 40, height: 40}, properties);
            actors.push(this);
            if (properties.child)
                this.add_child(properties.child);
        }
        assertAlive(operation) {
            if (!this.destroyed) return;
            disposedAccesses.push((this.name ?? 'actor') + '.' + operation);
            throw new Error('native wrapper is disposed: ' + operation);
        }
        connect(name, callback) {
            this.assertAlive('connect');
            const id = ++nextId; this.handlers.set(id, {name, callback}); return id;
        }
        disconnect(id) {this.assertAlive('disconnect'); this.handlers.delete(id);}
        emit(name, ...args) {
            for (const {name: signal, callback} of [...this.handlers.values()])
                if (signal === name) callback(this, ...args);
        }
        add_child(actor) {this.insert_child_at_index(actor, this.children.length);}
        insert_child_at_index(actor, index) {
            actor.parent?.remove_child(actor);
            this.children.splice(Math.max(0, index), 0, actor);
            actor.parent = this;
            this.emit('child-added', actor);
        }
        remove_child(actor) {
            this.children = this.children.filter(child => child !== actor);
            if (actor.parent === this) actor.parent = null;
            this.emit('child-removed', actor);
        }
        set_child_at_index(actor, index) {
            assert.equal(actor.parent, this);
            this.children.splice(this.children.indexOf(actor), 1);
            this.children.splice(index, 0, actor);
        }
        get_children() {return [...this.children];}
        get_parent() {this.assertAlive('get_parent'); return this.parent;}
        contains(actor) {
            for (let at = actor; at; at = at.parent)
                if (at === this) return true;
            return false;
        }
        get_name() {return this.name ?? '';}
        get_position() {return [this.x, this.y];}
        set_position(x, y) {this.x = x; this.y = y;}
        get_transformed_position() {
            const [x, y] = this.parent?.get_transformed_position() ?? [0, 0];
            return [x + this.x, y + this.y];
        }
        get_transformed_size() {return [this.width, this.height];}
        get_preferred_width() {
            const width = this.children.length
                ? this.children.reduce((sum, child) => sum + child.width, 0) : this.width;
            return [width, width];
        }
        get_paint_opacity() {return this.opacity;}
        get_style_class_name() {return [...this.classes].join(' ');}
        has_style_class_name(name) {return this.classes.has(name);}
        add_style_class_name(name) {
            if (this.classes.has(name)) return;
            this.classes.add(name); this.emit('notify::style-class');
        }
        remove_style_class_name(name) {
            if (this.classes.delete(name)) this.emit('notify::style-class');
        }
        get_style() {return this.style ?? null;}
        set_style(value) {this.style = value;}
        get_hover() {return this.hover === true;}
        show() {this.assertAlive('show'); this.visible = true; this.emit('notify::visible');}
        hide() {this.assertAlive('hide'); this.visible = false; this.emit('notify::visible');}
        queue_redraw() {}
        destroy() {
            this.emit('destroy');
            this.parent?.remove_child(this);
            for (const child of [...this.children]) child.destroy();
            this.handlers.clear();
            this.destroyed = true;
        }
    }
    class Settings extends Actor {
        constructor(values) {super(); this.values = values;}
        get_string(key) {return this.values[key] ?? '';}
        get_boolean(key) {return this.values[key] === true;}
        get_strv(key) {return this.values[key] ?? [];}
        set_string(key, value) {
            if (this.values[key] === value) return;
            this.values[key] = value;
            this.emit('changed::' + key, key); this.emit('changed', key);
        }
    }
    const appIds = Array.from({length: appCount}, (_, index) =>
        ['one.desktop', 'two.desktop'][index] ?? 'app-' + index + '.desktop');
    const settings = new Settings({'top-header-layout': 'bottom',
        'glass-style': 'frosted', 'orb-enabled': true});
    const interfaceSettings = new Settings({'color-scheme': 'default'});
    const shellSettings = new Settings({'favorite-apps': appIds});
    const host = new Actor({name: 'uiGroup', width: monitorWidth, height: 1080});
    const panelBox = new Actor({name: 'panelBox', width: monitorWidth});
    const panel = new Actor({name: 'panel', width: monitorWidth});
    const left = new Actor({name: 'panelLeft'});
    const center = new Actor({name: 'panelCenter', x: monitorWidth / 2 - 160});
    const right = new Actor({name: 'panelRight', x: monitorWidth - 320});
    host.add_child(panelBox); panelBox.add_child(panel);
    panel.add_child(left); panel.add_child(center);
    if (!missingRight) panel.add_child(right);
    Object.assign(panel, {_leftBox: left, _centerBox: center,
        _rightBox: missingRight ? null : right, statusArea: {}});
    const stage = new Actor(), display = new Actor(), overview = new Actor();
    const layout = new Actor();
    Object.assign(layout, {uiGroup: host, panelBox,
        primaryMonitor: {index: 0, x: 0, y: 0, width: monitorWidth, height: 1080},
        getWorkAreaForMonitor: () => ({x: 0, width: monitorWidth}),
        _queueUpdateRegions() {},
        _updateBoxes() {panelBox.set_position(0, 0);},
    });
    let workspaceClicks = 0, appClicks = 0, launches = 0, hoverAnchor = null;
    overview.showApps = () => {launches++;};
    overview.toggle = () => {workspaceClicks++;};
    const appSystem = new Actor();
    const apps = appIds.map(id => ({
        get_id: () => id, get_name: () => id, get_windows: () => [],
        create_icon_texture: () => new Actor(), activate() {appClicks++;},
    }));
    appSystem.get_running = () => [];
    appSystem.lookup_app = id => apps.find(app => app.get_id() === id);
    function nativeMenu(name, width = 40) {
        const button = new Actor({name, width, style_class: 'panel-button'});
        const pointer = {
            disposed: false,
            _userArrowSide: 0,
            updateArrowSide(side) {
                if (this.disposed) {
                    disposedAccesses.push(name + '.boxPointer.updateArrowSide');
                    throw new Error('native popup pointer is disposed');
                }
                this._userArrowSide = side;
            },
        };
        const menu = {isOpen: false, box: new Actor(), _boxPointer: pointer};
        button.connect('clicked', () => {menu.isOpen = !menu.isOpen;});
        // Shell retires the popup before the container's destroy observers.
        button.connect('destroy', () => {pointer.disposed = true;});
        return {container: button, menu};
    }
    const quick = nativeMenu('panelQuickSettings');
    right.add_child(quick.container); panel.statusArea.quickSettings = quick;
    let activity = null, date = null;
    function addIndicators() {
        activity = new Actor({name: 'panelActivities', visible: false});
        activity.connect('clicked', () => overview.toggle());
        date = nativeMenu('dateMenu', dateWidth);
        date.menu.box.add_child(new Actor({name: 'calendar'}));
        // Register statusArea before native child-added, as Shell does.
        panel.statusArea.activities = {container: activity};
        panel.statusArea.dateMenu = date;
        left.add_child(activity); center.add_child(date.container);
        return {activity, date};
    }
    if (indicators) addIndicators();
    const dockRoot = new Actor({name: 'dashtodockContainer'});
    const dockIcons = new Actor({name: 'dashtodockDashContainer'});
    const dockBackground = new Actor({style_class: 'dash-background'});
    dockRoot.add_child(dockIcons); dockRoot.add_child(dockBackground);
    if (dockPresent) host.add_child(dockRoot);
    const Main = {panel: missingPanel ? null : panel, layoutManager: layout,
        uiGroup: host, overview, extensionManager: {
            lookup(uuid) {
                if (uuid !== 'ubuntu-dock@ubuntu.com') return null;
                return {stateObj: dockManager ? {dockManager: {_allDocks: [{
                    dash: {_dashContainer: dockIcons, _background: dockBackground},
                }]}} : {}};
            },
        }};
    const GLib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 200,
        SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
        get_monotonic_time: () => nowUs,
        source_remove: id => timers.delete(id),
        timeout_add(_priority, ms, callback) {
            const id = ++nextId; timers.set(id, {callback, interval: ms * 1000, due: nowUs + ms * 1000});
            return id;
        },
        timeout_add_seconds(priority, seconds, callback) {
            return this.timeout_add(priority, seconds * 1000, callback);
        },
        idle_add(priority, callback) {return this.timeout_add(priority, 0, callback);},
    };
    const advance = (seconds = 1) => {
        nowUs += seconds * 1_000_000;
        for (const [id, timer] of [...timers]) {
            if (timer.due > nowUs) continue;
            timers.delete(id);
            if (timer.callback() === GLib.SOURCE_CONTINUE)
                timers.set(id, {...timer, due: nowUs + Math.max(1, timer.interval)});
        }
        stage.emit('before-update');
    };
    const St = {Icon: Actor, Widget: Actor, BoxLayout: Actor, Button: Actor,
        Label: Actor, Side: {TOP: 0, BOTTOM: 1}};
    const global = {stage, display};
    const Gio = {Settings: class {
        constructor({schema_id}) {return schema_id === 'org.gnome.shell' ? shellSettings : interfaceSettings;}
    }};
    const quiet = {log() {}, warn(message) {warnings.push(message);}};
    const frameDue = load('frameBudget.js', {}, 'frameDue');
    const guard = load('fullscreenPanelGuard.js', {console: quiet},
        '{FullscreenPanelChromeGuard, primaryPanelIsFullscreen}');
    const paint = load('milkyPaint.js', {},
        '{MilkyActorPainter, milkyCardActors, milkyPaintTokens, buildMilkyAppearanceCss}');
    const PanelGlassSurface = load('panelGlass.js', {GLib, frameDue, console: quiet}, 'PanelGlassSurface');
    const BottomTaskbar = load('bottomTaskbar.js', {GLib, Gio, St, Main, global,
        Clutter: {ActorAlign: {CENTER: 1, END: 2, START: 3}, BinLayout: class {}},
        Shell: {AppSystem: {get_default: () => appSystem}}, console: quiet,
        BottomTaskbarPreview: class {close() {} closeForItem() {} destroy() {}},
    }, 'BottomTaskbar');
    const TopBarIslands = load('topBarIslands.js', {GLib, Main, global, frameDue,
        PanelGlassSurface, BottomTaskbar, ...guard, console: quiet}, 'TopBarIslands');
    const NativeCssIntegration = load('nativeCssIntegration.js', {GLib, Gio, St,
        Main, global, TopBarIslands, ...guard, ...paint, console: quiet}, 'NativeCssIntegration');
    const backend = new NativeCssIntegration({vliqSettings: settings});
    backend.setBottomTaskbarLauncher(() => {launches++;},
        (anchor, hovered) => {hoverAnchor = hovered ? anchor : null;});
    const orb = new Actor({name: 'vliq-orb'}), ownershipReports = [];
    const runtime = new OrbOwnership();
    Object.assign(runtime, {_settings: settings, _liquidGlassIntegration: backend,
        _orb: orb, _disabled: false});
    for (const name of ['_cancelOpenTimer', '_cancelCloseTimer', '_cancelOrbAutoHideTimer',
        '_cancelOrbAutoFadeTimer', '_closeMenu', '_scheduleOrbAutoHide', '_scheduleOrbAutoFade'])
        runtime[name] = () => {};
    const syncOwnership = runtime._syncOrbTaskbarMode.bind(runtime);
    runtime._syncOrbTaskbarMode = () => {
        syncOwnership();
        ownershipReports.push({status: settings.get_string('top-header-runtime-status'),
            owned: backend.ownsBottomTaskbarChrome(), orbVisible: orb.visible});
    };
    runtime.connectSettings();
    return {backend, NativeCssIntegration, settings, interfaceSettings, Main, layout, panel,
        host, panelBox, left, center, right, stage, dockRoot, dockIcons,
        quick, addIndicators, advance, timers, warnings, orb, ownershipReports, disposedAccesses,
        get activity() {return activity;}, get date() {return date;},
        get calls() {return {workspaceClicks, appClicks, launches, hoverAnchor};},
        nativeSignalCount: () => actors.filter(actor => !actor.destroyed)
            .reduce((sum, actor) => sum + actor.handlers.size, 0),
    };
}

test('Native CSS composes one functional bottom taskbar and restores native controls on handoff', () => {
    const f = fixture();
    const originalSignals = f.nativeSignalCount();
    f.backend.enable();
    const panel = f.backend._topPanelIslands;
    const bar = panel._bottomTaskbar;
    assert.equal(f.backend.isBottomTaskbarActive(), true);
    assert.equal(f.backend.ownsBottomTaskbarChrome(), true);
    assert.equal(f.panelBox.y, 1040);
    assert.equal(f.activity.visible, true);
    assert.ok(f.activity.get_parent() === f.left);
    assert.ok(f.date.container.get_parent() === f.right);
    assert.ok(f.quick.container.get_parent() === f.right);
    assert.equal(f.date.menu._boxPointer._userArrowSide, 1);
    assert.equal(f.quick.menu._boxPointer._userArrowSide, 1);
    assert.equal(bar._appItems.size, 2);
    assert.equal(f.dockRoot.visible, false);
    assert.equal(panel._regions[0].surface._effect, null, 'CSS composition creates no GPU effect');
    f.activity.emit('clicked');
    f.quick.container.emit('clicked');
    f.date.container.emit('clicked');
    bar._start.emit('clicked');
    bar._start.hover = true; bar._start.emit('notify::hover');
    bar._appItems.get('one.desktop').button.emit('clicked');
    assert.equal(f.calls.workspaceClicks, 1);
    assert.equal(f.quick.menu.isOpen, true);
    assert.equal(f.date.menu.isOpen, true);
    assert.equal(f.date.menu.box.get_children()[0].get_name(), 'calendar');
    assert.equal(f.calls.launches, 1);
    assert.equal(f.calls.appClicks, 1);
    assert.ok(f.calls.hoverAnchor === bar._start);
    f.layout._updateBoxes();
    assert.equal(f.panelBox.y, 1040, 'native relayout cannot displace owned bottom chrome');
    f.settings.set_string('top-header-layout', 'split');
    assert.equal(f.backend.ownsBottomTaskbarChrome(), false);
    assert.ok(f.date.container.get_parent() === f.center);
    assert.equal(f.dockRoot.visible, true);
    f.settings.set_string('top-header-layout', 'bottom');
    assert.equal(f.backend.ownsBottomTaskbarChrome(), true);
    assert.equal(f.center.get_children().filter(child =>
        child.has_style_class_name('vliq-taskbar-center-group')).length, 1);
    f.backend.disable();
    assert.equal(f.panelBox.y, 0);
    assert.equal(f.activity.visible, false);
    assert.ok(f.date.container.get_parent() === f.center);
    assert.equal(f.quick.menu._boxPointer._userArrowSide, 0);
    assert.equal(f.date.menu._boxPointer._userArrowSide, 0);
    assert.equal(f.dockRoot.visible, true);
    assert.equal(f.timers.size, 0);
    assert.equal(f.nativeSignalCount(), originalSignals);
    assert.deepEqual(f.warnings, []);
});

for (const late of ['panel', 'right box']) {
    test('Native CSS recovers when the native ' + late + ' appears after enable', () => {
        const f = fixture({missingPanel: late === 'panel', missingRight: late === 'right box'});
        try {
            f.backend.enable();
            assert.equal(f.backend.ownsBottomTaskbarChrome(), false);
            f.Main.panel = f.panel;
            if (!f.panel._rightBox) {
                f.panel._rightBox = f.right;
                f.panel.add_child(f.right);
            }
            f.layout.emit('startup-complete');
            f.layout.emit('monitors-changed');
            for (let i = 0; i < 6; i++) f.advance();
            assert.equal(f.backend.ownsBottomTaskbarChrome(), true,
                'initial unavailability must not permanently strand the selected layout');
            assert.ok(f.date.container.get_parent() === f.right);
            assert.equal(f.ownershipReports.at(-1)?.owned, true,
                'status listeners must see the completed late ownership');
            assert.equal(f.orb.visible, false,
                'the existing runtime status listener hides the floating Orb after late attachment');
        } finally {f.backend.disable();}
        assert.equal(f.timers.size, 0);
    });
}

for (const lateDock of [false, true]) {
    test('Native CSS hides a ' + (lateDock ? 'late ' : '') + 'module-owned native Dock without an instance manager', () => {
        const f = fixture({dockManager: false, dockPresent: !lateDock});
        try {
            f.backend.enable();
            if (lateDock) f.host.add_child(f.dockRoot);
            f.advance();
            assert.equal(f.backend.ownsBottomTaskbarChrome(), true);
            assert.equal(f.dockRoot.visible, false, 'the original native Dock cannot overpaint Start and panel indicators');
            assert.equal(f.panelBox.visible, true, 'Dock discovery never conceals native panel ownership');
            assert.equal(f.panel.visible, true);
        } finally {f.backend.disable();}
        assert.equal(f.dockRoot.visible, true);
    });
}

for (const control of ['workspace', 'date']) {
    test('bottom composition reconciles a late native ' + control + ' control', () => {
        const f = fixture({indicators: false});
        try {
            f.backend.enable();
            f.addIndicators();
            f.advance();
            if (control === 'workspace')
                assert.equal(f.activity.visible, true, 'the native workspace toggle must be usable after late construction');
            else
                assert.ok(f.date.container.get_parent() === f.right,
                    'a late Date Menu must join the right-side native status controls');
            assert.ok(f.quick.container.get_parent() === f.right);
        } finally {f.backend.disable();}
        assert.ok(f.date.container.get_parent() === f.center);
        assert.equal(f.activity.visible, false);
    });
}

test('bottom composition follows replaced native workspace and Date actors without reviving retired actors', () => {
    const f = fixture();
    const previousActivity = f.activity, previousDate = f.date;
    try {
        f.backend.enable();
        previousActivity.destroy();
        previousDate.container.destroy();
        f.advance();
        assert.deepEqual(f.disposedAccesses, [],
            'statusArea may retain disposed indicators for one native frame before replacement');
        f.addIndicators();
        f.advance();
        assert.ok(f.date.container.get_parent() === f.right,
            'replacement Date Menu retains bottom status-area placement');
        assert.equal(f.activity.visible, true,
            'replacement Activities owns the workspace toggle');
        assert.equal(previousActivity.destroyed, true);
        assert.equal(previousDate.container.destroyed, true);
        assert.equal(f.right.get_children().filter(actor => actor.get_name() === 'dateMenu').length, 1);
    } finally {f.backend.disable();}
    assert.ok(f.date.container.get_parent() === f.center);
    assert.equal(f.activity.visible, false);
    assert.deepEqual(f.disposedAccesses, [],
        'replacement and teardown must release native wrappers before disposal');
});

test('Native ownership is visible before status publication so the existing Orb listener sees the handoff', () => {
    const f = fixture();
    try {
        f.backend.enable();
        const active = f.ownershipReports.filter(report => report.status.startsWith('Bottom Taskbar active'));
        assert.ok(active.length > 0);
        assert.ok(active.every(report => report.owned && !report.orbVisible),
            'a published active taskbar must already own chrome and hide the standalone Orb');
    } finally {f.backend.disable();}
});

test('late native attachment refreshes Orb ownership even when the previous session stored an active status', () => {
    const f = fixture({missingPanel: true});
    f.settings.values['top-header-runtime-status'] = 'Bottom Taskbar active (CSS fallback)';
    try {
        f.backend.enable();
        assert.equal(f.orb.visible, true);
        f.Main.panel = f.panel;
        f.layout.emit('startup-complete');
        for (let i = 0; i < 6; i++) f.advance();
        assert.equal(f.backend.ownsBottomTaskbarChrome(), true);
        assert.equal(f.orb.visible, false,
            'a persisted equal status must not suppress the successful ownership notification');
    } finally {f.backend.disable();}
});

test('disabled Native CSS cannot attach taskbar ownership after delayed desktop startup', () => {
    const f = fixture({missingPanel: true});
    f.backend.enable();
    f.backend.disable();
    f.Main.panel = f.panel;
    f.layout.emit('startup-complete');
    for (let i = 0; i < 6; i++) f.advance();
    assert.equal(f.backend.ownsBottomTaskbarChrome(), false);
    assert.equal(f.backend._topPanelIslands, null);
    assert.equal(f.panelBox.y, 0);
    assert.equal(f.dockRoot.visible, true);
    assert.equal(f.timers.size, 0);
});

test('native startup retries stop while idle and remain recoverable through desktop events and re-enable', () => {
    const f = fixture({missingPanel: true});
    const originalSignals = f.nativeSignalCount();
    try {
        f.backend.enable();
        for (let i = 0; i < 20; i++) f.advance();
        assert.equal(f.timers.size, 0, 'missing native controls cannot create an endless timer loop');
        assert.equal(f.backend.ownsBottomTaskbarChrome(), false);
        f.Main.panel = f.panel;
        f.layout.emit('monitors-changed');
        assert.equal(f.backend.ownsBottomTaskbarChrome(), true,
            'desktop readiness can recover after the bounded timer budget expires');
        f.backend.disable();
        assert.equal(f.timers.size, 0);
        assert.equal(f.nativeSignalCount(), originalSignals);
        f.backend.enable();
        assert.equal(f.backend.ownsBottomTaskbarChrome(), true);
        assert.equal(f.center.get_children().filter(child =>
            child.has_style_class_name('vliq-taskbar-center-group')).length, 1);
    } finally {f.backend.disable();}
    assert.equal(f.timers.size, 0);
    assert.equal(f.nativeSignalCount(), originalSignals);
    assert.deepEqual(f.disposedAccesses, []);
});

test('a late native Date Menu reduces app capacity without rebuilding retained app buttons', () => {
    const f = fixture({indicators: false, monitorWidth: 800, appCount: 10, dateWidth: 200});
    try {
        f.backend.enable();
        const bar = f.backend._topPanelIslands._bottomTaskbar;
        const previous = new Map(bar._appItems);
        assert.equal(previous.size, 10);
        const refreshApps = bar._refreshApps.bind(bar);
        let refreshes = 0;
        bar._refreshApps = () => {refreshes++; refreshApps();};
        f.addIndicators();
        f.advance();
        assert.ok(f.date.container.get_parent() === f.right);
        assert.equal(bar._appItems.size, 5,
            'the app strip must reserve the newly adopted native Date/Quick width');
        for (const [id, item] of bar._appItems)
            assert.ok(item.button === previous.get(id).button,
                'retained app buttons preserve native hover/focus identity');
        const afterAdoption = refreshes;
        for (let i = 0; i < 3; i++) f.advance();
        assert.equal(refreshes, afterAdoption,
            'unchanged native controls cannot rebuild the app budget every frame');
    } finally {f.backend.disable();}
    assert.deepEqual(f.disposedAccesses, []);
});

test('late uiGroup availability restores Native CSS and system-dark classes before taskbar attachment', () => {
    const f = fixture();
    const originalSignals = f.nativeSignalCount();
    f.layout.uiGroup = null;
    f.Main.uiGroup = null;
    f.interfaceSettings.values['color-scheme'] = 'prefer-dark';
    try {
        f.backend.enable();
        assert.equal(f.backend.ownsBottomTaskbarChrome(), false);
        f.layout.uiGroup = f.host;
        f.Main.uiGroup = f.host;
        f.layout.emit('startup-complete');
        for (let i = 0; i < 6; i++) f.advance();
        assert.equal(f.backend.ownsBottomTaskbarChrome(), true);
        assert.equal(f.host.has_style_class_name('vliq-native-css'), true);
        assert.equal(f.host.has_style_class_name('vliq-native-css-dark'), true);
        assert.equal(f.orb.visible, false);
    } finally {f.backend.disable();}
    assert.equal(f.host.has_style_class_name('vliq-native-css'), false);
    assert.equal(f.host.has_style_class_name('vliq-native-css-dark'), false);
    assert.equal(f.timers.size, 0);
    assert.equal(f.nativeSignalCount(), originalSignals);
});
