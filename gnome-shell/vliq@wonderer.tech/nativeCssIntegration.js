// VLIQ's shader-independent backend for software-rendered/low-end GNOME.
// This module deliberately imports NO vendored LiquidEffect or GPU capture
// manager. Native Shell actors own their contents, animation and input.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Shell from 'gi://Shell';
import {
    milkyPaintTokens, buildMilkyAppearanceCss,
    MilkyActorPainter, milkyCardActors,
} from './milkyPaint.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {TopBarIslands} from './topBarIslands.js';
import {FullscreenPanelChromeGuard} from './fullscreenPanelGuard.js';

const DOCK_UUIDS = [
    'ubuntu-dock@ubuntu.com',
    'dash-to-dock@micxgx.gmail.com',
];

export class NativeCssIntegration {
    constructor({vliqSettings, nativeBlur = false}) {
        this._settings = vliqSettings;
        this._nativeBlur = nativeBlur;
        this._blurEntries = new Map();
        this._blurIdle = 0;
        this._topPanelIslands = null;
        this._fullscreenGuard = null;
        this._interfaceSettings = null;
        this._interfaceSignal = 0;
        this._milkySettingsSignal = 0;
        this._milkyStyleFile = null;
        this._milkyCssSignature = '';
        this._milkyFileSequence = 0;
        this._isMilky = false;
        this._milkyActorPainter = new MilkyActorPainter();
        this._milkyPaintStatus = '';
        this._host = null;
        this._enabled = false;
        this._launcher = null;
        this._launcherHover = null;
    }

    _dockEntries() {
        // Read the existing dock manager, NEVER instantiate another Dock.
        // Resolve on demand because Ubuntu Dock can rebuild on hotplug.
        const entries = [];
        const seen = new Set();
        for (const uuid of DOCK_UUIDS) {
            try {
                const state = Main.extensionManager?.lookup?.(uuid)?.stateObj;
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
        return entries;
    }

    _readMilkyAppearance() {
        let material = 'liquid';
        try {
            const requested = this._settings?.get_string?.('glass-style');
            if (['liquid', 'frosted', 'milky'].includes(requested))
                material = requested;
        } catch {}
        return {
            material,
            milky: material === 'milky',
            systemDarkTaskbar:
                this._interfaceSettings?.get_string?.('color-scheme') ===
                'prefer-dark',
        };
    }

    _theme() {
        return St.ThemeContext.get_for_stage(global.stage).get_theme();
    }

    _cleanupMilkyStylesheet() {
        if (this._milkyStyleFile) {
            try { this._theme().unload_stylesheet(this._milkyStyleFile); }
            catch {}
            try { this._milkyStyleFile.delete(null); } catch {}
        }
        this._milkyStyleFile = null;
        this._milkyCssSignature = '';
    }

    _milkyCss(state) {
        // All Liquid-backed GNOME surfaces receive fixed Milky White, except
        // for the native GNOME header/taskbar's fixed black 60% material.
        const shared = buildMilkyAppearanceCss(state)
            .replaceAll('.vliq-global-milky ',
                '.vliq-native-css.vliq-global-milky ');
        const white = milkyPaintTokens('popup');
        const darkPopup =
            '.vliq-native-css.vliq-global-milky.vliq-native-css-dark ' +
            '.popup-menu-content.quick-settings,\n' +
            '.vliq-native-css.vliq-global-milky.vliq-native-css-dark ' +
            '.popup-menu-content.datemenu-popover {\n' +
            '  background-color: ' + white.fill + ' !important;\n' +
            '  background-image: none !important;\n' +
            '  border: 0 !important;\n' +
            '  box-shadow: ' + white.rim + ' !important;\n' +
            '}\n';
        // This backend deliberately does not instantiate the GPU managers
        // that normally tag Liquid targets. Reuse GNOME's native paint
        // classes for the same menu/banner/dialog/OSD/preview surfaces.
        // Header selectors stay separate and continue to win as black 60%.
        const nativeLiquidTargets = [
            '.vliq-native-css.vliq-global-milky .popup-menu-content',
            '.vliq-native-css.vliq-global-milky .notification-banner',
            '.vliq-native-css.vliq-global-milky .message.notification-banner',
            '.vliq-native-css.vliq-global-milky .switcher-list',
            '.vliq-native-css.vliq-global-milky .modal-dialog',
            '.vliq-native-css.vliq-global-milky .workspace-switcher',
            '.vliq-native-css.vliq-global-milky .resize-popup',
            '.vliq-native-css.vliq-global-milky .osd-window',
            '.vliq-native-css.vliq-global-milky .vliq-app-preview-card',
            '.vliq-native-css.vliq-global-milky .vliq-spotlight-card',
            '.vliq-native-css.vliq-global-milky .vliq-orb-face-v2',
            '.vliq-native-css.vliq-global-milky .dash-background',
        ];
        const nativeWhite = nativeLiquidTargets.join(',\n') +
            ' {\n' +
            '  background-color: ' + white.fill + ' !important;\n' +
            '  background-image: none !important;\n' +
            '  border: 0 !important;\n' +
            '  box-shadow: ' + white.rim + ' !important;\n' +
            '}\n';
        return shared + nativeWhite + darkPopup;
    }

    _syncMilkyNativeActors(state) {
        const actors = state?.milky
            ? milkyCardActors(Main.panel, this._topPanelIslands, state)
            : [];
        this._milkyActorPainter.sync(actors, state);
        const marker = state?.milky ? 'header=black/60 popup=white/92' : 'off';
        if (marker !== this._milkyPaintStatus) {
            this._milkyPaintStatus = marker;
            console.log('[VLIQ][Milky] Native CSS direct actors=' +
                actors.length + ' values=' + marker);
        }
    }

    _refreshMilkyAppearance() {
        if (!this._enabled)
            return;
        const state = this._readMilkyAppearance();
        this._isMilky = state.milky;
        for (const mode of ['liquid', 'frosted', 'milky']) {
            const cls = 'vliq-native-material-' + mode;
            if (mode === state.material)
                this._host?.add_style_class_name?.(cls);
            else
                this._host?.remove_style_class_name?.(cls);
        }
        this._queueNativeBlur();
        if (state.milky)
            this._host?.add_style_class_name?.('vliq-global-milky');
        else
            this._host?.remove_style_class_name?.('vliq-global-milky');
        // No per-Milky theme/texture switch remains in the preferences.
        // Direct St.Widget styling remains functional even if an optional
        // theme stylesheet or grain image fails to load.
        this._syncMilkyNativeActors(state);
        this._topPanelIslands?.updateAppearance?.();

        if (!state.milky) {
            this._cleanupMilkyStylesheet();
            return;
        }
        // Fixed CSS is generated only on material or native Dark Style
        // changes. There is no SVG grain tile, frame loop or slider watcher.
        const css = this._milkyCss(state);
        if (this._milkyStyleFile && css === this._milkyCssSignature)
            return;
        const dir = GLib.build_filenamev([
            GLib.get_user_cache_dir(), 'vliq@wonderer.tech',
            'native-card-appearance',
        ]);
        let file = null;
        try {
            GLib.mkdir_with_parents(dir, 0o755);
            const path = GLib.build_filenamev([
                dir, 'milky-' + this._milkyFileSequence++ + '.css',
            ]);
            GLib.file_set_contents(path, css);
            file = Gio.File.new_for_path(path);
            this._theme().load_stylesheet(file);
        } catch (error) {
            try { file?.delete?.(null); } catch {}
            console.warn('[VLIQ][NativeCSS] fixed Milky CSS unavailable: ' +
                error);
            return;
        }
        this._cleanupMilkyStylesheet();
        this._milkyStyleFile = file;
        this._milkyCssSignature = css;
    }

    _syncSystemTheme() {
        if (!this._host)
            return;
        let dark = false;
        try {
            dark = this._interfaceSettings?.get_string('color-scheme') ===
                'prefer-dark';
        } catch {}
        if (dark)
            this._host.add_style_class_name('vliq-native-css-dark');
        else
            this._host.remove_style_class_name('vliq-native-css-dark');
        this._refreshMilkyAppearance();
    }

    enable() {
        if (this._enabled)
            return;
        this._enabled = true;
        this._host = Main.layoutManager?.uiGroup ?? Main.uiGroup ?? null;
        try {
            this._host?.add_style_class_name?.('vliq-native-css');
            try {
                this._interfaceSettings =
                    new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
                this._interfaceSignal = this._interfaceSettings.connect(
                    'changed::color-scheme',
                    () => this._syncSystemTheme()
                );
            } catch {
                this._interfaceSettings = null;
                this._interfaceSignal = 0;
            }

            this._milkySettingsSignal = this._settings?.connect?.(
                'changed', (_settings, key) => {
                    if (key === 'glass-style')
                        this._refreshMilkyAppearance();
                }
            ) ?? 0;
            this._syncSystemTheme();
            if (!Main.panel)
                return;
            const panel = new TopBarIslands({
                vendor: null,
                settings: null,
                layoutSettings: this._settings,
                forceCssOnly: true,
                getDockEntries: () => this._dockEntries(),
                onLauncherClick: this._launcher,
                onLauncherHover: this._launcherHover,
                readAppearance: () => this._readMilkyAppearance(),
                onLayoutChanged: () => {
                    this._syncMilkyNativeActors(this._readMilkyAppearance());
                    this._refreshNativeBlurTargets();
                },
            });
            if (!panel.setup()) {
                panel.cleanup();
                return;
            }
            this._topPanelIslands = panel;
            this._syncMilkyNativeActors(this._readMilkyAppearance());
            this._fullscreenGuard = new FullscreenPanelChromeGuard({
                layout: Main.layoutManager,
                display: global.display,
                panel: Main.panel,
                panelManager: panel,
            });
            this._fullscreenGuard.setup();
            this._refreshNativeBlurTargets();
        } catch (error) {
            this.disable();
            throw error;
        }
    }

    setBottomTaskbarLauncher(callback, hoverCallback = null) {
        this._launcher = typeof callback === 'function' ? callback : null;
        this._launcherHover = typeof hoverCallback === 'function'
            ? hoverCallback : null;
        this._topPanelIslands?.setLauncherCallback?.(this._launcher);
        this._topPanelIslands?.setLauncherHoverCallback?.(
            this._launcherHover);
    }

    isBottomTaskbarActive() {
        return this._topPanelIslands?.isBottomTaskbarActive?.() === true;
    }

    ownsBottomTaskbarChrome() {
        return this._topPanelIslands?.ownsBottomTaskbarChrome?.() === true;
    }

    // One native background effect per explicitly known paint owner.
    // No new actor, no full-desktop effect, no capture clones, no polling.
    _refreshNativeBlurTargets() {
        if (!this._nativeBlur || !this._enabled)
            return;
        const targets = new Map();
        const panel = Main.panel;
        const mode = this._topPanelIslands?._layoutMode;
        if (mode === 'bottom' || mode === 'full')
            targets.set(panel, 'panel');
        else if (mode === 'split') {
            for (const actor of [panel?._leftBox, panel?._centerBox, panel?._rightBox])
                targets.set(actor, 'panel');
        }
        targets.set(panel?.statusArea?.quickSettings?.menu?.box, 'card');
        targets.set(panel?.statusArea?.dateMenu?.menu?.box, 'card');
        for (const [actor, entry] of this._blurEntries) {
            if (!entry.dynamic && !targets.has(actor))
                this._releaseNativeBlur(actor);
        }
        for (const [actor, role] of targets)
            this._trackNativeBlur(actor, role);
        this._queueNativeBlur();
    }

    _trackNativeBlur(actor, role, dynamic = false) {
        if (!this._nativeBlur || !actor || this._blurEntries.has(actor))
            return;
        const entry = {role, dynamic, ids: [], effect: null, radius: 0};
        this._blurEntries.set(actor, entry);
        try {
            for (const signal of ['notify::mapped', 'notify::allocation', 'notify::visible']) {
                entry.ids.push(actor.connect(signal, () => {
                    if (this._blurEntries.get(actor) !== entry)
                        return;
                    if (!actor.mapped || !actor.visible)
                        this._detachNativeBlur(actor, entry);
                    else
                        this._queueNativeBlur();
                }));
            }
            entry.ids.push(actor.connect('destroy', () => {
                if (this._blurEntries.get(actor) === entry)
                    this._blurEntries.delete(actor);
                // Native destruction owns the effect and signal teardown.
            }));
        } catch {
            this._releaseNativeBlur(actor);
        }
    }

    _queueNativeBlur() {
        if (!this._enabled || !this._nativeBlur || this._blurIdle)
            return;
        this._blurIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._blurIdle = 0;
            if (this._enabled)
                this._syncNativeBlur();
            return GLib.SOURCE_REMOVE;
        });
    }

    _validNativeBlurTarget(actor, role) {
        if (!actor.mapped || !actor.visible ||
            actor === global.stage || actor === this._host ||
            actor.get_stage?.() !== global.stage || !actor.has_allocation?.())
            return false;
        if (role === 'panel' &&
            actor.has_style_class_name?.('vliq-panel-island-inactive'))
            return false;
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        if (![x, y, w, h].every(Number.isFinite) || w < 2 || h < 2)
            return false;
        // Entire card must fit within a real monitor. Reject stage-size,
        // oversized and transient layouts rather than allocating a blur.
        return (Main.layoutManager?.monitors ?? []).some(m =>
            x >= m.x - 1 && y >= m.y - 1 &&
            x + w <= m.x + m.width + 1 && y + h <= m.y + m.height + 1 &&
            (role === 'panel' ? h <= Math.min(160, m.height * .2)
                : w * h <= m.width * m.height * .45));
    }

    _syncNativeBlur() {
        const state = this._readMilkyAppearance();
        const radius = state.material === 'frosted' ? 32 : 14;
        for (const [actor, entry] of this._blurEntries) {
            try {
                if (state.milky || !this._validNativeBlurTarget(actor, entry.role)) {
                    this._detachNativeBlur(actor, entry);
                    continue;
                }
                if (!entry.effect) {
                    // Never stack on another extension's effect.
                    if (actor.get_effect('vliq-native-material-blur') ||
                        (actor.get_effects?.() ?? []).length)
                        continue;
                    const effect = new Shell.BlurEffect({
                        mode: Shell.BlurMode.BACKGROUND,
                        radius, brightness: 1,
                    });
                    entry.effect = effect;
                    actor.add_effect_with_name('vliq-native-material-blur', effect);
                    entry.radius = radius;
                    actor.add_style_class_name('vliq-native-blur-ready');
                } else if (entry.radius !== radius) {
                    entry.effect.radius = radius;
                    entry.radius = radius;
                }
            } catch {
                this._detachNativeBlur(actor, entry);
            }
        }
    }

    _detachNativeBlur(actor, entry) {
        const effect = entry.effect;
        entry.effect = null;
        entry.radius = 0;
        if (!effect)
            return;
        try {
            actor.remove_style_class_name('vliq-native-blur-ready');
            if (actor.get_effect('vliq-native-material-blur') === effect)
                actor.remove_effect(effect);
        } catch {}
    }

    _releaseNativeBlur(actor) {
        const entry = this._blurEntries.get(actor);
        if (!entry)
            return;
        this._blurEntries.delete(actor);
        for (const id of entry.ids) {
            try { actor.disconnect(id); } catch {}
        }
        this._detachNativeBlur(actor, entry);
    }

    attachSpotlightGlass(target, resultsTarget) {
        // Native entry/results remain styled by the CSS material. Blur only
        // the explicit bounded actors, never the modal host layer.
        this._trackNativeBlur(target, 'card', true);
        this._trackNativeBlur(resultsTarget, 'card', true);
        this._queueNativeBlur();
        return false;
    }

    attachPreviewGlass(target) {
        this._trackNativeBlur(target, 'card', true);
        this._queueNativeBlur();
        return false;
    }

    refreshAdaptiveText() {}

    setOrbDragging() {}

    disable() {
        if (!this._enabled)
            return;
        this._enabled = false;
        if (this._blurIdle) {
            try { GLib.source_remove(this._blurIdle); } catch {}
            this._blurIdle = 0;
        }
        for (const actor of [...this._blurEntries.keys()])
            this._releaseNativeBlur(actor);
        try { this._fullscreenGuard?.cleanup(); } catch {}
        this._fullscreenGuard = null;
        try { this._topPanelIslands?.cleanup(); } catch {}
        this._topPanelIslands = null;
        if (this._interfaceSignal) {
            try {
                this._interfaceSettings?.disconnect(this._interfaceSignal);
            } catch {}
        }
        this._interfaceSignal = 0;
        this._interfaceSettings = null;
        if (this._milkySettingsSignal) {
            try { this._settings?.disconnect?.(this._milkySettingsSignal); }
            catch {}
        }
        this._milkySettingsSignal = 0;
        this._milkyActorPainter.clear();
        this._cleanupMilkyStylesheet();
        this._host?.remove_style_class_name?.('vliq-global-milky');
        this._host?.remove_style_class_name?.('vliq-milky-black');
        this._host?.remove_style_class_name?.('vliq-native-css-dark');
        for (const mode of ['liquid', 'frosted', 'milky'])
            this._host?.remove_style_class_name?.('vliq-native-material-' + mode);
        this._host?.remove_style_class_name?.('vliq-native-css');
        this._host = null;
    }
}
