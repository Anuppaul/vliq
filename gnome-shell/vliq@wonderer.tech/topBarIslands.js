// Full-width native panel and bottom taskbar.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {frameDue} from './frameBudget.js';
import {PanelGlassSurface} from './panelGlass.js';
import {BottomTaskbar} from './bottomTaskbar.js';
import {primaryPanelIsFullscreen} from './fullscreenPanelGuard.js';

const STAGE_SYNC_FPS = 24;
// GSettings changes normally arrive as signals. A low-cost reconciliation
// also repairs missed signals and runtime hot-reload ordering on idle desktops.
const LAYOUT_RECONCILE_SECONDS = 1;
const MAX_LAYOUT_RETRIES = 3;
const LAYOUT_RETRY_COOLDOWN_US = 4_000_000;
const MIN_HEIGHT = 14;
const REGIONS = Object.freeze([
    ['left', '_leftBox'],
    ['center', '_centerBox'],
    ['right', '_rightBox'],
]);

export class TopBarIslands {
    constructor({vendor, settings, readAppearance, layoutSettings = null,
        bottomTaskbarFactory = null, getDockEntries = null,
        forceCssOnly = false,
        onLayoutChanged = null,
        panel = Main.panel,
        layout = Main.layoutManager, display = global.display}) {
        this._vendor = vendor;
        this._settings = settings;
        this._forceCssOnly = forceCssOnly === true;
        // VLIQ's canonical schema controls the layout. The renderer's
        // separate settings still control LiquidEffect optics.
        this._layoutSettings = layoutSettings;
        this._layoutMode = null;
        this._bottomTaskbarFactory = bottomTaskbarFactory ??
            (options => new BottomTaskbar(options));
        this._getDockEntries = getDockEntries;
        this._onLayoutChanged = onLayoutChanged;
        this._bottomTaskbar = null;
        this._readAppearance = readAppearance;
        this._panel = panel;
        this._layout = layout;
        this._display = display;
        this._regions = [];
        this._signals = [];
        this._stageSignal = 0;
        this._enabled = false;
        this._visibilityGate = null;
        this._host = null;
        this._panelRoot = null;
        this._hasReportedReady = false;
        this._lastStageSyncUs = 0;
        this._syncing = false;
        this._switchingLayout = false;
        this._layoutWatchId = 0;
        this._failedDesired = null;
        this._failedAttempts = 0;
        this._retryNotBeforeUs = 0;
    }

    isBottomTaskbarActive() {
        return this._layoutMode === 'bottom' &&
            this._bottomTaskbar?.isActive() === true;
    }

    // Separate paint ownership from instantaneous transformed coordinates.
    // During app activation GNOME can temporarily relocate/reallocate the
    // native panel; the Bottom session still owns the ONLY Dock backplate.
    ownsBottomTaskbarChrome() {
        return this._layoutMode === 'bottom' &&
            this._bottomTaskbar?.ownsChrome() === true;
    }

    _publishLayoutStatus(message) {
        if (!this._layoutSettings?.set_string)
            return;
        try {
            const previous = this._layoutSettings.get_string(
                'top-header-runtime-status'
            );
            if (previous !== message)
                this._layoutSettings.set_string(
                    'top-header-runtime-status', message
                );
        } catch (error) {
            console.warn('[VLIQ][TopBar] status unavailable: ' + error);
        }
    }

    _activeStatus() {
        if (this._layoutMode === null)
            return 'Desktop layout unavailable — native GNOME panel retained';
        if (this._layoutMode === 'bottom')
            return this.isBottomTaskbarActive()
                ? (!this._forceCssOnly && this._regions.length
                    ? 'Bottom Taskbar active (Liquid Glass)'
                    : 'Bottom Taskbar active (CSS fallback)')
                : 'Bottom Taskbar unavailable';
        return 'Full Header active';
    }

    setVisibilityGate(callback) {
        this._visibilityGate = typeof callback === 'function'
            ? callback : null;
        this.sync();
    }

    setup() {
        if (this._enabled)
            return true;

        const panel = this._panel;
        const layout = this._layout;
        const host = layout?.uiGroup;
        const nativePanelBox = layout?.panelBox;
        if (!panel || !host || !nativePanelBox) {
            this._publishLayoutStatus(
                'Error: native GNOME panel/host unavailable'
            );
            return false;
        }

        // Use GNOME's OWN left/center/right allocations. Any applets,
        // indicators and menus stay in their original shell containers.
        const actors = REGIONS.map(([role, key]) => ({
            role, actor: panel[key],
        }));
        if (actors.some(({actor}) => !actor)) {
            this._publishLayoutStatus(
                'Error: native panel indicator boxes unavailable'
            );
            return false;
        }

        let root = nativePanelBox;
        while (root && root.get_parent() !== host)
            root = root.get_parent() ?? null;
        if (!root) {
            this._publishLayoutStatus(
                'Error: native panel is outside GNOME uiGroup'
            );
            return false;
        }

        this._host = host;
        this._panelRoot = root;
        let initialFailure = null;
        try {
            // Prefer the saved layout on the very first compositor frame.
            // If GNOME has not finished creating optional native controls,
            const requested = this._preferredLayout();
            try {
                this._buildLayout(requested);
            } catch (error) {
                console.warn('[VLIQ][TopBar] startup ' +
                    requested + ' failed: ' + error);
                this._disposeLayout();
                if (requested === 'full')
                    throw error;
                initialFailure = 'Error activating ' + requested +
                    ' at startup: ' + String(error);
                this._failedDesired = requested;
                this._failedAttempts = 1;
                this._retryNotBeforeUs =
                    GLib.get_monotonic_time() + LAYOUT_RETRY_COOLDOWN_US;
                this._buildLayout('full');
            }

            this._enabled = true;
            // The native panel moves during Overview/fullscreen and can
            // receive late system indicators. Derive glass rectangles from
            // transformed native allocations, not saved/stale coordinates.
            if (!this._forceCssOnly) {
                this._stageSignal = global.stage.connect(
                    'before-update', () => this._syncStageFrame()
                );
            }
            // A selected layout can be committed by a separate
            // Preferences process even while Shell is idle and does not
            // paint a frame. Reconcile once/second to recover missed
            // GSettings notifications without polling on every frame.
            this._layoutWatchId = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT,
                LAYOUT_RECONCILE_SECONDS,
                () => {
                    if (!this._enabled)
                        return GLib.SOURCE_REMOVE;
                    this._reconcileLayout();
                    return GLib.SOURCE_CONTINUE;
                }
            );
            for (const [actor, signal] of [
                [layout, 'monitors-changed'],
                [layout.panelBox, 'notify::visible'],
                [panel, 'notify::mapped'],
                [this._display, 'in-fullscreen-changed'],
                [this._layoutSettings, 'changed::top-header-layout'],
            ]) {
                try {
                    if (!actor?.connect)
                        continue;
                    const id = actor.connect(signal, () => {
                        if (signal === 'changed::top-header-layout') {
                            // Explicit user selection overrides any
                            // cooldown from a previous failed attempt.
                            this._failedDesired = null;
                            this._failedAttempts = 0;
                            this._retryNotBeforeUs = 0;
                            this._reconcileLayout();
                        } else {
                            this.sync();
                        }
                    });
                    if (id)
                        this._signals.push({actor, id});
                } catch {
                    // Optional GNOME signals vary slightly across releases.
                }
            }
            this.sync();
            this._publishLayoutStatus(
                initialFailure ?? this._activeStatus()
            );
            console.log(
                '[VLIQ][TopBar] ' + this._layoutMode +
                ' native optical header attached'
            );
            return true;
        } catch (error) {
            console.warn('[VLIQ][TopBar] header fallback: ' + error +
                '\\n' + (error?.stack ?? ''));
            this.cleanup();
            // Never rewrite the selected layout on GNOME initialization
            // failure. The user must be able to inspect and retry it.
            this._publishLayoutStatus(
                'Error: desktop layout initialization failed: ' +
                String(error)
            );
            return false;
        }
    }

    _preferredLayout() {
        return this._layoutSettings?.get_string('top-header-layout') === 'bottom'
            ? 'bottom' : 'full';
    }

    _disposeLayout() {
        const regions = this._regions;
        const taskbar = this._bottomTaskbar;
        this._regions = [];
        this._bottomTaskbar = null;
        this._layoutMode = null;
        this._hasReportedReady = false;
        this._lastStageSyncUs = 0;
        for (const region of regions) {
            try { region.surface.destroy(); } catch {}
        }
        try { taskbar?.cleanup(); } catch (error) {
            console.warn('[VLIQ][TopBar] taskbar cleanup: ' + error);
        }
        // Restore native paint even if both layout builds failed.
        for (const name of [
            'vliq-bottom-taskbar',
            'vliq-system-dark-taskbar',
            'vliq-bottom-taskbar-glass-attached',
            'vliq-bottom-taskbar-css-fallback',
            'vliq-full-header',
            'vliq-top-header-ready',
            'vliq-liquid-top-panel',
        ]) {
            try { this._panel?.remove_style_class_name(name); } catch {}
        }
    }

    _syncSystemDarkTaskbarStyle() {
        const appearance = this._readAppearance?.() ?? {};
        // This class denotes the actual dark material. Milky remains white.
        const active = this._layoutMode === 'bottom' &&
            appearance.systemDarkTaskbar === true && appearance.milky !== true;
        if (active)
            this._panel?.add_style_class_name('vliq-system-dark-taskbar');
        else
            this._panel?.remove_style_class_name('vliq-system-dark-taskbar');
    }

    _buildLayout(mode) {
        this._layoutMode = mode;
        const panel = this._panel;
        panel.add_style_class_name('vliq-liquid-top-panel');
        this._syncSystemDarkTaskbarStyle();
        if (mode === 'bottom') {
            this._bottomTaskbar = this._bottomTaskbarFactory({
                panel: this._panel, layout: this._layout,
                display: this._display,
                getDockEntries: this._getDockEntries,
                settings: this._layoutSettings,
            });
            if (!this._bottomTaskbar?.setup())
                throw new Error('native bottom taskbar unavailable');
            panel.add_style_class_name('vliq-bottom-taskbar');
        }
        // One edge-to-edge bounded panel. It is placed under the native
        // panelBox and spans only its allocated 36-ish-pixel height.
        const surface = new PanelGlassSurface(
            this._vendor, this._settings, this._readAppearance,
            {cornerRadius: 0, borderless: mode === 'bottom',
                systemDarkTaskbar: mode === 'bottom',
                cssOnly: this._forceCssOnly}
        );
        if (!surface.attach(this._host, this._panelRoot)) {
            surface.destroy();
            if (mode !== 'bottom')
                throw new Error('full-header glass attach failed');

            // The bottom taskbar's native GNOME controls are usable
            // without a functioning offscreen glass FBO. Keep the mode
            // and CSS fallback rather than silently returning to the top
            // after a shader/GPU initialization failure.
            console.warn(
                '[VLIQ][Taskbar] panel material unavailable; ' +
                'keeping functional native bottom taskbar with CSS fallback'
            );
            panel.add_style_class_name('vliq-full-header');
            return;
        }
        // Record ownership before native styling can fail.
        this._regions.push({
            role: 'full', actor: panel, surface, cssOnly: this._forceCssOnly,
            ready: false,
            inactive: false, lastBounds: null, notReadyFrames: 0,
        });
        panel.add_style_class_name('vliq-full-header');
        if (mode === 'bottom' && !this._forceCssOnly) {
            // One paint owner from the moment the GPU material is
            // attached. Native CSS must not draw a second 13% veil
            // underneath the same liquid shader during first paint.
            panel.add_style_class_name(
                'vliq-bottom-taskbar-glass-attached');
        }
        if (mode === 'bottom' && this._forceCssOnly)
            panel.add_style_class_name('vliq-bottom-taskbar-css-fallback');
    }

    _reconcileLayout() {
        if (!this._enabled || this._switchingLayout)
            return;
        const wanted = this._preferredLayout();
        if (wanted !== this._layoutMode) {
            if (this._failedDesired !== wanted) {
                this._failedDesired = null;
                this._failedAttempts = 0;
                this._retryNotBeforeUs = 0;
            }
            const now = GLib.get_monotonic_time();
            if (this._failedAttempts >= MAX_LAYOUT_RETRIES ||
                now < this._retryNotBeforeUs)
                return;
            this._switchLayout();
            return;
        }
        // GNOME can move the panel back to its native top position
        // during monitor/work-area relayout. Repair a stale placement, but
        // ALWAYS reconcile the published status: an early "unavailable"
        // must clear after the first successful native allocation.
        if (wanted === 'bottom') {
            if (!this.isBottomTaskbarActive()) {
                this._bottomTaskbar?._placePanel();
            }
            const message = this.isBottomTaskbarActive()
                ? this._activeStatus()
                : 'Bottom Taskbar selected; native panel not at bottom';
            this._publishLayoutStatus(message);
        }
    }

    _switchLayout() {
        if (!this._enabled || this._switchingLayout)
            return;
        const next = this._preferredLayout();
        if (next === this._layoutMode)
            return;
        this._switchingLayout = true;
        let failureMessage = null;
        try {
            // The previous material and its GNOME actor adaptations must
            // be cleaned up before building another rendering mode.
            this._disposeLayout();
            try {
                this._buildLayout(next);
                this._failedDesired = null;
                this._failedAttempts = 0;
                this._retryNotBeforeUs = 0;
            } catch (error) {
                failureMessage = 'Error activating ' + next +
                    ': ' + String(error);
                console.warn(
                    '[VLIQ][TopBar] ' + next + ' mode unavailable: ' +
                    error + '\\n' + (error?.stack ?? '')
                );
                this._disposeLayout();
                try {
                    this._buildLayout('full');
                } catch (fallbackError) {
                    failureMessage += '; full header fallback failed: ' +
                        String(fallbackError);
                    console.warn(
                        '[VLIQ][TopBar] full header fallback failed: ' +
                        fallbackError
                    );
                    this._disposeLayout();
                }
                this._failedDesired = next;
                this._failedAttempts++;
                this._retryNotBeforeUs =
                    GLib.get_monotonic_time() + LAYOUT_RETRY_COOLDOWN_US;
            }
            // Only final reconciliation sees a complete layout.
            this.sync(true);
            this._publishLayoutStatus(
                failureMessage ?? this._activeStatus()
            );
            try { this._onLayoutChanged?.(this._layoutMode); }
            catch (error) {
                console.warn(
                    '[VLIQ][TopBar] Dock mode sync failed: ' + error
                );
            }
        } finally {
            this._switchingLayout = false;
        }
    }

    _syncStageFrame() {
        if (!this._enabled)
            return;
        const nowUs = GLib.get_monotonic_time();
        if (!frameDue(nowUs, this._lastStageSyncUs, STAGE_SYNC_FPS))
            return;
        this.sync();
    }

    _canShow() {
        if (!this._enabled)
            return false;
        if (this._visibilityGate && !this._visibilityGate())
            return false;
        if (primaryPanelIsFullscreen(this._layout, this._display))
            return false;
        if (this._layout?.panelBox?.visible === false ||
            this._panel?.visible === false ||
            this._panel?.mapped === false)
            return false;
        return true;
    }

    sync(transitionComplete = false) {
        if (!this._enabled || this._syncing ||
            (this._switchingLayout && !transitionComplete) || this._layoutMode === null)
            return;
        this._syncing = true;
        try {
            this._lastStageSyncUs = GLib.get_monotonic_time();
            this._syncFullHeader();
        } finally {
            this._syncing = false;
        }
    }

    _syncFullHeader() {
        const region = this._regions[0];
        if (!region || region.role !== 'full')
            return;
        const panel = this._panel;
        const glass = region.surface;
        const show = this._canShow();
        const box = this._layout?.panelBox;
        const monitor = this._layout?.primaryMonitor;
        const hide = () => {
            glass.hide();
            region.lastBounds = null;
            if (region.ready) {
                panel.remove_style_class_name('vliq-top-header-ready');
                region.ready = false;
            }
        };
        if (!show || !box || !monitor) {
            hide();
            return;
        }
        // Clip to the native panel allocation and primary monitor, never
        // cover the desktop. The full strip has square corners and follows
        // the original panel's paint opacity.
        const [x, y] = box.get_transformed_position() ?? [NaN, NaN];
        const [width, height] = box.get_transformed_size() ?? [NaN, NaN];
        const [hostX, hostY] =
            this._host.get_transformed_position() ?? [0, 0];
        if (![x, y, width, height, hostX, hostY].every(Number.isFinite)) {
            hide();
            return;
        }
        const left = Math.max(x, monitor.x);
        const top = Math.max(y, monitor.y);
        const right = Math.min(x + width, monitor.x + monitor.width);
        const bottom = Math.min(y + height, monitor.y + monitor.height);
        const w = right - left;
        const h = bottom - top;
        if (w <= 1 || h < MIN_HEIGHT || h > 240) {
            hide();
            return;
        }
        const opacity = panel.get_paint_opacity() ?? panel.opacity ?? 255;
        const bounds = [left - hostX, top - hostY, w, h, opacity];
        const previous = region.lastBounds;
        if (!previous || bounds.some((v, i) => v !== previous[i])) {
            glass.setBounds(...bounds);
            region.lastBounds = bounds;
        } else {
            glass.syncFrame();
        }
        const materialReady = Boolean(glass.ready);
        let ready = materialReady;
        if (this._layoutMode === 'bottom') {
            // GNOME may transiently unmap/reallocate the panel during a
            // window activation. Do not flash the native CSS backdrop or
            // reshow Ubuntu Dock after a one-frame false readiness sample.
            region.notReadyFrames = materialReady ? 0 :
                (region.notReadyFrames ?? 0) + 1;
            const failureStable = region.notReadyFrames >= 12;
            ready = materialReady || (region.ready && !failureStable);
            // Never turn CSS fallback back on while an attached GPU actor
            // can still contain a cached frame. `ready=false` alone does
            // not guarantee that the old Cogl texture stopped painting.
            // CSS fallback is used ONLY when material.attach() failed and
            // there is no concurrent GPU material at all.
            // Paint ownership remains attached until _disposeLayout().
        }
        // A CSS-only header is itself the visible material. Marking it
        // shader-ready would suppress its fallback background entirely.
        if (region.cssOnly)
            ready = false;
        if (ready !== region.ready) {
            region.ready = ready;
            if (ready)
                panel.add_style_class_name('vliq-top-header-ready');
            else
                panel.remove_style_class_name('vliq-top-header-ready');
        }
    }

    updateAppearance() {
        if (!this._enabled)
            return;
        this._syncSystemDarkTaskbarStyle();
        for (const {surface} of this._regions)
            surface.updateAppearance();
        this.sync();
    }

    cleanup() {
        this._enabled = false;
        if (this._layoutWatchId) {
            GLib.source_remove(this._layoutWatchId);
            this._layoutWatchId = 0;
        }
        if (this._stageSignal) {
            global.stage.disconnect(this._stageSignal);
            this._stageSignal = 0;
        }
        for (const {actor, id} of this._signals) {
            try { actor.disconnect(id); } catch {}
        }
        this._signals = [];
        this._disposeLayout();
        this._visibilityGate = null;
        this._host = null;
        this._panelRoot = null;
        this._hasReportedReady = false;
        this._lastStageSyncUs = 0;
        this._syncing = false;
        this._switchingLayout = false;
        this._failedDesired = null;
        this._failedAttempts = 0;
        this._retryNotBeforeUs = 0;
        this._publishLayoutStatus('Inactive — GNOME Shell runtime stopped');
    }
}
