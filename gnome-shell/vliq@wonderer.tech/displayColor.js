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
            gicon: new Gio.FileIcon({file: icon}),
            toggleMode: true,
        });
        this._toggle = toggle;
        this._toggleId = toggle.connect('notify::checked', () => {
            if (this._syncing)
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
        menu.addItem(toggle, 1);
        // Rebuild the effect's cached texture after display topology changes.
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => {
            if (!toggle.checked)
                return;
            this._removeEffect();
            if (!this._enableEffect())
                toggle.checked = false;
        });
    }

    _enableEffect() {
        if (this._effect)
            return true;
        const host = getFullDesktopBrightnessHost();
        const compositor = global.compositor;
        try {
            if (!host || host.get_effect(EFFECT) ||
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
        if (this._monitorsId) {
            try { Main.layoutManager.disconnect(this._monitorsId); } catch {}
            this._monitorsId = 0;
        }
        this._removeEffect();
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
