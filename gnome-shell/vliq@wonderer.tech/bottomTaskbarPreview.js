// Native GNOME Shell 50 Bottom Taskbar window previews.
// Live Meta.WindowActor thumbnails, NOT screenshots or a second Dock.
// Only builds actors after a sustained hover; no permanent frame callback.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const HOVER_DELAY_MS = 260;
const LEAVE_GRACE_MS = 260;
const TILE_WIDTH = 216;
const THUMB_WIDTH = 192;
const THUMB_HEIGHT = 112;
const MAX_WINDOWS = 4;
const GAP = 8;

function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
}

export class BottomTaskbarPreview {
    constructor({layout = Main.layoutManager,
        stage = global.stage, settings = null, activateWindow = null} = {}) {
        this._layout = layout;
        this._stage = stage;
        this._settings = settings;
        this._activateWindow = activateWindow ?? (window => {
            if (window.minimized)
                window.unminimize();
            if (typeof Main.activateWindow === 'function')
                Main.activateWindow(window);
            else
                window.activate(global.get_current_time() ?? 0);
        });
        this._enabled = true;
        this._showTimer = 0;
        this._hideTimer = 0;
        this._popup = null;
        this._popupAddedAsChrome = false;
        this._popupSignals = [];
        this._positionTimer = 0;
        this._previewItem = null;
        this._hoverItem = null;
    }

    _clearTimer(name) {
        const id = this[name];
        this[name] = 0;
        if (id) {
            GLib.source_remove(id);
        }
    }

    _schedule(callback, delayMs, name) {
        this._clearTimer(name);
        if (!this._enabled)
            return;
        const id = this[name] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            if (!this._enabled || this[name] !== id)
                return GLib.SOURCE_REMOVE;
            this[name] = 0;
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    onButtonHover(item, hovering) {
        if (!this._enabled || !item)
            return;
        if (!hovering) {
            // Ignore delayed leave events from a different icon.
            if (this._hoverItem && this._hoverItem !== item)
                return;
            if (!this._hoverItem && this._previewItem !== item)
                return;
            this._hoverItem = null;
            this._clearTimer('_showTimer');
            this._scheduleHide();
            return;
        }

        this._hoverItem = item;
        this._clearTimer('_hideTimer');
        this._clearTimer('_showTimer');
        if (this._popup && this._previewItem === item)
            return;
        this._schedule(() => {
            if (this._enabled && this._hoverItem === item &&
                item.button?.get_parent() && item.button?.visible !== false)
                this._open(item);
        }, HOVER_DELAY_MS, '_showTimer');
    }

    _scheduleHide() {
        if (!this._popup)
            return;
        this._schedule(() => {
            if (!this._hoverItem && !this._popup?.hover)
                this.close();
        }, LEAVE_GRACE_MS, '_hideTimer');
    }

    _getWindows(item) {
        const windows = item.app?.get_windows() ?? [];
        return windows.filter(window => {
            try {
                return window &&
                    typeof window.get_compositor_private === 'function' &&
                    window.get_compositor_private() !== null;
            } catch {
                // Window may close while GNOME is emitting hover; skip the
                // stale Meta.Window rather than aborting every preview.
                return false;
            }
        });
    }

    _thumbnail(window) {
        const source = window.get_compositor_private();
        if (!source)
            throw new Error('window compositor actor is unavailable');
        const rect = window.get_frame_rect() ?? null;
        const sourceWidth = Math.max(1,
            rect?.width ?? source.width ?? THUMB_WIDTH);
        const sourceHeight = Math.max(1,
            rect?.height ?? source.height ?? THUMB_HEIGHT);
        const scale = Math.min(1,
            this._thumbWidth / sourceWidth, this._thumbHeight / sourceHeight);

        const clone = new Clutter.Clone({
            source,
            width: Math.max(1, Math.round(sourceWidth * scale)),
            height: Math.max(1, Math.round(sourceHeight * scale)),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const frame = new St.Widget({
            style_class: 'vliq-taskbar-preview-thumbnail',
            layout_manager: new Clutter.BinLayout(),
            width: this._thumbWidth,
            height: this._thumbHeight,
        });
        frame.add_child(clone);
        return frame;
    }

    _tile(window, item) {
        const content = new St.BoxLayout({
            vertical: true,
            style_class: 'vliq-taskbar-preview-content',
        });
        content.add_child(this._thumbnail(window));

        const title = new St.Label({
            text: window.get_title() || item.app?.get_name() || 'Window',
            style_class: 'vliq-taskbar-preview-title',
            x_expand: true,
            width: this._tileWidth - 32,
        });
        if (title.clutter_text)
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        content.add_child(title);

        // Focus and close must be sibling hit targets. Nesting the close
        // St.Button inside the activate St.Button lets parent click
        // handlers race with close on some GNOME Shell input paths.
        const activate = new St.Button({
            style_class: 'vliq-taskbar-preview-activate',
            child: content,
            width: this._tileWidth - 14,
            reactive: true, can_focus: true, track_hover: true,
            accessible_name: window.get_title() || 'Activate window',
        });
        activate.connect('clicked', () => {
            this.close();
            try { this._activateWindow(window); }
            catch (error) {
                console.warn('[VLIQ][TaskbarPreview] focus: ' + error);
            }
        });
        const tile = new St.Widget({
            style_class: 'vliq-taskbar-preview-tile',
            layout_manager: new Clutter.BinLayout(),
            width: this._tileWidth,
            reactive: true, track_hover: true,
        });
        tile.add_child(activate);
        if (typeof window.delete === 'function') {
            const close = new St.Button({
                style_class: 'vliq-taskbar-preview-close',
                child: new St.Icon({
                    icon_name: 'window-close-symbolic', icon_size: 14,
                }),
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.START,
                reactive: true, can_focus: true, track_hover: true,
                accessible_name: 'Close window',
            });
            close.connect('clicked', () => {
                this.close();
                try { window.delete(global.get_current_time() ?? 0); }
                catch (error) {
                    console.warn('[VLIQ][TaskbarPreview] close: ' + error);
                }
            });
            tile.add_child(close);
        }
        return tile;
    }

    _open(item) {
        if (!this._enabled || !item?.button)
            return;
        const windows = this._getWindows(item);
        // A non-running pinned app receives a lightweight name tooltip;
        // actual running windows get live native compositor thumbnails.
        const monitor = this._monitorForItem(item);
        if (!monitor)
            return;
        const scale = Math.min((this._settings?.get_int('app-preview-size') ?? 100) / 100,
            (monitor.width - GAP * 4) / TILE_WIDTH);
        this._thumbWidth = Math.max(1, Math.round(THUMB_WIDTH * scale));
        this._thumbHeight = Math.max(1, Math.round(THUMB_HEIGHT * scale));
        this._tileWidth = this._thumbWidth + TILE_WIDTH - THUMB_WIDTH;
        const fit = Math.max(1, Math.floor(
            (monitor.width - GAP * 3) / (this._tileWidth + GAP)));
        const shown = windows.slice(0, Math.min(MAX_WINDOWS, fit));

        this._hidePopup();
        const popup = new St.BoxLayout({
            style_class: 'vliq-taskbar-window-previews',
            reactive: true,
            track_hover: true,
            x_expand: false,
            visible: false,
        });

        // Own and parent the empty hidden widget BEFORE constructing its
        // content. St can resolve the theme while children are inserted.
        // Never build the styled root as a detached, visible actor.
        this._popup = popup;
        this._previewItem = item;
        this._popupSignals = [];
        try {
            if (typeof this._layout?.addTopChrome === 'function') {
                this._popupAddedAsChrome = true;
                this._layout.addTopChrome(popup, {
                    affectsStruts: false, trackFullscreen: false,
                });
            } else {
                this._popupAddedAsChrome = false;
                this._layout?.uiGroup?.add_child(popup);
            }
            if (!this._popupOnStage(popup))
                throw Error('preview chrome is not attached to the stage');

            let displayed = 0;
            for (const window of shown) {
                try {
                    popup.add_child(this._tile(window, item));
                    displayed++;
                } catch {
                    // A window can disappear during thumbnail creation.
                }
            }
            if (displayed === 0) {
                popup.add_child(new St.Label({
                    style_class: 'vliq-taskbar-preview-empty',
                    text: item.app?.get_name() ?? 'Application',
                }));
            }
            if (windows.length > shown.length) {
                popup.add_child(new St.Label({
                    text: '+' + (windows.length - shown.length),
                    style_class: 'vliq-taskbar-preview-extra',
                }));
            }

            const connect = (signal, callback) => {
                const id = popup.connect(signal, callback);
                this._popupSignals.push(id);
            };
            connect('notify::hover', () => {
                if (!this._enabled || this._popup !== popup)
                    return;
                if (popup.hover)
                    this._clearTimer('_hideTimer');
                else if (!this._hoverItem)
                    this._scheduleHide();
            });
            connect('notify::mapped', () => {
                if (this._popup === popup && popup.mapped)
                    this._queuePosition(popup, item);
            });
            // Reposition OUTSIDE the native allocation emission, which
            // must not recursively measure or queue another allocation.
            connect('notify::allocation', () => {
                this._queuePosition(popup, item);
            });
            this._placePopup(popup, item);
            popup.show();
        } catch (error) {
            this._hidePopup();
            console.warn('[VLIQ][TaskbarPreview] attach failed: ' + error);
        }
    }

    _popupOnStage(popup) {
        try {
            return this._popup === popup && Boolean(popup.get_parent()) &&
                (typeof popup.get_stage !== 'function' ||
                    popup.get_stage() === this._stage);
        } catch {
            return false;
        }
    }

    _queuePosition(popup, item) {
        if (!this._enabled || !this._popupOnStage(popup) ||
            this._positionTimer)
            return;
        const id = this._positionTimer = GLib.idle_add(
            GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this._positionTimer !== id)
                    return GLib.SOURCE_REMOVE;
                this._positionTimer = 0;
                if (this._enabled && this._popupOnStage(popup))
                    this._placePopup(popup, item);
                return GLib.SOURCE_REMOVE;
            });
    }

    _monitorForItem(item) {
        const [x, y] = item?.button?.get_transformed_position() ?? [NaN, NaN];
        const [w, h] = item?.button?.get_transformed_size() ??
            [item?.button?.width ?? 0, item?.button?.height ?? 0];
        const cx = x + w / 2, cy = y + h / 2;
        return (this._layout?.monitors ?? []).find(m =>
            cx >= m.x && cx < m.x + m.width &&
            cy >= m.y && cy < m.y + m.height
        ) ?? this._layout?.primaryMonitor ?? null;
    }

    _placePopup(popup, item) {
        // St preferred-size queries require a widget attached to a stage.
        // Allocation signals can also arrive during removal of old chrome.
        if (!this._popupOnStage(popup))
            return;
        const monitor = this._monitorForItem(item);
        const panelBox = this._layout?.panelBox;
        const host = this._layout?.uiGroup;
        if (!monitor || !host)
            return;

        const [buttonX, buttonY] = item.button.get_transformed_position() ??
            [monitor.x, monitor.y];
        const [buttonW, buttonH] = item.button.get_transformed_size() ??
            [item.button.width ?? 36, item.button.height ?? 36];
        const [, panelY] = panelBox?.get_transformed_position() ??
            [0, monitor.y + monitor.height - 44];
        const [hostX, hostY] = host.get_transformed_position() ?? [0, 0];

        const [, naturalWidth] = popup.get_preferred_width(-1) ?? [];
        const [, naturalHeight] = popup.get_preferred_height(-1) ?? [];
        const width = Number.isFinite(naturalWidth) && naturalWidth > 0
            ? naturalWidth : Math.max(this._tileWidth,
                popup.get_children().length * (this._tileWidth + GAP));
        const height = Number.isFinite(naturalHeight) && naturalHeight > 0
            ? naturalHeight : 174;
        const centerX = buttonX + buttonW / 2;
        const centerY = buttonY + buttonH / 2;
        const right = monitor.x + monitor.width;
        const bottom = monitor.y + monitor.height;
        const boundsX = Math.max(monitor.x + GAP, right - width - GAP);
        const boundsY = Math.max(monitor.y + GAP, bottom - height - GAP);
        const side = item.side ?? null;
        const placements = {
            top: [centerX - width / 2, buttonY - height - GAP],
            bottom: [centerX - width / 2, buttonY + buttonH + GAP],
            left: [buttonX - width - GAP, centerY - height / 2],
            right: [buttonX + buttonW + GAP, centerY - height / 2],
        };
        const preferred = side ??
            ((centerY < monitor.y + monitor.height / 2)
                ? 'bottom' : 'top');
        const order = preferred === 'left' || preferred === 'right'
            ? [preferred, preferred === 'left' ? 'right' : 'left',
                'top', 'bottom']
            : [preferred, preferred === 'top' ? 'bottom' : 'top',
                'right', 'left'];
        let target = placements[preferred];
        for (const candidate of order) {
            const [px, py] = placements[candidate];
            if (px >= monitor.x + GAP && px <= boundsX &&
                py >= monitor.y + GAP && py <= boundsY) {
                target = placements[candidate];
                break;
            }
        }
        // The original taskbar remains panel-anchored. Dock previews are anchored
        // to their icon's live position and fitted to their monitor.
        if (!side &&
            panelY >= monitor.y + monitor.height / 2 &&
            buttonY >= panelY - 8)
            target = [centerX - width / 2, panelY - height - GAP];
        const x = clamp(Math.round(target[0]), monitor.x + GAP, boundsX);
        const y = clamp(Math.round(target[1]), monitor.y + GAP, boundsY);
        const localX = x - hostX, localY = y - hostY;
        if (Math.abs((popup.x ?? 0) - localX) > 0.5 ||
            Math.abs((popup.y ?? 0) - localY) > 0.5)
            popup.set_position(localX, localY);
    }

    // Close the preview on native app click, mode exit or app removal.
    close() {
        this._clearTimer('_showTimer');
        this._clearTimer('_hideTimer');
        this._hoverItem = null;
        this._hidePopup();
    }

    closeForItem(item) {
        if (this._previewItem === item || this._hoverItem === item)
            this.close();
    }

    _hidePopup() {
        const popup = this._popup;
        if (!popup)
            return;
        const wasChrome = this._popupAddedAsChrome;
        const signals = this._popupSignals ?? [];
        this._popup = null;
        this._popupSignals = [];
        this._clearTimer('_positionTimer');
        this._previewItem = null;
        this._popupAddedAsChrome = false;
        // Quiesce hover/allocation callbacks and native transitions while
        // still parented. Do not detach a visible actor awaiting allocation.
        for (const id of signals) {
            try { popup.disconnect(id); } catch {}
        }
        try { popup.remove_all_transitions(); } catch {}
        try { popup.hide(); } catch {}
        try {
            if (wasChrome)
                this._layout?.removeChrome(popup);
        } catch {}
        try { popup.destroy(); } catch {}
    }

    destroy() {
        this._enabled = false;
        this.close();
    }
}
