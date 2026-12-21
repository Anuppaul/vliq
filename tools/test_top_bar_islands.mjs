import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source = (await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/topBarIslands.js', import.meta.url
), 'utf8')).replace(/^import[^\n]*\n/gm, '')
    .replace('export class TopBarIslands', 'class TopBarIslands');

let nextSignal = 1;
let stageTimeUs = 1000000;
const stageSignals = new Map();
const layoutTimers = new Map();
const glib = {
    PRIORITY_DEFAULT: 0,
    SOURCE_REMOVE: 0,
    SOURCE_CONTINUE: 1,
    get_monotonic_time: () => stageTimeUs,
    timeout_add_seconds(_priority, seconds, fn) {
        assert.equal(seconds, 1, 'one low-cost reconciliation/second');
        const id = nextSignal++;
        layoutTimers.set(id, fn);
        return id;
    },
    source_remove(id) {layoutTimers.delete(id);},
};
function reconcileAfter(elapsedUs = 1000000) {
    stageTimeUs += elapsedUs;
    for (const [id, fn] of [...layoutTimers]) {
        if (fn() === glib.SOURCE_REMOVE)
            layoutTimers.delete(id);
    }
}
const stage = {
    connect(signal, fn) {
        assert.equal(signal, 'before-update');
        const id = nextSignal++;
        stageSignals.set(id, fn);
        return id;
    },
    disconnect(id) {stageSignals.delete(id);},
    tick(elapsedUs = 50000) {
        stageTimeUs += elapsedUs;
        for (const fn of [...stageSignals.values()]) fn();
    },
};

class Actor {
    constructor({x = 0, y = 0, width = 0, height = 0, children = []} = {}) {
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
        this.children = children.map(child => Object.assign(new Actor(), child));
        this.parent = null;
        this.visible = true;
        this.mapped = true;
        this.opacity = 255;
        this.classes = new Set();
        this.signals = new Map();
    }
    add_child(actor) {
        actor.parent?.remove_child(actor);
        actor.parent = this;
        this.children.push(actor);
    }
    insert_child_below(actor, sibling) {
        const index = this.children.indexOf(sibling);
        assert.ok(index >= 0);
        actor.parent?.remove_child(actor);
        actor.parent = this;
        this.children.splice(index, 0, actor);
    }
    remove_child(actor) {
        this.children = this.children.filter(x => x !== actor);
        if (actor.parent === this) actor.parent = null;
    }
    get_parent() {return this.parent;}
    get_children() {return this.children;}
    get_transformed_position() {
        const [px, py] = this.parent?.get_transformed_position?.() ?? [0, 0];
        return [this.x + px, this.y + py];
    }
    get_transformed_size() {return [this.width, this.height];}
    get_paint_opacity() {return this.opacity;}
    add_style_class_name(name) {this.classes.add(name);}
    remove_style_class_name(name) {this.classes.delete(name);}
    connect(signal, handler) {
        const id = nextSignal++;
        this.signals.set(id, {signal, handler});
        return id;
    }
    disconnect(id) {this.signals.delete(id);}
    emit(signal) {
        for (const entry of [...this.signals.values()])
            if (entry.signal === signal) entry.handler(this);
    }
}
const glassSurfaces = [];
let failNextGlassAttach = false;
class MockPanelGlassSurface {
    constructor(vendor, settings, appearance, options) {
        this.vendor = vendor;
        this.settings = settings;
        this.appearance = appearance;
        this.options = options;
        this._ready = false;
        this.visible = true;
        this.updates = 0;
        this.boundsWrites = 0;
        this.sceneSyncChecks = 0;
        glassSurfaces.push(this);
    }
    attach(host, root) {
        if (this.options?.cssOnly)
            return true; // Native CSS owns no GPU actor or scene capture.
        if (failNextGlassAttach) {
            failNextGlassAttach = false;
            return false;
        }
        this.material = new Actor();
        this.host = host;
        host.insert_child_below(this.material, root);
        return true;
    }
    setBounds(x, y, w, h, opacity) {
        this.boundsWrites++;
        this.bounds = {x, y, w, h, opacity};
        this.visible = true;
    }
    syncFrame() {this.sceneSyncChecks++;}
    hide() {this.visible = false;}
    get ready() {return this._ready;}
    updateAppearance() {this.updates++;}
    destroy() {
        this.host?.remove_child(this.material);
        this.destroyed = true;
    }
}
const uiGroup = new Actor({x: 0, y: 0, width: 1920, height: 1080});
const panelBox = new Actor({x: 0, y: 0, width: 1920, height: 36});
uiGroup.add_child(panelBox);
const panel = new Actor({x: 0, y: 0, width: 1920, height: 36});
panelBox.add_child(panel);
panel._leftBox = new Actor({x: 0, y: 0, width: 122, height: 36,
    children: [{role: 'Activities'}]});
panel._centerBox = new Actor({x: 900, y: 0, width: 120, height: 36,
    children: [{role: 'DateMenu'}]});
panel._rightBox = new Actor({x: 1650, y: 0, width: 270, height: 36,
    children: [{role: 'QuickSettings'}, {role: 'Network'}, {role: 'Battery'}]});
for (const actor of [panel._leftBox, panel._centerBox, panel._rightBox])
    panel.add_child(actor);
const controls = [
    [...panel._leftBox.children], [...panel._centerBox.children],
    [...panel._rightBox.children],
];
const monitor = {index: 0, x: 0, y: 0, width: 1920, height: 1080};
const layout = new Actor();
layout.uiGroup = uiGroup;
layout.panelBox = panelBox;
layout.primaryMonitor = monitor;
const display = new Actor();
let fullscreen = false;
const TopBarIslands = new Function(
    'Main', 'global', 'PanelGlassSurface', 'primaryPanelIsFullscreen',
    'console', 'GLib', 'frameDue',
    source + '\nreturn TopBarIslands;'
)(
    {panel, layoutManager: layout},
    {stage, display},
    MockPanelGlassSurface,
    () => fullscreen,
    {log() {}, warn() {}},
    glib,
    (now, last, fps) =>
        !last || now < last || now - last >= 1000000 / fps
);
// FULL Header is a single panel-height square glass surface, selectable
// via canonical VLIQ Settings while GNOME's native controls stay in place.
const layoutSettings = new Actor();
layoutSettings.mode = 'full';
layoutSettings.status = 'Not initialized';
layoutSettings.get_string = key => {
    if (key === 'top-header-runtime-status')
        return layoutSettings.status;
    assert.equal(key, 'top-header-layout');
    return layoutSettings.mode;
};
layoutSettings.set_string = (key, next) => {
    if (key === 'top-header-runtime-status') {
        layoutSettings.status = next;
        return;
    }
    assert.equal(key, 'top-header-layout');
    layoutSettings.mode = next;
    layoutSettings.emit('changed::top-header-layout');
};
const beforeFull = glassSurfaces.length;
const bottomSessions = [];
const dockModeUpdates = [];
const configurable = new TopBarIslands({
    vendor: {}, settings: {},
    layoutSettings, readAppearance: () => ({opacity: 0.05}),
    panel, layout, display,
    onLayoutChanged(mode) {dockModeUpdates.push(mode);},
    bottomTaskbarFactory(options) {
        const session = {
            options,
            active: false,
            isActive() {return this.active;},
            _placePanel() {},
            ownsChrome() {return this.active;},
            setup() {
                this.active = true;
                panelBox.y = layout.primaryMonitor.y +
                    layout.primaryMonitor.height - panelBox.height;
                return true;
            },
            cleanup() {
                this.active = false;
                panelBox.y = layout.primaryMonitor.y;
            },
        };
        bottomSessions.push(session);
        return session;
    },
});
assert.equal(configurable.setup(), true);
assert.equal(configurable._layoutMode, 'full');
assert.equal(layoutSettings.status, 'Full Header active');
// Reproduce real-world failure: Preferences saved bottom but the
// running Shell never received changed::top-header-layout.
layoutSettings.mode = 'bottom'; // persist without emitting a change signal
assert.equal(configurable._layoutMode, 'full');
reconcileAfter();
assert.equal(configurable._layoutMode, 'bottom',
    'idle watchdog must recover a missed cross-process Settings signal');
assert.equal(layoutSettings.status,
    'Bottom Taskbar active (Liquid Glass)');
assert.equal(configurable.isBottomTaskbarActive(), true);
assert.equal(configurable.ownsBottomTaskbarChrome(), true);
assert.equal(bottomSessions.length, 1);
// A native allocation may initially report "unavailable" before Shell
// finishes placing the panel. Once allocation succeeds, the idle watcher
// must repair stale status without requiring another Settings selection.
bottomSessions[0].active = false;
bottomSessions[0].ownsChrome = () => true;
reconcileAfter();
assert.equal(configurable.ownsBottomTaskbarChrome(), true,
    'relayout health failures cannot resurrect a competing Dock painter');
assert.equal(configurable.isBottomTaskbarActive(), false,
    'position health is still reported independently');
assert.equal(layoutSettings.status,
    'Bottom Taskbar selected; native panel not at bottom');
bottomSessions[0].active = true;
reconcileAfter();
assert.equal(layoutSettings.status,
    'Bottom Taskbar active (Liquid Glass)',
    'reconcile clears stale unavailable status after native placement');
layoutSettings.set_string('top-header-layout', 'full');
assert.equal(configurable.ownsBottomTaskbarChrome(), false,
    'actual Bottom mode exit releases paint ownership');
assert.equal(configurable._layoutMode, 'full');
assert.equal(layoutSettings.status, 'Full Header active');
assert.equal(configurable._regions.length, 1);
assert.ok(glassSurfaces.length >= beforeFull + 2,
    'live layout reconciliation creates bounded new glass surfaces');
assert.equal(stageSignals.size, 1,
    'switchable header keeps exactly one stage callback');
assert.ok(panel.classes.has('vliq-full-header'));
assert.ok(!panel.classes.has('vliq-three-islands'));
const full = configurable._regions[0];
assert.equal(full.surface.options.cornerRadius, 0,
    'Full Header uses square native-panel corners');
assert.equal(full.surface.options.borderless, false,
    'Full Header must retain its own optical border');
assert.ok(full.surface.bounds.w > 1000 &&
    full.surface.bounds.w <= layout.primaryMonitor.width,
    'Full Header spans the native primary panel and no desktop area');
assert.equal(full.surface.bounds.h, panelBox.height);
for (const [actor, children] of [
    [panel._leftBox, controls[0]], [panel._centerBox, controls[1]],
    [panel._rightBox, controls[2]],
]) {
    for (let i = 0; i < children.length; i++)
        assert.equal(actor.children[i], children[i],
            'Header layouts must preserve native child actor identity');
}
full.surface._ready = true;
configurable.sync();
assert.ok(panel.classes.has('vliq-top-header-ready'),
    'native fallback vanishes only after one actual glass composite');
const fullAgain = configurable._regions[0];
assert.equal(fullAgain.surface.bounds.h, panelBox.height);
// Full Header retains the same synchronous native fullscreen semantics.
fullscreen = true;
display.emit('in-fullscreen-changed');
assert.equal(fullAgain.surface.visible, false,
    'Full Header must hide during fullscreen');
fullscreen = false;
display.emit('in-fullscreen-changed');
assert.equal(fullAgain.surface.visible, true,
    'Full Header must reappear with the native panel');
fullAgain.surface._ready = true;
configurable.sync();
assert.ok(panel.classes.has('vliq-top-header-ready'));
const originalPanelWidth = panelBox.width;
panelBox.width = 0;
configurable.sync();
assert.equal(fullAgain.surface.visible, false,
    'invalid native allocation cannot draw a desktop-wide glass layer');
assert.ok(!panel.classes.has('vliq-top-header-ready'),
    'hide must restore native fallback even at invalid bounds');
panelBox.width = originalPanelWidth;
configurable.sync();
assert.equal(fullAgain.surface.visible, true);
const beforeTickWrites = fullAgain.surface.boundsWrites;
stage.tick();
assert.equal(fullAgain.surface.boundsWrites, beforeTickWrites,
    'stationary full header should not rewrite glass bounds');
// Switch from Full to Bottom and back without remounting native controls.
layoutSettings.set_string('top-header-layout', 'bottom');
assert.equal(configurable._layoutMode, 'bottom');
assert.equal(layoutSettings.status,
    'Bottom Taskbar active (Liquid Glass)');
assert.ok(dockModeUpdates.includes('bottom'),
    'native Dock painters are reconciled on bottom mode activation');
assert.equal(configurable.isBottomTaskbarActive(), true,
    'mode only reports active after native taskbar setup');
assert.equal(configurable._regions.length, 1);
assert.ok(panel.classes.has('vliq-bottom-taskbar'));
assert.ok(panel.classes.has('vliq-full-header'));
assert.ok(!panel.classes.has('vliq-three-islands'));
assert.equal(bottomSessions.length, 2,
    'each independent bottom activation gets one native session');
assert.equal(bottomSessions.at(-1).active, true);
assert.equal(configurable._regions[0].surface.options.cornerRadius, 0);
assert.equal(configurable._regions[0].surface.options.borderless, true,
    'Bottom mode alone must disable optical borders');
assert.equal(configurable._regions[0].surface.bounds.h, panelBox.height);
assert.equal(configurable._regions[0].surface.bounds.y,
    layout.primaryMonitor.y + layout.primaryMonitor.height - panelBox.height,
    'bottom optical header follows moved native panel allocation');
assert.equal(stageSignals.size, 1);
const oldBottomSurface = configurable._regions[0].surface;
assert.ok(panel.classes.has('vliq-bottom-taskbar-glass-attached'),
    'native CSS must be transparent as soon as Bottom shader attaches');
oldBottomSurface._ready = true;
configurable.sync();
assert.ok(panel.classes.has('vliq-top-header-ready'));
oldBottomSurface._ready = false;
for (let frame = 0; frame < 11; frame++)
    configurable.sync();
assert.ok(panel.classes.has('vliq-top-header-ready'),
    'transient GPU not-ready frames must not flash native CSS fallback');
assert.ok(panel.classes.has('vliq-bottom-taskbar-glass-attached'),
    'no double background is allowed during transient shader invalidation');
configurable.sync();
assert.ok(panel.classes.has('vliq-bottom-taskbar-glass-attached'),
    'even prolonged GPU stall must not layer CSS over cached GPU texture');
assert.ok(!panel.classes.has('vliq-top-header-ready'),
    'prolonged GPU stall is visible in readiness health');
oldBottomSurface._ready = true;
configurable.sync();
assert.ok(panel.classes.has('vliq-bottom-taskbar-glass-attached'),
    'shader recovery restores single paint owner synchronously');
assert.ok(panel.classes.has('vliq-top-header-ready'));
layoutSettings.set_string('top-header-layout', 'bottom');
assert.equal(configurable._regions[0].surface, oldBottomSurface,
    'repeating current layout must not recreate GPU material');
layoutSettings.set_string('top-header-layout', 'full');
assert.equal(bottomSessions.at(-1).active, false,
    'exit restores original GNOME panel and Dock state');
assert.equal(dockModeUpdates.at(-1), 'full',
    'native Dock appearance is restored upon return to Full Header');
assert.equal(layoutSettings.status, 'Full Header active');
assert.equal(configurable.isBottomTaskbarActive(), false);
assert.equal(panelBox.y, layout.primaryMonitor.y);
assert.equal(oldBottomSurface.destroyed, true);
assert.equal(configurable._regions.length, 1);
assert.ok(!panel.classes.has('vliq-bottom-taskbar'));
assert.ok(!panel.classes.has('vliq-bottom-taskbar-glass-attached'),
    'leaving Bottom removes the temporary single-paint CSS class');
assert.equal(configurable._regions[0].surface.bounds.y, 0);
assert.equal(stageSignals.size, 1);
configurable.cleanup();
assert.equal(stageSignals.size, 0);
assert.equal(layoutSettings.signals.size, 0,
    'layout GSettings handler must be disconnected on hot reload');
assert.equal(uiGroup.children.filter(x => x !== panelBox).length, 0,
    'no full-width glass left behind after cleanup');
assert.ok(!panel.classes.has('vliq-full-header'));

// Regression for a compositor/GPU allocation failure. A missing glass FBO
// must not silently revert the entire native bottom taskbar to Full Header.
layoutSettings.mode = 'bottom';
failNextGlassAttach = true;
const cssFallback = new TopBarIslands({
    vendor: {}, settings: {},
    layoutSettings, readAppearance: () => ({opacity: 0.05}),
    panel, layout, display,
    bottomTaskbarFactory(options) {
        const session = {
            active: false,
            isActive() {return this.active;},
            _placePanel() {},
            ownsChrome() {return this.active;},
            setup() {
                this.active = true;
                panelBox.y = layout.primaryMonitor.height - panelBox.height;
                return true;
            },
            cleanup() {
                this.active = false;
                panelBox.y = layout.primaryMonitor.y;
            },
        };
        bottomSessions.push(session);
        return session;
    },
});
assert.equal(cssFallback.setup(), true,
    'Bottom remains active when native glass attach is unavailable');
assert.equal(cssFallback._layoutMode, 'bottom');
assert.equal(layoutSettings.status,
    'Bottom Taskbar active (CSS fallback)');
assert.equal(cssFallback.isBottomTaskbarActive(), true,
    'CSS-only fallback is still a functional native taskbar');
assert.equal(cssFallback._regions.length, 0,
    'no invalid GPU surface left alive after failed attach');
assert.ok(panel.classes.has('vliq-bottom-taskbar'));
assert.equal(panelBox.y, 1044, 'native panel is still at bottom');
assert.equal(stageSignals.size, 1);
cssFallback.cleanup();
assert.equal(stageSignals.size, 0);
assert.equal(bottomSessions.at(-1).active, false);
assert.equal(panelBox.y, 0);
layoutSettings.mode = 'full';

// Native bottom setup failures now restore the *GSettings selection*
// to Full Header with the panel still visible.
const failedBottom = new TopBarIslands({
    vendor: {}, settings: {},
    layoutSettings, readAppearance: () => ({}),
    panel, layout, display,
    bottomTaskbarFactory() {
        return {setup: () => false, cleanup() {}};
    },
});
assert.equal(failedBottom.setup(), true);
layoutSettings.set_string('top-header-layout', 'bottom');
assert.equal(failedBottom._layoutMode, 'full');
assert.equal(layoutSettings.mode, 'bottom',
    'native failure must not overwrite the requested user preference');
assert.match(layoutSettings.status, /Error activating bottom/,
    'visible Settings status explains why bottom mode could not start');
assert.equal(failedBottom.isBottomTaskbarActive(), false);
assert.equal(stageSignals.size, 1);
// Retry at most three times with a four-second cooldown; retain a concrete
// failure in Settings instead of silently saying Full Header is active.
const errorMessage = layoutSettings.status;
for (let n = 0; n < 2; n++) {
    reconcileAfter(5000000);
    assert.equal(failedBottom._failedAttempts, n + 2);
    assert.match(layoutSettings.status, /Error activating bottom/);
}
assert.equal(failedBottom._failedAttempts, 3);
reconcileAfter(5000000);
assert.equal(failedBottom._failedAttempts, 3,
    'repeated failures cannot cause endless renderer re-creation');
assert.equal(layoutSettings.mode, 'bottom');
assert.equal(layoutSettings.status, errorMessage,
    'last concrete activation error stays visible');
failedBottom.cleanup();
assert.equal(stageSignals.size, 0);

// If GNOME starts with 'bottom' requested before native indicators
// become available, keep the preference AND manager active rather than
// rewriting it to full and losing the change listener permanently.
layoutSettings.mode = 'bottom';
const startupAttempts = [];
const recovering = new TopBarIslands({
    vendor: {}, settings: {},
    layoutSettings, readAppearance: () => ({opacity: 0.05}),
    panel, layout, display,
    bottomTaskbarFactory() {
        const attempt = {active: false};
        startupAttempts.push(attempt);
        return {
            setup() {
                if (startupAttempts.length === 1)
                    return false;
                attempt.active = true;
                panelBox.y = monitor.height - panelBox.height;
                return true;
            },
            cleanup() {
                attempt.active = false;
                panelBox.y = monitor.y;
            },
            isActive() {return attempt.active;},
            ownsChrome() {return attempt.active;},
        };
    },
});
assert.equal(recovering.setup(), true,
    'startup with unavailable Bottom controls keeps the manager alive');
assert.equal(layoutSettings.mode, 'bottom',
    'transient startup failure must preserve saved bottom selection');
assert.equal(recovering._layoutMode, 'full',
    'native GNOME remains operational until retry');
assert.match(layoutSettings.status, /Error activating bottom at startup/,
    'user sees a real failure instead of a stale Full Header status');
assert.equal(layoutTimers.size, 1,
    'initial failure keeps its delayed retry watcher installed');
reconcileAfter(5000000);
assert.equal(recovering._layoutMode, 'bottom',
    'initial native startup failure recovers without reopening Settings');
assert.equal(recovering.isBottomTaskbarActive(), true);
assert.equal(layoutSettings.status,
    'Bottom Taskbar active (Liquid Glass)');
assert.equal(startupAttempts.length, 2,
    'one failed startup followed by exactly one successful retry');
recovering.cleanup();
assert.equal(layoutTimers.size, 0);
assert.equal(panelBox.y, 0);
layoutSettings.mode = 'full';

// Full Header in CSS-only mode must also retain a visible CSS backplate;
// previously full-header fallback could fail or become transparent.
layoutSettings.mode = 'full';
const nativeFull = new TopBarIslands({
    vendor: null, settings: null, forceCssOnly: true,
    layoutSettings, readAppearance: () => ({milky: false}),
    panel, layout, display,
});
assert.equal(nativeFull.setup(), true);
assert.equal(nativeFull._regions.length, 1);
assert.equal(nativeFull._regions[0].cssOnly, true);
assert.equal(panel.classes.has('vliq-top-header-ready'), false,
    'shader-ready class cannot suppress native CSS full-header paint');
assert.equal(stageSignals.size, 0);
nativeFull.cleanup();

// Bottom Taskbar keeps native GNOME app control wiring and CSS paint.
layoutSettings.mode = 'bottom';
const nativeBottom = new TopBarIslands({
    vendor: null, settings: null, forceCssOnly: true,
    layoutSettings, readAppearance: () => ({milky: false}),
    panel, layout, display,
    bottomTaskbarFactory() {
        return {
            setup() {panelBox.y = monitor.height - panelBox.height;return true;},
            cleanup() {panelBox.y = 0;},
            isActive() {return true;},
            ownsChrome() {return true;},
        };
    },
});
assert.equal(nativeBottom.setup(), true);
assert.equal(nativeBottom.isBottomTaskbarActive(), true);
assert.match(layoutSettings.status, /CSS fallback/);
assert.equal(stageSignals.size, 0,
    'Bottom uses its native taskbar guards, not an extra shader frame hook');
assert.equal(panel.classes.has('vliq-bottom-taskbar-css-fallback'), true);
assert.equal(panel.classes.has('vliq-bottom-taskbar-glass-attached'), false);
nativeBottom.cleanup();
assert.equal(panel.classes.has('vliq-bottom-taskbar-css-fallback'), false);
assert.equal(layoutTimers.size, 0);
const integration = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/liquidGlassDock.js',
    import.meta.url
), 'utf8');
const begin = integration.indexOf('    _setupTopPanelGlass() {');
const finish = integration.indexOf('    _setupNativeNotificationStyler() {', begin);
assert.ok(begin >= 0 && finish > begin);
const topSetup = integration.slice(begin, finish);
assert.match(topSetup, /layoutSettings: this\._vliqSettings/,
    'full/bottom setting must come from canonical VLIQ schema');
assert.match(topSetup, /new TopBarIslands\(/,
    'new top bar must use the panel layout manager');
assert.doesNotMatch(topSetup, /new this\._vendor\.DashManager\(/,
    'do not recreate the old single full-width glass strip');
assert.match(integration, /this\._topPanelIslands\?\.updateAppearance\(\)/,
    'global Material Appearance must refresh the panel shader');
const dynamicPanel = integration.indexOf(
    "'#panel.vliq-liquid-top-panel {"
);
assert.ok(dynamicPanel >= 0);
const dynamicPanelCss = integration.slice(dynamicPanel, dynamicPanel + 275);
assert.match(dynamicPanelCss, /background-color: transparent !important/,
    'dynamic CSS must keep the native full-width panel transparent');
assert.doesNotMatch(dynamicPanelCss, /background-color: rgba/,
    'global Appearance updates cannot repaint a full-width tint');

const schema = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/schemas/org.gnome.shell.extensions.vliq.gschema.xml',
    import.meta.url
), 'utf8');
const prefs = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/prefs.js', import.meta.url
), 'utf8');
assert.match(schema, /name="top-header-layout" type="s"/);
const installer = await readFile(new URL(
    '../gnome-shell/install.sh', import.meta.url
), 'utf8');
assert.match(installer, /"topBarIslands\.js"/,
    'panel manager must be included in hot-reload and Store ZIP packaging');
console.log("Full Header and Bottom Taskbar lifecycle PASS");
