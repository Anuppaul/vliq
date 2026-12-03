// Native Quick Settings display desaturation; no polling or stage effects.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {getFullDesktopBrightnessHost} from './quickBrightness.js';

const EFFECT = 'vliq-display-grayscale';

export class DisplayColorManager {
    setup() {
        if (this._toggle)
            return;
        const menu = Main.panel?.statusArea?.quickSettings?.menu;
        if (!menu || !getFullDesktopBrightnessHost() ||
            typeof Clutter.DesaturateEffect !== 'function')
            return;
        const icon = Gio.File.new_for_uri(import.meta.url).get_parent()
            .resolve_relative_path('icons/display-color-symbolic.svg');
        const toggle = new QuickToggle({
            title: 'Display Color',
            subtitle: 'Color',
            checked: false,
            gicon: new Gio.FileIcon({file: icon}),
            toggleMode: true,
        });
        this._toggle = toggle;
        this._toggleId = toggle.connect('notify::checked', () => {
            if (this._toggle !== toggle || this._syncing || this._shuttingDown)
                return;
            this._syncing = true;
            try {
                if (toggle.checked && !this._enableEffect())
                    toggle.checked = false;
                if (!toggle.checked)
                    this._removeEffect();
                toggle.subtitle = toggle.checked ? 'Black & White' : 'Color';
            } finally {
                this._syncing = false;
            }
        });
        this._shuttingDown = false;
        try {
            menu.addItem(toggle, 1);
            // A fullscreen offscreen texture must never survive a session
            // shutdown, lock or display topology change. Return to Color;
            // only an explicit new user action may enable desaturation.
            this._layout = Main.layoutManager;
            this._monitorsId = this._layout.connect('monitors-changed', () => this._resetColor());
            this._session = Main.sessionMode;
            this._sessionId = this._session.connect('updated', () => {
                if (this._session.isLocked || this._session.isGreeter)
                    this._resetColor();
            });
            this._shutdownId = global.connect('shutdown', () => {
                this._shuttingDown = true;
                this._resetColor();
            });
        } catch (error) {
            this.cleanup();
            throw error;
        }
    }

    _resetColor() {
        this._removeEffect();
        const toggle = this._toggle;
        if (!toggle)
            return;
        const syncing = this._syncing;
        this._syncing = true;
        try {
            toggle.checked = false;
            toggle.subtitle = 'Color';
        } finally {
            this._syncing = syncing;
        }
    }

    _enableEffect() {
        if (this._effect)
            return true;
        try {
            if (this._shuttingDown || Main.layoutManager?._startingUp ||
                Main.sessionMode?.isLocked || Main.sessionMode?.isGreeter)
                return false;
            const host = getFullDesktopBrightnessHost();
            const compositor = global.compositor;
            if (!host || host.get_stage?.() !== global.stage ||
                !host.mapped || !host.has_allocation?.() ||
                !Number.isFinite(host.width) || !Number.isFinite(host.height) ||
                host.width <= 1 || host.height <= 1 || host.get_effect(EFFECT) ||
                typeof compositor?.disable_unredirect !== 'function' ||
                typeof compositor?.enable_unredirect !== 'function')
                return false;
            const effect = new Clutter.DesaturateEffect({factor: 1});
            compositor.disable_unredirect();
            this._compositor = compositor;
            this._host = host;
            this._effect = effect;
            host.add_effect_with_name(EFFECT, effect);
            host.queue_redraw();
            return true;
        } catch (error) {
            this._removeEffect();
            console.warn('[VLIQ][DisplayColor] ' + error);
            return false;
        }
    }

    _removeEffect() {
        const { _host: host, _effect: effect, _compositor: compositor } = this;
        this._host = this._effect = this._compositor = null;
        try {
            if (host && effect && host.get_effect(EFFECT) === effect)
                host.remove_effect(effect);
            host?.queue_redraw?.();
        } catch (error) {
            console.warn('[VLIQ][DisplayColor] effect cleanup: ' + error);
        } finally {
            try { compositor?.enable_unredirect(); } catch (error) {
                console.warn('[VLIQ][DisplayColor] compositor cleanup: ' + error);
            }
        }
    }

    cleanup() {
        this._shuttingDown = true;
        for (const [owner, key] of [
            [this._layout, '_monitorsId'],
            [this._session, '_sessionId'],
            [global, '_shutdownId'],
        ]) {
            const id = this[key];
            this[key] = 0;
            if (id) {
                try { owner?.disconnect(id); } catch {}
            }
        }
        this._layout = this._session = null;
        this._resetColor();
        const toggle = this._toggle;
        this._toggle = null;
        if (toggle && this._toggleId) {
            try { toggle.disconnect(this._toggleId); } catch {}
        }
        this._toggleId = 0;
        try { toggle?.menu?.actor?.destroy(); } catch {}
        try { toggle?.destroy(); } catch {}
    }
}
