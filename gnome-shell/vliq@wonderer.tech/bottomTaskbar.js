// VLIQ GNOME 50 bottom taskbar. Reuse the native panel's input and menu
// actors; only move its chrome box and add a lightweight app-launcher strip.
// Everything is reversible on layout changes/hot reload. No extra compositor
// effect is created here: TopBarIslands owns the single full-width glass.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {BottomTaskbarPreview} from './bottomTaskbarPreview.js';

const MAX_TASKBAR_APPS = 11;
const APP_ICON_SIZE = 24;
// Late GNOME indicators are reconciled at low frequency; first paint and
// child-added events still receive an immediate arrow update.
const MENU_RECONCILE_INTERVAL_US = 350_000;

function safeDisconnect(object, id) {
    if (!id)
        return;
    try { object?.disconnect?.(id); } catch {}
}

export class BottomTaskbar {
    constructor({panel = Main.panel, layout = Main.layoutManager,
        display = global.display, appSystem = Shell.AppSystem.get_default(),
        shellSettings = null, getDockEntries = null,
        settings = null}) {
        this._panel = panel;
        this._layout = layout;
        this._display = display;
        this._appSystem = appSystem;
        this._shellSettings = shellSettings;
        this._ownsShellSettings = !shellSettings;
        this._getDockEntries = getDockEntries;
        this._settings = settings;
        this._enabled = false;
        this._start = null;
        this._appStrip = null;
        this._centerGroup = null;
        this._activity = null;
        this._activityDestroyId = 0;
        this._date = null;
        this._dateDestroyId = 0;
        this._dateParent = null;
        this._dateIndex = -1;
        this._destroyedNativeControls = new WeakSet();
        this._signals = [];
        this._stageId = 0;
        this._originalPanelPosition = null;
        this._originalCenterTranslation = 0;
        this._placingPanel = false;
        this._dockPaint = new Map();
        this._suppressedDockStruts = new WeakSet();
        this._dockVisibilityWatchers = new Map();
        this._dockConcealingActors = new Set();
        this._dockRootCache = new WeakMap();
        this._menuSides = new Map();
        this._lastMenuReconcileUs = 0;
        this._appKey = '';
        this._runningDotInk = null;
        // Preserve native St.Button actors across app-state updates. Rebuilding
        // every icon on click resets hover/focus and flashes the full row.
        this._appItems = new Map();
        // Task-completion/unread notification badges are NOT window counts.
        // Use GNOME's existing MessageTray sources without creating a
        // second Dock, monitoring every frame or changing notification state.
        this._notificationTray = null;
        this._notificationTraySignals = [];
        this._notificationSources = new Map();
        this._previewManager = null;
        this._nativeUpdateBoxes = null;
        this._patchedUpdateBoxes = null;
        this._updateBoxesWasOwn = false;
    }

    // Ownership survives transient panel allocations and focus changes.
    // isActive() below is ONLY a position/health probe; never use that
    // instantaneous geometry result to re-enable a competing Dock painter.
    ownsChrome() {
        return this._enabled;
    }

    isActive() {
        if (!this._enabled)
            return false;
        const box = this._layout?.panelBox;
        const monitor = this._layout?.primaryMonitor;
        if (!box || !monitor)
            return false;
        try {
            // GNOME 50 uses transformed allocation, not actor.x/y, to
            // determine the panel's real chrome/strut location. During a
            // relayout the local position may already be updated while the
            // painted actor is still at the previous location.
            const [x, y] = box.get_transformed_position();
            const [, drawnHeight] = box.get_transformed_size() ?? [];
            const height = Number.isFinite(drawnHeight) && drawnHeight > 1
                ? drawnHeight : (box.height > 1
                    ? box.height : (this._panel?.height || 36));
            const expectedY = monitor.y + monitor.height - height;
            return Number.isFinite(x) && Number.isFinite(y) &&
                Math.abs(x - monitor.x) < 3 &&
                Math.abs(y - expectedY) < 3;
        } catch {
            return false;
        }
    }

    _hookNativePanelRelayout() {
        const layout = this._layout;
        if (!layout || this._patchedUpdateBoxes ||
            typeof layout._updateBoxes !== 'function')
            return;
        const previous = layout._updateBoxes;
        const descriptor = Object.getOwnPropertyDescriptor(layout, '_updateBoxes');
        if (descriptor && !('value' in descriptor))
            return;
        // A later extension may retain this wrapper. Detach its owner on
        // cleanup so that chain cannot keep VLIQ alive or reactivate it.
        const state = {owner: this};
        const wrapper = function (...args) {
            const result = previous.apply(this, args);
            const owner = state.owner;
            if (owner?._enabled) {
                try { owner._placePanel(); } catch {}
            }
            return result;
        };
        try {
            Object.defineProperty(layout, '_updateBoxes', descriptor
                ? {...descriptor, value: wrapper}
                : {value: wrapper, configurable: true, writable: true});
            if (layout._updateBoxes !== wrapper) {
                state.owner = null;
                return;
            }
            this._nativeUpdateBoxes = previous;
            this._patchedUpdateBoxes = wrapper;
            this._updateBoxesWasOwn = Boolean(descriptor);
            this._updateBoxesDescriptor = descriptor ?? null;
            this._relayoutHookState = state;
        } catch (error) {
            state.owner = null;
            console.warn('[VLIQ][Taskbar] relayout hook unavailable: ' + error);
        }
    }

    _unhookNativePanelRelayout() {
        const layout = this._layout;
        const wrapper = this._patchedUpdateBoxes;
        const descriptor = this._updateBoxesDescriptor;
        if (this._relayoutHookState)
            this._relayoutHookState.owner = null;
        this._relayoutHookState = null;
        this._nativeUpdateBoxes = null;
        this._patchedUpdateBoxes = null;
        this._updateBoxesWasOwn = false;
        this._updateBoxesDescriptor = null;
        try {
            if (layout && wrapper && layout._updateBoxes === wrapper) {
                if (descriptor)
                    Object.defineProperty(layout, '_updateBoxes', descriptor);
                else
                    delete layout._updateBoxes;
            }
        } catch (error) {
            console.warn('[VLIQ][Taskbar] relayout restore unavailable: ' + error);
        }
    }

    _moveNativeDate(date, target, index = null) {
        if (!date || !target)
            return false;
        let origin = null;
        let originIndex = 0;
        try {
            origin = date.get_parent();
            if (origin === target)
                return true;
            if (origin) {
                originIndex = Math.max(0, origin.get_children().indexOf(date));
                origin.remove_child(date);
            }
            if (index === null)
                target.add_child(date);
            else
                target.insert_child_at_index(date, Math.max(0, index));
            if (date.get_parent() !== target)
                throw new Error('Native Date Menu was not attached');
            return true;
        } catch (error) {
            try {
                const parent = date.get_parent();
                if (parent === target && origin)
                    parent.remove_child(date);
                if (!date.get_parent() && origin)
                    origin.insert_child_at_index(date, originIndex);
            } catch {}
            console.warn('[VLIQ][Taskbar] Date Menu move failed: ' + error);
            return false;
        }
    }

    _syncNativeControls() {
        const panel = this._panel;
        let changed = false;
        // Shell can finish constructing or replace indicators after this
        // taskbar starts. Adopt each native actor once, retaining its menu
        // and input ownership and the state to restore on teardown.
        // Release wrappers in their destroy signal; GJS can log a critical
        // instead of throwing when a disposed actor is accessed. Ignore a
        // retired wrapper even if statusArea still briefly contains it.
        const currentActivity = panel?.statusArea?.activities?.container ?? null;
        const activity = this._destroyedNativeControls.has(currentActivity)
            ? null : currentActivity;
        if (activity !== this._activity) {
            if (this._activity) {
                try {
                    if (this._activityWasVisible)
                        this._activity.show();
                    else
                        this._activity.hide();
                } catch {}
            }
            safeDisconnect(this._activity, this._activityDestroyId);
            this._activityDestroyId = 0;
            this._activity = activity;
            this._activityWasVisible = activity?.visible !== false;
            if (activity) {
                this._activityDestroyId = activity.connect('destroy', () => {
                    this._destroyedNativeControls.add(activity);
                    if (this._activity === activity) {
                        this._activity = null;
                        this._activityDestroyId = 0;
                    }
                });
            }
            activity?.show();
            changed = true;
        }

        const currentDate = panel?.statusArea?.dateMenu?.container ?? null;
        const date = this._destroyedNativeControls.has(currentDate)
            ? null : currentDate;
        if (date !== this._date && this._date) {
            try {
                if (this._date.get_parent() === panel._rightBox)
                    this._moveNativeDate(this._date, this._dateParent,
                        this._dateIndex);
            } catch {}
            safeDisconnect(this._date, this._dateDestroyId);
            this._dateDestroyId = 0;
            this._date = null;
            this._dateParent = null;
            this._dateIndex = -1;
            changed = true;
        }

        // Only move GNOME's current Date Menu from its native center box.
        // The same check repairs a session update that moved it back.
        const original = date?.get_parent();
        if (date && original === panel._centerBox) {
            const index = date === this._date ? this._dateIndex :
                Math.max(0, original.get_children().indexOf(date));
            if (this._moveNativeDate(date, panel._rightBox)) {
                if (date !== this._date) {
                    this._dateDestroyId = date.connect('destroy', () => {
                        this._destroyedNativeControls.add(date);
                        if (this._date === date) {
                            this._date = null;
                            this._dateDestroyId = 0;
                            this._dateParent = null;
                            this._dateIndex = -1;
                        }
                    });
                }
                this._date = date;
                this._dateParent = original;
                this._dateIndex = index;
                changed = true;
            }
        }
        // A late native control changes the width reserved for the tray.
        // Reconcile capacity once, preserving retained app button identity.
        if (changed)
            this._refreshApps();
    }

    setup() {
        if (this._enabled)
            return true;
        const panel = this._panel;
        const box = this._layout?.panelBox;
        if (!box || !panel?._leftBox || !panel?._centerBox ||
            !panel?._rightBox)
            return false;
        try {
            if (!this._shellSettings) {
                try {
                    this._shellSettings = new Gio.Settings({
                        schema_id: 'org.gnome.shell',
                    });
                } catch (error) {
                    // Pinned-app settings are optional. Keep moving the
                    // native panel even on a stripped-down GNOME build.
                    console.warn(
                        '[VLIQ][Taskbar] favorites schema unavailable: ' +
                        error
                    );
                }
            }
            this._originalPanelPosition = box.get_position() ?? [
                box.x ?? 0, box.y ?? 0,
            ];
            this._originalCenterTranslation =
                panel._centerBox.translation_x ?? 0;
            this._enabled = true;
            this._hookNativePanelRelayout();
            // Native panel movement is the essential feature. Optional
            // launcher/app icon rendering must never abort bottom placement.
            this._placePanel();
            try {
                // One center allocation for Start + apps. GNOME centers
                // panelCenter as a UNIT, unlike a far-left Start icon.
                this._centerGroup = new St.BoxLayout({
                    style_class: 'vliq-taskbar-center-group',
                    vertical: false,
                    reactive: false,
                    x_expand: false,
                    y_expand: false,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                panel._centerBox.insert_child_at_index(
                    this._centerGroup, 0);
            } catch (error) {
                console.warn('[VLIQ][Taskbar] center group fallback: ' +
                    error);
                this._centerGroup = null;
            }
            try {
                const icon = new St.Icon({
                    icon_name: 'start-here-symbolic',
                    icon_size: APP_ICON_SIZE,
                    style_class: 'vliq-taskbar-launcher-icon',
                });
                this._start = new St.Button({
                    style_class: 'vliq-taskbar-launcher',
                    accessible_name: 'VLIQ Applications',
                    reactive: true,
                    can_focus: true,
                    track_hover: true,
                    child: icon,
                });
                this._start.connect('clicked', () => {
                    if (Main.overview.visibleTarget)
                        Main.overview.hide();
                    else
                        Main.overview.showApps();
                });
                (this._centerGroup ?? panel._centerBox)
                    .insert_child_at_index(this._start, 0);
            } catch (error) {
                console.warn('[VLIQ][Taskbar] launcher unavailable: ' +
                    error);
                try { this._start?.destroy(); } catch {}
                this._start = null;
            }

            try {
                // Live GNOME WindowActor previews are created only on hover.
                // They are independent of the pinned/running app strip and
                // do not add a second compositor-time paint loop.
                this._previewManager = new BottomTaskbarPreview({
                    layout: this._layout, settings: this._settings,
                });
                this._appStrip = new St.BoxLayout({
                    style_class: 'vliq-taskbar-apps',
                    reactive: false,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                (this._centerGroup ?? panel._centerBox)
                    .insert_child_at_index(
                        this._appStrip, this._start ? 1 : 0);
                this._refreshApps();
                this._setupNotificationBadges();
            } catch (error) {
                console.warn('[VLIQ][Taskbar] app strip unavailable: ' +
                    error);
                try { this._appStrip?.destroy(); } catch {}
                this._appStrip = null;
            }

            for (const [actor, signal, callback] of [
                [panel, 'notify::style-class', () => this._syncRunningDotInk()],
                [this._layout?.uiGroup, 'notify::style-class', () => this._syncRunningDotInk()],
                [this._layout, 'monitors-changed', () => {
                    this._previewManager?.close();
                    // GNOME may rebuild Dock chrome under a different root.
                    this._dockRootCache = new WeakMap();
                    this._placePanel();
                    this._syncCenterAlignment();
                    this._refreshApps();
                }],
                // LayoutManager._updateBoxes() can return panelBox to its
                // built-in top position during monitor/session relayout.
                // Correct after native allocation (not just every 24fps)
                // and avoid one-frame flashing at the top edge.
                [box, 'notify::allocation', () => this._placePanel()],
                [this._display, 'workareas-changed', () => {
                    // Ubuntu Dock can re-register the same root as fixed chrome.
                    this._dockRootCache = new WeakMap();
                    this._previewManager?.close();
                    this._placePanel();
                    this._syncCenterAlignment();
                    this._refreshApps();
                }],
                [this._display, 'in-fullscreen-changed', () =>
                    this._previewManager?.close()],
                [Main.overview, 'showing', () =>
                    this._previewManager?.close()],
                [this._appSystem, 'installed-changed', () => this._refreshApps()],
                [this._appSystem, 'app-state-changed', () => this._refreshApps()],
                [this._settings, 'changed::taskbar-app-order', () => this._refreshApps()],
                [this._shellSettings, 'changed::favorite-apps',
                    () => this._refreshApps()],
                // Existing native indicators should keep their arrow
                // direction immediately when GNOME changes panel boxes.
                [panel._leftBox, 'child-added', () => this._syncMenuArrows()],
                [panel._rightBox, 'child-added', () => this._syncMenuArrows()],
                [panel._centerBox, 'child-added', () => this._syncMenuArrows()],
            ]) {
                try {
                    if (actor?.connect) {
                        const id = actor.connect(signal, callback);
                        if (id)
                            this._signals.push({actor, id});
                    }
                } catch {}
            }

            // The stage callback is cheap: no GObject writes if native
            // monitor/panel/Dock geometry and opacity have not changed.
            try {
                this._stageId = global.stage.connect('before-update', () => {
                    this._placePanel();
                    // Keep the Dock root hidden on the very frame GNOME
                    // tries to reveal it, avoiding an opaque flash/input
                    // hitbox above the VLIQ app icons.
                    this._hideOriginalDock();
                    // Re-reading EVERY statusArea menu on each paint frame
                    // unnecessarily allocated and inspected Shell objects.
                    // Periodic fallback handles indicators added outside
                    // the normal child-added event path.
                    const nowUs = GLib.get_monotonic_time();
                    if (nowUs - this._lastMenuReconcileUs >=
                        MENU_RECONCILE_INTERVAL_US) {
                        this._lastMenuReconcileUs = nowUs;
                        this._syncMenuArrows();
                    }
                });
            } catch (error) {
                console.warn('[VLIQ][Taskbar] stage follow unavailable: ' +
                    error);
            }
            this._placePanel();
            this._syncCenterAlignment();
            this._syncMenuArrows();
            this._lastMenuReconcileUs = GLib.get_monotonic_time();
            this._hideOriginalDock();
            console.log('[VLIQ][Taskbar] BOTTOM_ACTIVE at ' +
                (this._layout.primaryMonitor?.height ?? '?') + 'px monitor');
            return true;
        } catch (error) {
            console.warn('[VLIQ][Taskbar] native setup failed: ' + error);
            this.cleanup();
            return false;
        }
    }

    _placePanel() {
        if (!this._enabled || this._placingPanel)
            return;
        this._placingPanel = true;
        try {
            this._placePanelNow();
        } finally {
            this._placingPanel = false;
        }
    }

    _placePanelNow() {
        const box = this._layout?.panelBox;
        const monitor = this._layout?.primaryMonitor;
        if (!box || !monitor)
            return;
        try {
            this._syncNativeControls();
        } catch (error) {
            // A disposed indicator during replacement must not prevent
            // positioning the native panel and its remaining controls.
            if (!this._nativeControlsWarning) {
                this._nativeControlsWarning = true;
                console.warn('[VLIQ][Taskbar] native controls update: ' +
                    error);
            }
        }
        const h = Number(box.height) > 1 ? box.height :
            (Number(this._panel?.height) > 1 ? this._panel.height : 36);
        const x = monitor.x;
        const y = monitor.y + monitor.height - h;
        if (![x, y, h].every(Number.isFinite))
            return;
        const [currentX, currentY] = box.get_position() ?? [box.x, box.y];
        if (Math.abs(currentX - x) > 0.1 ||
            Math.abs(currentY - y) > 0.1) {
            try {
                box.set_position(x, y);
                // GNOME 50 computes native struts from the transformed
                // panelBox actor during _updateRegions(). Request that
                // calculation only when its position actually changed.
                this._layout?._queueUpdateRegions?.();
            } catch (error) {
                // A compositor migration may temporarily forbid GObject
                // geometry writes; log once and retry at the next frame.
                if (!this._panelMoveWarning) {
                    this._panelMoveWarning = true;
                    console.warn('[VLIQ][Taskbar] panel position update: ' +
                        error);
                }
            }
        }
    }

    _syncCenterAlignment() {
        if (!this._enabled)
            return;
        const box = this._panel?._centerBox;
        const monitor = this._layout?.primaryMonitor;
        if (!box || !monitor)
            return;
        let correction = 0;
        try {
            // GNOME Shell 50 panel.vfunc_allocate centers using
            // sideWidth=(panelWidth-centerWidth+centerOffset)/2 where
            // centerOffset=2*(workarea.x-monitor.x)+workarea.width-
            // monitor.width. When Ubuntu Dock reserves left-hand work
            // area, that moves Start/apps away from the actual monitor
            // midpoint. Cancel only THAT known native offset.
            const area = this._layout?.getWorkAreaForMonitor(
                monitor.index);
            if (area && Number.isFinite(area.x) &&
                Number.isFinite(area.width) &&
                area.width > 0) {
                const centerOffset =
                    2 * (area.x - monitor.x) +
                    area.width - monitor.width;
                correction = -centerOffset / 2;
            }
        } catch {}
        if (!Number.isFinite(correction))
            return;
        const x = this._originalCenterTranslation + correction;
        if (Math.abs((box.translation_x ?? 0) - x) > 0.1)
            box.translation_x = x;
    }

    _syncMenuArrows() {
        if (!this._enabled)
            return;
        // GNOME BoxPointer flips automatically when a menu has no space
        // below; explicitly request BOTTOM to avoid one wrong-direction
        // frame and restore each original side when returning to the top.
        for (const indicator of Object.values(
            this._panel?.statusArea ?? {})) {
            if (this._destroyedNativeControls.has(indicator?.container))
                continue;
            const pointer = indicator?.menu?._boxPointer;
            if (!pointer || this._destroyedNativeControls.has(pointer) ||
                !pointer.updateArrowSide || !pointer.connect)
                continue;
            if (!this._menuSides.has(pointer)) {
                // Panel indicators can replace their popup before leaving statusArea.
                const side = pointer._userArrowSide ?? St.Side.TOP;
                const destroyId = pointer.connect('destroy', () => {
                    this._destroyedNativeControls.add(pointer);
                    this._menuSides.delete(pointer);
                });
                this._menuSides.set(pointer, {side, destroyId});
            }
            if (pointer._userArrowSide !== St.Side.BOTTOM) {
                try { pointer.updateArrowSide(St.Side.BOTTOM); }
                catch (error) {
                    if (!this._arrowWarning) {
                        this._arrowWarning = true;
                        console.warn('[VLIQ][Taskbar] popup arrow update: ' +
                            error);
                    }
                }
            }
        }
    }

    _notificationAppId(value) {
        // GNOME's Gtk/FD notification sources expose either a Shell.App or
        // an appId string depending on the notification provider/revision.
        const raw = typeof value === 'string'
            ? value
            : value?.get_id?.() ?? value?.id ?? null;
        if (typeof raw !== 'string' || !raw.trim())
            return null;
        return raw.replace(/^application:\/\//, '')
            .replace(/\.desktop$/, '');
    }

    _sourceNotificationAppId(source) {
        const app = source?.app ?? source?._app ?? source?.get_app?.() ??
            source?.appId ?? source?.app_id ?? source?._appId ??
            source?.notifications?.[0]?.source?.app ?? null;
        return this._notificationAppId(app);
    }

    _watchNotificationSource(source) {
        if (!source || this._notificationSources.has(source))
            return;
        const entry = {signals: [], notifications: new Map()};
        this._notificationSources.set(source, entry);
        const connect = (target, name, callback, list = entry.signals) => {
            try {
                const id = target?.connect?.(name, callback);
                if (id)
                    list.push({target, id});
            } catch {}
        };
        const unwatchNotification = notification => {
            const signals = entry.notifications.get(notification);
            if (!signals)
                return;
            entry.notifications.delete(notification);
            for (const {target, id} of signals)
                safeDisconnect(target, id);
        };
        const pruneNotifications = () => {
            // Some providers report only count-updated after clearing a
            // notification; never retain a destroyed GObject until its
            // entire MessageTray source is removed.
            const live = new Set(source.notifications ?? []);
            for (const notification of entry.notifications.keys()) {
                if (!live.has(notification))
                    unwatchNotification(notification);
            }
        };
        const watchNotification = notification => {
            if (!notification || entry.notifications.has(notification))
                return;
            const list = [];
            entry.notifications.set(notification, list);
            connect(notification, 'destroy', () => {
                unwatchNotification(notification);
                this._refreshNotificationBadges();
            }, list);
        };
        connect(source, 'notification-added', (_source, notification) => {
            watchNotification(notification);
            this._refreshNotificationBadges();
        });
        connect(source, 'notify::count', () => {
            pruneNotifications();
            this._refreshNotificationBadges();
        });
        connect(source, 'count-updated', () => {
            pruneNotifications();
            this._refreshNotificationBadges();
        });
        connect(source, 'notification-removed', (_source, notification) => {
            if (notification)
                unwatchNotification(notification);
            else
                pruneNotifications();
            this._refreshNotificationBadges();
        });
        for (const notification of source.notifications ?? [])
            watchNotification(notification);
    }

    _unwatchNotificationSource(source) {
        const entry = this._notificationSources.get(source);
        if (!entry)
            return;
        this._notificationSources.delete(source);
        for (const {target, id} of entry.signals)
            safeDisconnect(target, id);
        for (const list of entry.notifications.values())
            for (const {target, id} of list)
                safeDisconnect(target, id);
        entry.notifications.clear();
    }

    _setupNotificationBadges() {
        const tray = Main.messageTray;
        if (!tray || this._notificationTray === tray)
            return;
        this._notificationTray = tray;
        for (const [signal, handler] of [
            ['source-added', (_tray, source) => {
                this._watchNotificationSource(source);
                this._refreshNotificationBadges();
            }],
            ['source-removed', (_tray, source) => {
                this._unwatchNotificationSource(source);
                this._refreshNotificationBadges();
            }],
        ]) {
            try {
                const id = tray.connect(signal, handler);
                if (id)
                    this._notificationTraySignals.push({actor: tray, id});
            } catch {}
        }
        try {
            for (const source of tray.getSources() ?? [])
                this._watchNotificationSource(source);
        } catch {}
        this._refreshNotificationBadges();
    }

    _notificationCountsByApp() {
        // One MessageTray walk for all taskbar icons. Previously every
        // icon independently rescanned every source and its notifications,
        // multiplying work on busy desks (up to 11 app slots).
        const counts = new Map();
        for (const source of this._notificationSources.keys()) {
            const id = this._sourceNotificationAppId(source);
            if (!id)
                continue;
            let count = 0;
            // These are uncleared notifications, never open-window counts.
            for (const notification of source.notifications ?? []) {
                if (notification && notification.resident !== true)
                    count++;
            }
            if (count > 0)
                counts.set(id, (counts.get(id) ?? 0) + count);
        }
        return counts;
    }

    _refreshNotificationBadges() {
        if (!this._enabled || this._appItems.size === 0)
            return;
        const counts = this._notificationCountsByApp();
        for (const item of this._appItems.values()) {
            const badge = item.badge;
            if (!badge)
                continue;
            const count = counts.get(this._notificationAppId(item.app)) ?? 0;
            if (!count) {
                if (badge.visible)
                    badge.hide();
                continue;
            }
            const label = count > 99 ? '99+' : String(count);
            // Keep every notification count circular, including 10+ and 99+.
            // Anchor the badge's CENTER near the icon's top-right corner,
            // rather than letting a padded label cover the icon's middle.
            const diameter = label.length === 1 ? 16 :
                label.length === 2 ? 21 : 26;
            const offset = Math.floor(diameter / 2) - 2;
            if (badge.width !== diameter)
                badge.width = diameter;
            if (badge.height !== diameter)
                badge.height = diameter;
            if (badge.translation_x !== offset)
                badge.translation_x = offset;
            if (badge.translation_y !== -offset)
                badge.translation_y = -offset;
            if (badge.text !== label)
                badge.text = label;
            if (!badge.visible)
                badge.show();
        }
    }

    _cleanupNotificationBadges() {
        for (const {actor, id} of this._notificationTraySignals)
            safeDisconnect(actor, id);
        this._notificationTraySignals = [];
        for (const source of [...this._notificationSources.keys()])
            this._unwatchNotificationSource(source);
        this._notificationTray = null;
    }

    _readRunningDotInk() {
        const panel = this._panel;
        const host = this._layout?.uiGroup ?? Main.uiGroup;
        if (host?.has_style_class_name?.('vliq-global-milky'))
            return '#32343b';
        if (host?.has_style_class_name?.('vliq-native-css'))
            return host.has_style_class_name('vliq-native-css-dark')
                ? '#F9F6F2' : '#32343b';
        if (panel?.has_style_class_name('vliq-system-dark-taskbar'))
            return '#F9F6F2';
        if (panel?.has_style_class_name('vliq-status-ink-dark'))
            return '#32343b';
        return '#F9F6F2';
    }

    _syncRunningDotInk() {
        if (!this._enabled)
            return;
        const ink = this._readRunningDotInk();
        if (this._runningDotInk === ink)
            return;
        this._runningDotInk = ink;
        for (const item of this._appItems.values())
            this._paintRunningDot(item.dot, ink);
        console.log('[VLIQ][TaskbarDot] ink=' + ink +
            ' count=' + this._appItems.size);
    }

    _paintRunningDot(dot, ink = this._readRunningDotInk()) {
        const style = 'background-color: ' + ink + ';';
        if (dot.get_style?.() !== style)
            dot.set_style(style);
    }

    _moveApp(source, targetId) {
        if (!this._enabled || !this._settings || source?.taskbar !== this || this._cancelledDrop)
            return false;
        const ids = this._appStrip.get_children().map(button => button._delegate.id);
        const from = ids.indexOf(source.id);
        const to = ids.indexOf(targetId);
        if (from < 0 || to < 0 || from === to)
            return false;
        ids.splice(from, 1);
        ids.splice(to, 0, source.id);

        // Keep slots for closed apps without pinning them in GNOME Favorites.
        const saved = this._settings.get_strv('taskbar-app-order');
        const visible = new Set(ids);
        const order = [...new Set([...saved, ...ids])];
        let next = 0;
        return this._settings.set_strv('taskbar-app-order',
            order.map(id => visible.has(id) ? ids[next++] : id));
    }

    _makeAppDraggable(item, icon) {
        const {button} = item;
        const id = item.app.get_id();
        const delegate = {
            taskbar: this,
            id,
            getDragActor: () => {
                item.dragIcon = item.app.create_icon_texture(APP_ICON_SIZE);
                return item.dragIcon;
            },
            getDragActorSource: () => icon,
            handleDragOver: source => source?.taskbar === this && source.id !== id
                ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.NO_DROP,
            acceptDrop: source => this._moveApp(source, id),
        };
        button._delegate = delegate;
        const draggable = DND.makeDraggable(button);
        draggable.connect('drag-begin', () => {
            this._previewManager?.close();
            this._draggingItem = item;
            button.opacity = 100;
        });
        // Escape can precede button release while GNOME animates snap-back.
        draggable.connect('drag-cancelled', () => {
            // Stop GNOME 50 from starting a second snap-back on that release.
            if (this._draggingItem !== item || this._cancelledDrop)
                return;
            this._cancelledDrop = {
                dragDrop: event => event.dropActor === item.dragIcon
                    ? DND.DragDropResult.FAILURE : DND.DragDropResult.CONTINUE,
            };
            DND.addDragMonitor(this._cancelledDrop);
        });
        draggable.connect('drag-end', () => {
            item.dragIcon = null;
            if (this._draggingItem === item)
                this._clearAppDrag();
            if (this._appItems.get(id) === item)
                button.opacity = 255;
        });
    }

    _clearAppDrag() {
        this._draggingItem = null;
        if (this._cancelledDrop) {
            DND.removeDragMonitor(this._cancelledDrop);
            this._cancelledDrop = null;
        }
    }

    _refreshApps() {
        if (!this._enabled || !this._appStrip)
            return;
        const favoriteIds = this._shellSettings?.get_strv('favorite-apps') ?? [];
        const running = this._appSystem?.get_running() ?? [];
        // GNOME centers panelCenter using its NATURAL width. Measure the
        // real right side including the relocated Date/Quick Settings, not
        // a guessed 320px budget which caused icon/tray overlap.
        const monitorWidth = this._layout?.primaryMonitor?.width ?? 1280;
        const naturalWidth = actor => {
            const [, natural] = actor?.get_preferred_width(-1) ?? [];
            if (Number.isFinite(natural) && natural >= 0)
                return natural;
            return Math.max(0, actor?.width ?? 0);
        };
        const sideWidth = Math.max(
            naturalWidth(this._panel?._leftBox),
            naturalWidth(this._panel?._rightBox)
        );
        const centerBudget = Math.max(0,
            monitorWidth - sideWidth * 2 - 36);
        const startWidth = this._start ? 46 : 0;
        const maxApps = Math.max(0, Math.min(MAX_TASKBAR_APPS,
            Math.floor((centerBudget - startWidth) / 44)));
        const ordered = [];
        const seen = new Set();
        const add = app => {
            if (!app || ordered.length >= maxApps)
                return;
            const id = app.get_id();
            if (!id || seen.has(id))
                return;
            seen.add(id);
            ordered.push(app);
        };
        // Reserve room for currently running (not pinned) apps even when
        // the user has more favorites than the available icon slots.
        const favoriteSet = new Set(favoriteIds);
        const unpinnedRunning = running.filter(app =>
            app?.get_id() && !favoriteSet.has(app.get_id()));
        const reserved = Math.min(3, unpinnedRunning.length,
            Math.max(0, maxApps - 2));
        const favoriteBudget = maxApps - reserved;
        for (const id of favoriteIds) {
            if (ordered.length >= favoriteBudget)
                break;
            add(this._appSystem?.lookup_app(id));
        }
        for (const app of running)
            add(app);

        const saved = this._settings?.get_strv('taskbar-app-order') ?? [];
        if (saved.length) {
            const ranks = new Map(saved.map((id, index) => [id, index]));
            ordered.sort((a, b) => (ranks.get(a.get_id()) ?? saved.length) -
                (ranks.get(b.get_id()) ?? saved.length));
        }

        // Reconcile by stable desktop-file ID rather than rebuilding the
        // complete strip whenever a Shell.App switches RUNNING/STOPPED.
        // GNOME emits app-state-changed during click/activate/minimize; a
        // destroy-and-create pass drops hover, pointer grab, focus and paint
        // state, causing the app icon and its dot to visibly flicker.
        const nextKey = ordered.map(app => app.get_id()).join('|');
        const desiredIds = new Set(ordered.map(app => app.get_id()));
        const orderChanged = nextKey !== this._appKey;

        for (const [id, item] of this._appItems) {
            if (desiredIds.has(id))
                continue;
            this._previewManager?.closeForItem(item);
            item.button.destroy();
            this._appItems.delete(id);
        }

        for (let index = 0; index < ordered.length; index++) {
            const app = ordered[index];
            const id = app.get_id();
            let item = this._appItems.get(id);
            if (!item) {
                const content = new St.BoxLayout({
                    style_class: 'vliq-taskbar-app-content',
                    vertical: true,
                    x_align: Clutter.ActorAlign.CENTER,
                });
                const icon = app.create_icon_texture(APP_ICON_SIZE) ??
                    new St.Icon({icon_name: 'application-x-executable-symbolic',
                        icon_size: APP_ICON_SIZE});
                // Overlay the native unread/task-completion count ON the
                // icon. It does not occupy a taskbar slot or shift the 5px
                // white running dot beneath the icon.
                const iconHolder = new St.Widget({
                    style_class: 'vliq-taskbar-icon-holder',
                    layout_manager: new Clutter.BinLayout(),
                    reactive: false,
                    width: APP_ICON_SIZE,
                    height: APP_ICON_SIZE,
                    clip_to_allocation: false,
                });
                iconHolder.add_child(icon);
                const badge = new St.Label({
                    style_class: 'vliq-taskbar-notification-badge',
                    text: '',
                    x_align: Clutter.ActorAlign.END,
                    y_align: Clutter.ActorAlign.START,
                    width: 16,
                    height: 16,
                    translation_x: 6,
                    translation_y: -6,
                    reactive: false,
                });
                badge.hide();
                iconHolder.add_child(badge);
                content.add_child(iconHolder);
                const dot = new St.Widget({
                    style_class: 'vliq-taskbar-running-dot',
                    reactive: false,
                    width: 5,
                    height: 5,
                    x_align: Clutter.ActorAlign.CENTER,
                });
                this._paintRunningDot(dot);
                content.add_child(dot);
                const button = new St.Button({
                    style_class: 'vliq-taskbar-app-button',
                    accessible_name: app.get_name() ?? id,
                    child: content,
                    can_focus: true,
                    reactive: true,
                    track_hover: true,
                });
                item = {app, button, dot, badge};
                this._makeAppDraggable(item, icon);
                // Resolve the current Shell.App when clicked. The shell can
                // refresh AppSystem references while an actor remains stable.
                button.connect('clicked', () => {
                    this._previewManager?.close();
                    this._activateApp(item.app);
                });
                button.connect('notify::hover', () => {
                    if (!this._draggingItem)
                        this._previewManager?.onButtonHover(item, button.get_hover());
                });
                this._appItems.set(id, item);
                this._appStrip.insert_child_at_index(button, index);
            } else {
                item.app = app;
                // Reorder existing actors in-place, without reparenting or
                // destroying them; GNOME 50 exposes set_child_at_index().
                if (orderChanged &&
                    this._appStrip.get_children()[index] !== item.button)
                    this._appStrip.set_child_at_index(item.button, index);
            }

            const runningApp = app.get_windows().length > 0;
            const opacity = runningApp ? 255 : 0;
            if (item.dot.opacity !== opacity)
                item.dot.opacity = opacity;
        }
        this._appKey = nextKey;
        this._syncRunningDotInk();
        // Notification changes never rebuild any icon or touch running dots.
        this._refreshNotificationBadges();
    }

    _activateApp(app) {
        if (!app)
            return;
        try {
            const windows = (app.get_windows() ?? []).filter(window =>
                window && typeof window === 'object' &&
                (typeof window.activate === 'function' ||
                 typeof Main.activateWindow === 'function')
            );
            if (windows.length) {
                const focused = windows.find(window =>
                    window.has_focus() === true);
                const latest = windows.slice().sort((a, b) =>
                    (b.get_user_time() ?? 0) -
                    (a.get_user_time() ?? 0)
                )[0];
                const window = focused ?? latest;
                // Windows 11 behavior: second click minimizes a focused
                // app; first click restores/raises it on its workspace.
                if (focused && typeof window.minimize === 'function') {
                    window.minimize();
                    return;
                }
                if (window.minimized)
                    window.unminimize();
                if (typeof Main.activateWindow === 'function') {
                    Main.activateWindow(window);
                    return;
                }
                if (typeof app.activate_window === 'function') {
                    app.activate_window(window,
                        global.get_current_time() ?? 0);
                    return;
                }
                if (typeof window.activate === 'function') {
                    window.activate(global.get_current_time() ?? 0);
                    return;
                }
            }
            if (typeof app.activate === 'function') {
                app.activate();
                return;
            }
            console.warn('[VLIQ][Taskbar] no launch method for ' +
                (app.get_id() ?? 'unknown app'));
        } catch (error) {
            console.warn('[VLIQ][Taskbar] application click: ' + error);
            try { app.activate(); } catch (fallbackError) {
                console.warn('[VLIQ][Taskbar] launch fallback: ' +
                    fallbackError);
            }
        }
    }

    _findNativeDockRoot(container) {
        const host = this._layout?.uiGroup;
        if (!host || !container)
            return null;

        // Cache the root for a stable Dock icon container. This method is
        // called from before-update, and repeatedly climbing GNOME's actor
        // hierarchy/performing descendant checks every frame is unnecessary.
        // Invalidate if the container or top-level chrome parent changes.
        const directParent = container.get_parent() ?? null;
        const cached = this._dockRootCache.get(container);
        if (cached &&
            cached.parent === directParent &&
            cached.root.get_parent() === host &&
            cached.root.contains(container))
            return cached.root;
        this._dockRootCache.delete(container);

        // Ubuntu Dock's #dashtodockDashContainer contains the icons, but
        // its black .dash-background is a SIBLING in the native Dock root.
        // Hiding only the icon container leaves the sibling painted above
        // the VLIQ Start/app buttons (and can intercept their hover input).
        let root = container;
        let depth = 0;
        while (root && root.get_parent() !== host && depth++ < 12)
            root = root.get_parent() ?? null;

        // A temporary Shell/Overview parent can contain windows as well as
        // the Dock. Only Dash-to-Dock's own chrome actor can be concealed.
        if (root?.get_name() !== 'dashtodockContainer' ||
            root.get_parent() !== host)
            return null;
        const panelBox = this._layout?.panelBox;
        if (root === panelBox || root === this._panel ||
            root.contains(panelBox) || root.contains(this._panel))
            return null;
        // GNOME 50 reserves fixed chrome even when the actor is hidden.
        // Only the bottom panel should determine maximized window bounds.
        const chrome = this._layout._trackedActors?.find(item => item.actor === root);
        if (chrome?.affectsStruts) {
            this._suppressedDockStruts.add(chrome);
            chrome.affectsStruts = false;
            this._layout._queueUpdateRegions();
        }
        this._dockRootCache.set(container, {
            parent: directParent,
            root,
        });
        return root;
    }

    _concealDockActor(actor) {
        if (!actor || actor === this._panel ||
            actor === this._layout?.panelBox ||
            actor === this._layout?.uiGroup ||
            this._dockConcealingActors.has(actor))
            return;

        if (this._dockPaint.has(actor) &&
            this._dockVisibilityWatchers.has(actor) &&
            actor.visible === false && actor.opacity === 0 &&
            actor.reactive === false)
            return;

        this._dockConcealingActors.add(actor);
        try {
            // Capture the original state once, before any VLIQ writes.
            // The native Dock may call show() during app focus/hover *after*
            // our before-update callback has run. Observe the change and
            // hide the old layer synchronously in the same signal turn,
            // instead of permitting one frame of duplicate Dock paint.
            if (!this._dockPaint.has(actor)) {
                this._dockPaint.set(actor, {
                    opacity: actor.opacity,
                    reactive: actor.reactive,
                    visible: actor.visible,
                });
            }
            if (!this._dockVisibilityWatchers.has(actor)) {
                const ids = [];
                for (const signal of ['notify::visible', 'notify::opacity', 'notify::reactive']) {
                    try {
                        const id = actor.connect(signal, () => {
                            if (this._enabled &&
                                (actor.visible !== false ||
                                 actor.opacity !== 0 || actor.reactive !== false))
                                this._concealDockActor(actor);
                        });
                        if (id)
                            ids.push(id);
                    } catch {}
                }
                // Native Ubuntu Dock can recreate its chrome when settings,
                // monitors or extensions change. Do not retain disposed
                // actors in these otherwise long-lived tracking Maps.
                try {
                    const id = actor.connect('destroy', () => {
                        this._dockPaint.delete(actor);
                        this._dockVisibilityWatchers.delete(actor);
                        this._dockConcealingActors.delete(actor);
                    });
                    if (id)
                        ids.push(id);
                } catch {}
                this._dockVisibilityWatchers.set(actor, ids);
            }
            if (actor.visible !== false)
                actor.hide();
            if (actor.opacity !== 0)
                actor.opacity = 0;
            if (actor.reactive !== false)
                actor.reactive = false;
        } finally {
            this._dockConcealingActors.delete(actor);
        }
    }

    _hideOriginalDock() {
        if (!this._enabled)
            return;
        let entries = [];
        try { entries = this._getDockEntries?.() ?? []; } catch {}
        for (const entry of entries) {
            const container = entry?.container;
            if (!container)
                continue;
            try {
                // Hide the COMPLETE native Dock chrome subtree, including
                // Dash-to-Dock's sibling background and input surfaces.
                // Keep the original GNOME panelBox and its menus untouched.
                const root = this._findNativeDockRoot(container);
                if (root)
                    this._concealDockActor(root);
                this._concealDockActor(container);

                // Defense-in-depth for late background reparenting and
                // installations where Dock root lookup is unavailable.
                const background = entry?.panelBackgroundActor;
                if (background)
                    this._concealDockActor(background);

                const glass = entry?.manager?.bgActor;
                if (glass)
                    this._concealDockActor(glass);

                // Panel Mode glass has a separate stage-level surface.
                entry?.panelLiquidSurface?.hide();
            } catch (error) {
                if (!this._dockWarning) {
                    this._dockWarning = true;
                    console.warn('[VLIQ][Taskbar] Dock concealment: ' +
                        error);
                }
            }
        }
    }

    cleanup() {
        this._enabled = false;
        try { this._cleanupNotificationBadges(); } catch {}
        this._unhookNativePanelRelayout();
        if (this._stageId) {
            global.stage.disconnect(this._stageId);
            this._stageId = 0;
        }
        for (const {actor, id} of this._signals)
            safeDisconnect(actor, id);
        this._signals = [];
        for (const [pointer, {side, destroyId}] of this._menuSides) {
            pointer.disconnect(destroyId);
            try {
                if (pointer._userArrowSide === St.Side.BOTTOM)
                    pointer.updateArrowSide(side);
            } catch (error) {
                console.warn('[VLIQ][Taskbar] popup arrow restore: ' + error);
            }
        }
        this._menuSides.clear();

        try { this._previewManager?.destroy(); } catch {}
        this._previewManager = null;
        try { this._start?.destroy(); } catch {}
        try { this._appStrip?.destroy(); } catch {}
        this._clearAppDrag();
        this._appItems.clear();
        this._runningDotInk = null;
        try { this._centerGroup?.destroy(); } catch {}
        this._start = null;
        this._appStrip = null;
        this._centerGroup = null;
        try {
            if (this._date && this._date.get_parent() === this._panel?._rightBox)
                this._moveNativeDate(this._date, this._panel?._centerBox ?? this._dateParent,
                    this._dateIndex);
        } catch {}
        safeDisconnect(this._date, this._dateDestroyId);
        this._dateDestroyId = 0;
        this._date = null;
        this._dateParent = null;
        this._dateIndex = -1;
        if (this._activity) {
            // Restore original GNOME visibility when leaving Bottom mode.
            if (this._activityWasVisible)
                this._activity.show();
            else
                this._activity.hide();
        }
        safeDisconnect(this._activity, this._activityDestroyId);
        this._activityDestroyId = 0;
        this._activity = null;

        // Disconnect synchronous anti-flicker guards BEFORE restoration.
        // Otherwise showing the original Dock would immediately hide it.
        for (const [actor, ids] of this._dockVisibilityWatchers) {
            for (const id of ids)
                safeDisconnect(actor, id);
        }
        this._dockVisibilityWatchers.clear();
        this._dockConcealingActors.clear();
        for (const [actor, old] of this._dockPaint) {
            try {
                if (actor.opacity === 0)
                    actor.opacity = old.opacity;
                if (actor.reactive === false)
                    actor.reactive = old.reactive;
                if (old.visible !== false && actor.visible === false)
                    actor.show();
            } catch {}
        }
        this._dockPaint.clear();
        // Restore only registrations we changed that still belong to Shell.
        for (const chrome of this._layout?._trackedActors ?? []) {
            if (this._suppressedDockStruts.delete(chrome)) {
                chrome.affectsStruts = true;
                this._layout._queueUpdateRegions();
            }
        }
        this._dockRootCache = new WeakMap();
        this._lastMenuReconcileUs = 0;
        this._enabled = false;
        const box = this._layout?.panelBox;
        const monitor = this._layout?.primaryMonitor;
        if (box && monitor) {
            // Match native GNOME LayoutManager._updateBoxes, including a
            // monitor replacement while bottom taskbar mode was active.
            try { box.set_position(monitor.x, monitor.y); } catch {}
        } else if (box && this._originalPanelPosition) {
            try { box.set_position(...this._originalPanelPosition); } catch {}
        }
        // Undo the native panel's temporary Windows 11 centering
        // correction, including custom offsets owned by other extensions.
        if (this._panel?._centerBox)
            this._panel._centerBox.translation_x =
                this._originalCenterTranslation;
        this._originalCenterTranslation = 0;
        this._appKey = '';
        this._originalPanelPosition = null;
        if (this._ownsShellSettings)
            this._shellSettings = null;
    }
}
