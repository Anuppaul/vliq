// VLIQ's shader-independent backend for software-rendered/low-end GNOME.
// This module deliberately imports NO vendored LiquidEffect or GPU capture
// manager. Native Shell actors own their contents, animation and input.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {TopBarIslands} from './topBarIslands.js';
import {FullscreenPanelChromeGuard} from './fullscreenPanelGuard.js';

const DOCK_UUIDS = [
    'ubuntu-dock@ubuntu.com',
    'dash-to-dock@micxgx.gmail.com',
];
const MAX_PANEL_SETUP_RETRIES = 8;

export class NativeCssIntegration {
    constructor({vliqSettings}) {
        this._settings = vliqSettings;
        this._topPanelIslands = null;
        this._fullscreenGuard = null;
        this._layoutSignal = 0;
        this._host = null;
        this._enabled = false;
        this._panelRetryId = 0;
        this._panelRetryAttempts = 0;
        this._panelReadinessSignals = [];
        this._settingUpPanel = false;
    }

    _dockEntries() {
        // Read the existing dock manager, NEVER instantiate another Dock.
        // Resolve on demand because Ubuntu Dock can rebuild on hotplug.
        const entries = [];
        const seen = new Set();
        for (const uuid of DOCK_UUIDS) {
            try {
                const state = Main.extensionManager?.lookup(uuid)?.stateObj;
                const manager = state?.dockManager ?? state?._dockManager;
                const docks = manager?._allDocks ?? manager?.allDocks ?? [];
                for (const dock of docks) {
                    const container =
                        dock?.dash?._dashContainer ??
                        dock?.dash?._container ?? null;
                    if (!container || seen.has(container))
                        continue;
                    seen.add(container);
                    entries.push({
                        container,
                        panelBackgroundActor:
                            dock?.dash?._background ?? null,
                    });
                }
            } catch {
                // An unavailable Dock must not block native GNOME layouts.
            }
        }

        // Current Ubuntu/Dash-to-Dock exports its manager at module scope,
        // not on extension.stateObj. Its existing chrome root is still a
        // named direct child of uiGroup. Resolve that actor without loading
        // another extension's JS or depending on the GPU renderer bridge.
        const layout = Main.layoutManager;
        const host = layout?.uiGroup ?? Main.uiGroup;
        for (const root of host?.get_children() ?? []) {
            try {
                if (root?.get_name() !== 'dashtodockContainer' ||
                    root === layout?.panelBox || root === Main.panel ||
                    (layout?.panelBox && root.contains(layout.panelBox)) ||
                    (Main.panel && root.contains(Main.panel)))
                    continue;
                if (entries.some(entry => entry.container === root ||
                    root.contains(entry.container)))
                    continue;
                // BottomTaskbar owns concealment and restores the exact
                // prior visibility/input state when leaving Bottom mode.
                entries.push({container: root, panelBackgroundActor: null});
            } catch {
                // Native Dock may be destroyed/replaced during monitor setup.
            }
        }
        return entries;
    }

    _publishPanelPending() {
        const key = 'top-header-runtime-status';
        const message = 'Waiting for native GNOME panel controls';
        if (this._settings?.get_string(key) !== message)
            this._settings?.set_string(key, message);
    }

    _clearPanelReadiness() {
        if (this._panelRetryId) {
            GLib.source_remove(this._panelRetryId);
            this._panelRetryId = 0;
        }
        for (const {actor, id} of this._panelReadinessSignals) {
            try { actor.disconnect(id); } catch {}
        }
        this._panelReadinessSignals = [];
    }

    _schedulePanelRetry() {
        if (!this._enabled || this._topPanelIslands || this._panelRetryId ||
            this._panelRetryAttempts >= MAX_PANEL_SETUP_RETRIES)
            return;
        this._panelRetryId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, 1, () => {
                this._panelRetryId = 0;
                this._panelRetryAttempts++;
                if (!this._ensurePanelLayout())
                    this._schedulePanelRetry();
                return GLib.SOURCE_REMOVE;
            });
    }

    _watchPanelReadiness() {
        if (!this._enabled || this._topPanelIslands)
            return;
        // Retry only while native controls are pending. Stop the bounded
        // timer after eight attempts; desktop events can still recover later.
        if (this._panelReadinessSignals.length === 0) {
            const retry = () => {
                if (!this._enabled || this._settingUpPanel)
                    return;
                this._panelRetryAttempts = 0;
                if (!this._ensurePanelLayout())
                    this._schedulePanelRetry();
            };
            for (const [actor, signal] of [
                [Main.layoutManager, 'startup-complete'],
                [Main.layoutManager, 'monitors-changed'],
                [this._host, 'child-added'],
            ]) {
                try {
                    const id = actor?.connect(signal, retry);
                    if (id)
                        this._panelReadinessSignals.push({actor, id});
                } catch {}
            }
        }
        this._schedulePanelRetry();
    }

    _ensurePanelLayout() {
        if (!this._enabled || this._settingUpPanel)
            return false;
        if (this._topPanelIslands)
            return true;
        if (!Main.panel) {
            this._publishPanelPending();
            return false;
        }

        this._settingUpPanel = true;
        let panel = null;
        try {
            // uiGroup may become available along with the late panel. Bind
            // native theme classes before publishing the recovered layout.
            if (!this._host) {
                this._host = Main.layoutManager?.uiGroup ?? Main.uiGroup ?? null;
                this._host?.add_style_class_name('vliq-native-css');
                this._host?.add_style_class_name('vliq-native-css-dark');
            }
            panel = new TopBarIslands({
                vendor: null,
                settings: null,
                layoutSettings: this._settings,
                forceCssOnly: true,
                getDockEntries: () => this._dockEntries(),
                readAppearance: () => ({systemDarkTaskbar: true}),
            });
            this._topPanelIslands = panel;
            if (!panel.setup())
                throw new Error('native panel layout is not ready');
            this._fullscreenGuard = new FullscreenPanelChromeGuard({
                layout: Main.layoutManager,
                display: global.display,
                panel: Main.panel,
                panelManager: panel,
            });
            this._fullscreenGuard.setup();
            this._clearPanelReadiness();
            return true;
        } catch (error) {
            try { this._fullscreenGuard?.cleanup(); } catch {}
            this._fullscreenGuard = null;
            // Clear ownership before cleanup emits the inactive status.
            this._topPanelIslands = null;
            try { panel?.cleanup(); } catch {}
            this._publishPanelPending();
            if (this._panelRetryAttempts === 0)
                console.warn('[VLIQ][NativeCSS] panel setup pending: ' + error);
            return false;
        } finally {
            this._settingUpPanel = false;
        }
    }

    enable() {
        if (this._enabled)
            return;
        this._enabled = true;
        this._host = Main.layoutManager?.uiGroup ?? Main.uiGroup ?? null;
        try {
            this._host?.add_style_class_name('vliq-native-css');
            this._host?.add_style_class_name('vliq-native-css-dark');
            this._layoutSignal = this._settings.connect('changed::top-header-layout', () => {
                if (this._topPanelIslands)
                    return;
                this._panelRetryAttempts = 0;
                if (!this._ensurePanelLayout())
                    this._watchPanelReadiness();
            });
            if (!this._ensurePanelLayout())
                this._watchPanelReadiness();
        } catch (error) {
            this.disable();
            throw error;
        }
    }

    isBottomTaskbarActive() {
        return this._topPanelIslands?.isBottomTaskbarActive() === true;
    }

    ownsBottomTaskbarChrome() {
        return this._topPanelIslands?.ownsBottomTaskbarChrome() === true;
    }

    attachSpotlightGlass() {
        // Spotlight retains its lightweight native CSS search UI.
        return false;
    }

    attachPreviewGlass() {
        // Preview cards already have a native CSS fallback in runtime.css.
        return false;
    }

    refreshAdaptiveText() {}

    disable() {
        if (!this._enabled)
            return;
        this._enabled = false;
        this._clearPanelReadiness();
        this._panelRetryAttempts = 0;
        try { this._fullscreenGuard?.cleanup(); } catch {}
        this._fullscreenGuard = null;
        try { this._topPanelIslands?.cleanup(); } catch {}
        this._topPanelIslands = null;
        if (this._layoutSignal) {
            this._settings?.disconnect(this._layoutSignal);
        }
        this._layoutSignal = 0;
        this._host?.remove_style_class_name('vliq-native-css-dark');
        this._host?.remove_style_class_name('vliq-native-css');
        this._host = null;
    }
}
