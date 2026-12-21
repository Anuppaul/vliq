import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {BottomTaskbarPreview} from './bottomTaskbarPreview.js';
import {LiquidGlassIntegration, loadLiquidGlassVendorModules, validateVendorApi} from './liquidGlassDock.js';
import {NativeCssIntegration} from './nativeCssIntegration.js';
import {SearchSurfaceManager} from './searchSurface.js';
import {SpotlightSearchController} from './spotlightSearch.js';
import {QuickBrightnessManager} from './quickBrightness.js';
import {DisplayColorManager} from './displayColor.js';

const DOCK_PREVIEW_RESCAN_MS = 1400;
const RUNTIME_SINGLETON_KEY = '__vliqDesktopActiveRuntime';
const VLIQ_SCHEMA_ID = 'org.gnome.shell.extensions.vliq';

// Ubuntu ships separate icon themes for each Yaru accent. Wallpaper tools
// can change the desktop accent without selecting the corresponding icons.
function watchYaruAccent(preferences) {
    const variants = {
        blue: '-blue', teal: '-prussiangreen', green: '-olive',
        yellow: '-yellow', orange: '', red: '-red', pink: '-magenta',
        purple: '-purple', slate: '-sage', brown: '-wartybrown',
    };
    let desktop = null;
    let accentId = 0;
    let original = null;
    let applied = null;

    function sync() {
        const current = desktop.get_string('icon-theme');
        const suffix = current.endsWith('-dark') ? '-dark' : '';
        if (!Object.values(variants).some(v => current === 'Yaru' + v + suffix))
            return;

        const variant = variants[desktop.get_string('accent-color')];
        if (variant === undefined || !desktop.is_writable('icon-theme'))
            return;
        const target = 'Yaru' + variant + suffix;
        if (current === target)
            return;
        const installed = GLib.get_system_data_dirs().some(dir =>
            GLib.file_test(GLib.build_filenamev([dir, 'icons', target, 'index.theme']),
                GLib.FileTest.IS_REGULAR));
        if (!installed)
            return;
        if (current !== applied)
            original = desktop.get_user_value('icon-theme');
        if (desktop.set_string('icon-theme', target))
            applied = target;
    }

    function stop() {
        if (!desktop)
            return;
        desktop.disconnect(accentId);
        if (desktop.get_string('icon-theme') === applied && desktop.is_writable('icon-theme')) {
            if (original)
                desktop.set_value('icon-theme', original);
            else
                desktop.reset('icon-theme');
        }
        desktop = original = applied = null;
    }

    function update() {
        if (!preferences.get_boolean('sync-yaru-icons')) {
            stop();
            return;
        }
        if (desktop)
            return;
        desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        accentId = desktop.connect('changed::accent-color', sync);
        sync();
    }

    const id = preferences.connect('changed::sync-yaru-icons', update);
    update();
    return () => {
        preferences.disconnect(id);
        stop();
    };
}

function createCanonicalVLIQSettings(uuid) {
    const schemaDir = GLib.build_filenamev([
        GLib.get_user_data_dir(),
        'gnome-shell',
        'extensions',
        uuid,
        'schemas',
    ]);

    const source = Gio.SettingsSchemaSource.new_from_directory(
        schemaDir,
        Gio.SettingsSchemaSource.get_default(),
        false
    );
    const schema = source.lookup(VLIQ_SCHEMA_ID, true);

    if (!schema) {
        throw new Error(
            'VLIQ canonical GSettings schema was not found: ' +
            schemaDir
        );
    }

    return new Gio.Settings({settings_schema: schema});
}

export default class VLIQRuntime extends Extension {
    async enable() {
        const previousRuntime = globalThis[RUNTIME_SINGLETON_KEY];
        if (previousRuntime && previousRuntime !== this) {
            try {
                previousRuntime.disable();
            } catch (error) {
                logError(
                    error,
                    'VLIQ: failed to retire duplicate runtime'
                );
            }
        }

        this._disabled = false;
        const lifecycle = this._lifecycleGeneration = (this._lifecycleGeneration ?? 0) + 1;

        // Runtime revisions are hot-swapped without reloading the stable
        // bootstrap extension. Extension.getSettings() can therefore retain
        // the schema snapshot that existed when the bootstrap was loaded.
        // Always load the canonical compiled schema afresh so newly added
        // runtime/prefs keys bind immediately in the current Shell session.
        try {
            this._settings =
                createCanonicalVLIQSettings(this.uuid);
        } catch (error) {
            logError(
                error,
                'VLIQ: canonical settings load failed; using bootstrap schema'
            );
            this._settings = this.getSettings();
        }

        this._appSystem = Shell.AppSystem.get_default();
        this._globalWindowPreview = new BottomTaskbarPreview({
            layout: Main.layoutManager, settings: this._settings,
        });
        this._globalPreviewItems = new WeakMap();
        this._globalPreviewAnchor = null;
        this._dockPreviewHooks = new Map();
        this._dockPreviewRescanId = 0;
        this._liquidGlassIntegration = null;
        this._startingBackend = null;
        this._rendererGeneration = (this._rendererGeneration ?? 0) + 1;
        // Preserve the queue across disable/re-enable of the Store instance.
        // Old asynchronous initialization must settle before a new backend
        // acquires shared renderer resources.
        this._rendererSwitchPromise ??= Promise.resolve();
        this._rendererFailureReason = '';
        this._searchSurfaceManager = null;
        this._spotlightSearch = null;
        this._quickBrightnessManager = null;
        this._displayColorManager = null;
        // GNOME's startup animation temporarily owns the compositor scene
        // and monitor layout. Do not attach optical effects or move panel
        // chrome until its native startup-complete signal.
        await this._waitForDesktopStartup();
        if (this._disabled || lifecycle !== this._lifecycleGeneration)
            return;

        this._searchSurfaceManager =
            new SearchSurfaceManager();
        this._searchSurfaceManager.setup();

        this._stopYaruSync = watchYaruAccent(this._settings);

        // A CSS-only backend is a first-class option, not a last-resort
        // broken-theme state. Auto chooses optics when initialization works,
        // but leaves ALL GNOME layouts usable when vendor startup fails.
        // Register only the renderer preference before awaiting the backend.
        this._rendererSettingsChangedId = this._settings.connect(
            'changed::renderer-backend', () => {
                if (this._disabled || lifecycle !== this._lifecycleGeneration)
                    return;
                this._rendererFailureReason = '';
                void this._switchRendererBackend();
            });
        let pending = this._switchRendererBackend();
        while (true) {
            await pending;
            if (this._disabled || lifecycle !== this._lifecycleGeneration)
                return;
            // A preference change may have superseded the initial request.
            // Do not create controls against an unpublished backend.
            if (pending === this._rendererSwitchPromise)
                break;
            pending = this._rendererSwitchPromise;
        }

        this._spotlightSearch =
            new SpotlightSearchController({
                settings: this._settings,
                appSystem: this._appSystem,
                attachSpotlightGlass:
                    (
                        target,
                        resultsTarget,
                        hostLayer
                    ) =>
                        this._liquidGlassIntegration
                            ?.attachSpotlightGlass?.(
                                target,
                                resultsTarget,
                                hostLayer
                            ) ??
                        false,
                refreshAdaptiveText: () =>
                    this._liquidGlassIntegration
                        ?.refreshAdaptiveText?.(),
            });
        this._spotlightSearch.setup();

        // GNOME 50 Quick Settings brightness directly beneath Sound.
        // Reuse hardware backlight when available; provide native-looking
        // software dimming on desktops where GNOME hides brightness.
        try {
            this._quickBrightnessManager =
                new QuickBrightnessManager(this._settings);
            this._quickBrightnessManager.setup();
        } catch (error) {
            try { this._quickBrightnessManager?.cleanup(); } catch {}
            this._quickBrightnessManager = null;
            console.warn('[VLIQ][Brightness] setup skipped: ' + error);
        }

        try {
            this._displayColorManager = new DisplayColorManager();
            this._displayColorManager.setup();
        } catch (error) {
            try { this._displayColorManager?.cleanup(); } catch {}
            this._displayColorManager = null;
            console.warn('[VLIQ][DisplayColor] setup skipped: ' + error);
        }

        this._setupDockHoverPreviews();

        globalThis[RUNTIME_SINGLETON_KEY] = this;
        console.log(
            '[VLIQ] Desktop runtime active'
        );
    }

    _waitForDesktopStartup() {
        const layout = Main.layoutManager;
        if (!layout?._startingUp)
            return Promise.resolve();
        return new Promise(resolve => {
            let id = 0;
            const finish = () => {
                if (this._cancelDesktopStartup !== finish)
                    return;
                this._cancelDesktopStartup = null;
                if (id) {
                    layout.disconnect(id);
                    id = 0;
                }
                resolve();
            };
            this._cancelDesktopStartup = finish;
            try {
                id = layout.connect('startup-complete', finish);
                if (!layout._startingUp)
                    finish();
            } catch {
                finish();
            }
        });
    }

    _publishRendererStatus(value) {
        if (this._settings && this._settings.get_string('renderer-runtime-status') !== value)
            this._settings.set_string('renderer-runtime-status', value);
    }

    _switchRendererBackend(reason = '') {
        if (this._disabled || !this._settings)
            return Promise.resolve();
        if (reason)
            this._rendererFailureReason = reason;
        const generation = ++this._rendererGeneration;
        const current = () => !this._disabled &&
            generation === this._rendererGeneration;
        const retire = backend => {
            try { backend?.disable(); } catch (error) {
                console.warn('[VLIQ][Renderer] backend cleanup: ' + error);
            }
        };

        // Cancel pending work immediately, but keep the serialized queue.
        // Cancellation invalidates the backend's own generation; a late
        // promise may still resolve, but cannot publish a replacement.
        const previousPending = this._startingBackend;
        this._startingBackend = null;
        retire(previousPending);

        const switchBackend = async () => {
            if (!current())
                return;
            const old = this._liquidGlassIntegration;
            const requested = this._settings?.get_string('renderer-backend') ?? 'auto';
            const cssOnly = requested === 'native-css' ||
                Boolean(this._rendererFailureReason);
            let status = cssOnly
                ? (requested === 'native-css'
                    ? 'Native CSS (selected; no VLIQ shaders)'
                    : 'Native CSS (shader unavailable: ' +
                        this._rendererFailureReason + ')')
                : 'Auto: Liquid/Frosted GPU renderer';
            // Keep the current panel and Dock in place while GJS reads modules.
            // A cached older module graph may also be missing required exports.
            if (old instanceof NativeCssIntegration) {
                if (cssOnly) {
                    this._publishRendererStatus(status);
                    return;
                }
                try {
                    const vendor = await loadLiquidGlassVendorModules(this._settings);
                    validateVendorApi(vendor);
                } catch (error) {
                    if (current())
                        this._publishRendererStatus('Native CSS (GPU renderer unavailable: ' + error + ')');
                    return;
                }
                if (!current())
                    return;
            }
            this._liquidGlassIntegration = null;
            retire(old);
            if (!current())
                return;

            let candidate = null;
            let gpu = null;
            let startupFailure = '';
            const start = async backend => {
                candidate = backend;
                this._startingBackend = backend;
                await backend.enable();
                return current() && this._startingBackend === backend;
            };
            const releaseCandidate = () => {
                const owned = candidate;
                candidate = null;
                if (this._startingBackend === owned) {
                    this._startingBackend = null;
                    retire(owned);
                }
                // Otherwise the superseding request or disable() already
                // retired it. Never clean another generation's resources.
            };
            try {
                if (cssOnly) {
                    if (!await start(new NativeCssIntegration({vliqSettings: this._settings}))) {
                        releaseCandidate();
                        return;
                    }
                } else {
                    gpu = new LiquidGlassIntegration({
                        vliqSettings: this._settings,
                        onRendererFailure: error => {
                            if (!current() || !gpu)
                                return;
                            if (this._startingBackend === gpu)
                                startupFailure = String(error);
                            else if (this._liquidGlassIntegration === gpu)
                                void this._switchRendererBackend(String(error));
                        },
                    });
                    if (!await start(gpu)) {
                        releaseCandidate();
                        return;
                    }
                    if (startupFailure)
                        throw new Error(startupFailure);
                }
            } catch (error) {
                releaseCandidate();
                if (!current())
                    return;
                console.warn('[VLIQ][Renderer] startup: ' + error);
                if (cssOnly) {
                    status = 'Native CSS unavailable: ' + String(error);
                } else {
                    try {
                        if (!await start(new NativeCssIntegration({vliqSettings: this._settings}))) {
                            releaseCandidate();
                            return;
                        }
                        status = startupFailure
                            ? 'Native CSS (shader unavailable: ' + startupFailure + ')'
                            : 'Native CSS (GPU renderer startup failed)';
                    } catch (fallbackError) {
                        releaseCandidate();
                        status = 'Renderer unavailable: ' + String(fallbackError);
                    }
                }
            }
            if (!current()) {
                releaseCandidate();
                return;
            }
            if (this._startingBackend === candidate)
                this._startingBackend = null;
            this._liquidGlassIntegration = candidate;
            this._publishRendererStatus(status);
        };

        const pending = this._rendererSwitchPromise ?? Promise.resolve();
        this._rendererSwitchPromise = pending.then(switchBackend, switchBackend)
            .catch(error => {
                // A foreign Shell getter must not poison all later requests.
                if (current()) {
                    console.warn('[VLIQ][Renderer] transition: ' + error);
                    this._publishRendererStatus('Renderer unavailable: ' + String(error));
                }
            });
        return this._rendererSwitchPromise;
    }

    disable() {
        if (this._disabled)
            return;
        this._disabled = true;
        this._cancelDesktopStartup?.();
        this._lifecycleGeneration = (this._lifecycleGeneration ?? 0) + 1;
        this._rendererGeneration = (this._rendererGeneration ?? 0) + 1;
        if (globalThis[RUNTIME_SINGLETON_KEY] === this)
            delete globalThis[RUNTIME_SINGLETON_KEY];

        // Independent cleanup operations must survive a disposed foreign actor.
        const step = (name, action) => {
            try { action(); } catch (error) {
                logError(error, 'VLIQ: ' + name + ' cleanup failed');
            }
        };
        const signal = this._rendererSettingsChangedId;
        this._rendererSettingsChangedId = 0;
        if (signal)
            step('renderer settings', () => this._settings.disconnect(signal));
        if (this._stopYaruSync) {
            step('Yaru icons', this._stopYaruSync);
            this._stopYaruSync = null;
        }
        step('Dock hooks', () => this._cleanupDockHoverPreviews());
        step('window preview', () => this._globalWindowPreview?.destroy());
        this._globalWindowPreview = null;
        this._globalPreviewAnchor = null;
        step('display color', () => this._displayColorManager?.cleanup());
        this._displayColorManager = null;
        step('brightness', () => this._quickBrightnessManager?.cleanup());
        this._quickBrightnessManager = null;
        step('Spotlight', () => this._spotlightSearch?.destroy());
        this._spotlightSearch = null;
        step('search surface', () => this._searchSurfaceManager?.cleanup());
        this._searchSurfaceManager = null;

        const starting = this._startingBackend;
        const renderer = this._liquidGlassIntegration;
        this._startingBackend = null;
        this._liquidGlassIntegration = null;
        if (starting && starting !== renderer)
            step('pending renderer', () => starting.disable());
        step('renderer', () => renderer?.disable());
        this._nativeDockIndicatorHooks?.clear();
        this._globalPreviewItems = null;
        this._appSystem = null;
        this._settings = null;
    }

    _collectDockPreviewContainers() {
        const found = [];

        const walk = (actor, inDock = false) => {
            // The native dock is Shell chrome, separate from the overview
            // app grid and window actors. Keep hidden auto-hide docks eligible.
            if (!actor || actor === global.window_group ||
                actor === Main.layoutManager.overviewGroup)
                return;

            const name = actor.get_name() ?? '';
            if (name.startsWith('vliq-') || name.startsWith('lg-'))
                return;

            const dock = inDock || name === 'dashtodockContainer';
            if (name === 'dashtodockDashContainer') {
                found.push(actor);
                return;
            }

            if (!dock && actor.mapped === false)
                return;
            for (const child of actor.get_children() ?? [])
                walk(child, dock);
        };

        walk(Main.layoutManager.uiGroup);
        return found;
    }

    _dockPreviewSide(anchorActor) {
        if (!anchorActor)
            return null;

        let x = 0;
        let y = 0;
        let width = 0;
        let height = 0;

        try {
            [x, y] =
                anchorActor.get_transformed_position();
            [width, height] =
                anchorActor.get_transformed_size();
        } catch {
            return null;
        }

        const centerX = x + width / 2;
        const centerY = y + height / 2;
        const monitor = this._monitorAt(
            centerX,
            centerY
        );

        const distances = [
            {
                edge: 'left',
                value: Math.abs(x - monitor.x),
            },
            {
                edge: 'right',
                value: Math.abs(
                    monitor.x +
                    monitor.width -
                    (x + width)
                ),
            },
            {
                edge: 'top',
                value: Math.abs(y - monitor.y),
            },
            {
                edge: 'bottom',
                value: Math.abs(
                    monitor.y +
                    monitor.height -
                    (y + height)
                ),
            },
        ].sort((a, b) => a.value - b.value);

        switch (distances[0]?.edge) {
        case 'left':
            return 'right';
        case 'right':
            return 'left';
        case 'top':
            return 'bottom';
        case 'bottom':
            return 'top';
        default:
            return null;
        }
    }

    _findDockAppActors(container) {
        const found = [];

        const walk = actor => {
            if (!actor)
                return;

            const app = actor.app ?? null;
            if (
                app &&
                typeof app.get_windows === 'function' &&
                actor.icon &&
                typeof actor.connect === 'function'
            ) {
                found.push({actor, app});
                return;
            }

            for (const child of actor.get_children() ?? [])
                walk(child);
        };

        walk(container);
        return found;
    }

    _hookDockPreviewActor(actor, app) {
        if (
            !actor ||
            !app ||
            this._dockPreviewHooks.has(actor)
        ) {
            return;
        }

        const item =
            actor.get_parent() ?? null;
        const label =
            item?.label ?? null;

        const entry = {
            hoverId: 0,
            destroyId: 0,
            label,
            labelVisibleId: 0,
            labelIdleId: 0,
        };

        if (label) {
            try {
                entry.labelVisibleId = label.connect(
                    'notify::visible',
                    () => {
                        if (
                            this._globalPreviewAnchor !== actor ||
                            !label.visible
                        ) {
                            return;
                        }

                        try {
                            label.remove_all_transitions();
                            label.opacity = 0;
                            label.hide();
                        } catch {}
                    }
                );
            } catch {}
        }

        try {
            entry.hoverId = actor.connect(
                'notify::hover',
                () => {
                    if (
                        this._disabled ||
                        !actor.get_parent()
                    ) {
                        return;
                    }

                    if (actor.get_hover?.()) {

                        const shown =
                            this._showAppPreview(
                                app,
                                actor,
                                this._dockPreviewSide(actor)
                            );

                        if (shown) {
                            // Dash-to-Dock owns its hover label on the parent
                            // DashItemContainer. It has showLabel(), but no
                            // hideLabel() helper, so suppress the real label
                            // actor directly after cancelling its fade-in.
                            try {
                                label?.remove_all_transitions();
                                if (label)
                                    label.opacity = 0;
                                label?.hide();
                            } catch {}

                            if (entry.labelIdleId)
                                return;
                            entry.labelIdleId = GLib.idle_add(
                                GLib.PRIORITY_DEFAULT_IDLE,
                                () => {
                                    entry.labelIdleId = 0;
                                    if (
                                        !this._disabled &&
                                        this._dockPreviewHooks?.get(actor) === entry &&
                                        this._globalPreviewAnchor === actor &&
                                        actor.get_hover?.()
                                    ) {
                                        try {
                                            label?.remove_all_transitions();
                                            if (label)
                                                label.opacity = 0;
                                            label?.hide();
                                        } catch {}
                                    }
                                    return GLib.SOURCE_REMOVE;
                                }
                            );
                        }
                    } else {
                        this._scheduleAppPreviewHide(actor);
                    }
                }
            );
        } catch {}

        try {
            entry.destroyId = actor.connect(
                'destroy',
                () => {
                    this._releaseDockPreviewHook(actor, entry, true);
                }
            );
        } catch {}

        this._dockPreviewHooks.set(actor, entry);
    }

    _nativeDockIndicatorInk() {
        const group = Main.layoutManager?.uiGroup;
        if (group?.has_style_class_name?.('vliq-global-milky'))
            return '#32343b';
        if (group?.has_style_class_name?.('vliq-native-css'))
            return group.has_style_class_name('vliq-native-css-dark')
                ? '#F9F6F2' : '#32343b';
        return Main.panel?.has_style_class_name('vliq-status-ink-dark')
            ? '#32343b' : '#F9F6F2';
    }

    _restoreNativeDockIndicator(actor) {
        const entry = this._nativeDockIndicatorHooks?.get(actor);
        if (!entry)
            return;
        this._nativeDockIndicatorHooks.delete(actor);
        for (const {indicator, original, wrapper, own} of entry.hooks) {
            try {
                if (indicator._computeStyle === wrapper) {
                    if (own)
                        indicator._computeStyle = original;
                    else
                        delete indicator._computeStyle;
                    indicator._area?.queue_repaint?.();
                }
            } catch {}
        }
        try {
            if (entry.dot?.get_style?.() === entry.applied)
                entry.dot.set_style(entry.originalStyle);
        } catch {}
    }

    _syncNativeDockIndicator(actor, ink) {
        this._nativeDockIndicatorHooks ??= new Map();
        const owner = actor._indicator;
        const dot = actor._dot;
        let entry = this._nativeDockIndicatorHooks.get(actor);
        if (entry && (entry.owner !== owner || entry.dot !== dot)) {
            this._restoreNativeDockIndicator(actor);
            entry = null;
        }
        if (!entry) {
            entry = {owner, dot, hooks: [], ink,
                originalStyle: dot?.get_style?.() ?? null, applied: null};
            this._nativeDockIndicatorHooks.set(actor, entry);
            for (const indicator of owner?._indicators ?? []) {
                if (!indicator?._area || typeof indicator._computeStyle !== 'function')
                    continue;
                const original = indicator._computeStyle;
                const own = Object.prototype.hasOwnProperty.call(indicator, '_computeStyle');
                const wrapper = function (...args) {
                    const result = original.apply(this, args);
                    const Color = Clutter.Color ?? Cogl.Color;
                    const [ok, color] = Color.from_string(entry.ink);
                    if (ok) {
                        this._bodyColor = color;
                        this._borderColor = color;
                    }
                    return result;
                };
                indicator._computeStyle = wrapper;
                entry.hooks.push({indicator, original, wrapper, own});
            }
            entry.ink = null;
        }
        if (entry.ink === ink)
            return;
        entry.ink = ink;
        if (dot) {
            const base = (entry.originalStyle ?? '').replace(
                /(?:^|;)\s*background-color\s*:[^;]*/gi, '');
            entry.applied = base + (base && !base.endsWith(';') ? ';' : '') +
                'background-color: ' + ink + ';';
            dot.set_style?.(entry.applied);
        }
        for (const {indicator} of entry.hooks)
            indicator._area?.queue_repaint?.();
    }

    _releaseDockPreviewHook(actor, entry, actorDestroyed = false) {
        if (this._dockPreviewHooks?.get(actor) !== entry)
            return;
        this._dockPreviewHooks.delete(actor);
        const idle = entry.labelIdleId;
        entry.labelIdleId = 0;
        if (idle) {
            GLib.source_remove(idle);
        }
        if (!actorDestroyed) {
            try { if (entry.hoverId) actor.disconnect(entry.hoverId); } catch {}
            try { if (entry.destroyId) actor.disconnect(entry.destroyId); } catch {}
        }
        try {
            if (entry.label && entry.labelVisibleId)
                entry.label.disconnect(entry.labelVisibleId);
        } catch {}
        entry.hoverId = entry.destroyId = entry.labelVisibleId = 0;
        try { this._restoreNativeDockIndicator(actor); } catch {}
        if (this._globalPreviewAnchor === actor) {
            this._globalWindowPreview?.close();
            this._globalPreviewAnchor = null;
        }
    }

    _scanDockHoverPreviews() {
        if (this._disabled)
            return;

        const live = new Set();
        const ink = this._nativeDockIndicatorInk();

        for (
            const container of
            this._collectDockPreviewContainers()
        ) {
            for (
                const {actor, app} of
                this._findDockAppActors(container)
            ) {
                live.add(actor);
                this._syncNativeDockIndicator(actor, ink);
                this._hookDockPreviewActor(actor, app);
            }
        }

        for (const actor of this._nativeDockIndicatorHooks?.keys() ?? []) {
            if (!live.has(actor))
                this._restoreNativeDockIndicator(actor);
        }

        for (const [actor, entry] of this._dockPreviewHooks) {
            if (!live.has(actor))
                this._releaseDockPreviewHook(actor, entry);
        }
    }

    _setupDockHoverPreviews() {
        this._cleanupDockHoverPreviews();
        this._scanDockHoverPreviews();

        const sourceId = this._dockPreviewRescanId =
            GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                DOCK_PREVIEW_RESCAN_MS,
                () => {
                    if (this._disabled || this._dockPreviewRescanId !== sourceId)
                        return GLib.SOURCE_REMOVE;

                    this._scanDockHoverPreviews();
                    return GLib.SOURCE_CONTINUE;
                }
            );
    }

    _cleanupDockHoverPreviews() {
        const id = this._dockPreviewRescanId;
        this._dockPreviewRescanId = 0;
        if (id) {
            GLib.source_remove(id);
        }
        for (const [actor, entry] of this._dockPreviewHooks ?? [])
            this._releaseDockPreviewHook(actor, entry);
        for (const actor of this._nativeDockIndicatorHooks?.keys() ?? [])
            this._restoreNativeDockIndicator(actor);
    }

    _monitorAt(x, y) {
        for (const monitor of Main.layoutManager.monitors) {
            if (
                x >= monitor.x &&
                x < monitor.x + monitor.width &&
                y >= monitor.y &&
                y < monitor.y + monitor.height
            ) {
                return monitor;
            }
        }

        return Main.layoutManager.primaryMonitor ?? {
            x: 0,
            y: 0,
            width: global.stage.width,
            height: global.stage.height,
        };
    }

    _globalPreviewItem(app, anchorActor, preferredSide) {
        if (!anchorActor || !app)
            return null;
        let item = this._globalPreviewItems?.get(anchorActor) ?? null;
        if (!item) {
            item = {app, button: anchorActor, side: preferredSide};
            this._globalPreviewItems?.set(anchorActor, item);
        } else {
            item.app = app;
            item.side = preferredSide;
        }
        return item;
    }

    _showAppPreview(app, anchorActor, preferredSide = null) {
        if (this._globalWindowPreview) {
            const item = this._globalPreviewItem(
                app, anchorActor, preferredSide);
            if (!item)
                return false;
            const running = (app.get_windows() ?? []).some(w =>
                !w.skip_taskbar && Boolean(w.get_compositor_private()));
            if (!running) {
                this._globalWindowPreview.close();
                this._globalPreviewAnchor = null;
                return false;
            }
            this._globalPreviewAnchor = anchorActor;
            this._globalWindowPreview.onButtonHover(item, true);
            return true;
        }
        return false;
    }

    _scheduleAppPreviewHide(anchorActor = null) {
        if (this._globalWindowPreview) {
            // Late LEAVE from another icon must never dismiss the newly
            // hovered icon's pending live preview.
            const anchor = this._globalPreviewAnchor;
            if (anchorActor && anchorActor !== anchor)
                return;
            const item = anchor
                ? this._globalPreviewItems?.get(anchor) : null;
            if (item)
                this._globalWindowPreview.onButtonHover(item, false);
            return;
        }
    }
}
