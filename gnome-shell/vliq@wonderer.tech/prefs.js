import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {addUbuntuDockPreferences} from './nativeDockPreferences.js';

const LIQUID_GLASS_SCHEMA =
    'org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com';

function createLiquidGlassSettings(extensionDir) {
    // Store packages place both VLIQ and renderer schema XML in the
    // *top-level* schemas/ directory so EGO can compile them together.
    // Development installs may still keep an additional compiled vendor
    // schema directory. Always prefer the Store-compatible source.
    const directories = [
        extensionDir.get_child('schemas'),
        extensionDir.get_child('vendor')
            .get_child('liquid-glass')
            .get_child('schemas'),
    ];

    for (const folder of directories) {
        const compiled =
            folder.get_child('gschemas.compiled');
        if (!compiled.query_exists(null))
            continue;
        try {
            const source = Gio.SettingsSchemaSource.new_from_directory(
                folder.get_path(),
                Gio.SettingsSchemaSource.get_default(),
                false
            );
            const schema = source.lookup(LIQUID_GLASS_SCHEMA, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch (error) {
            console.warn(
                '[VLIQ][Store] preferences schema source unavailable: ' +
                error
            );
        }
    }

    const fallback =
        Gio.SettingsSchemaSource.get_default()?.lookup(
            LIQUID_GLASS_SCHEMA, true
        ) ?? null;
    if (fallback)
        return new Gio.Settings({settings_schema: fallback});

    throw new Error(
        'Liquid Glass schema missing; reinstall VLIQ from a complete ZIP.'
    );
}

function addPage(window, title, iconName, description = null) {
    const page = new Adw.PreferencesPage({
        title,
        icon_name: iconName,
    });

    if (description)
        page.description = description;

    window.add(page);
    return page;
}

function addSwitch(group, settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
    return row;
}

function addIntSpin(group, settings, key, title, subtitle, min, max, step) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        adjustment: new Gtk.Adjustment({
            lower: min,
            upper: max,
            step_increment: step,
            page_increment: step * 5,
            value: settings.get_int(key),
        }),
        digits: 0,
    });

    let syncing = false;
    const sync = () => {
        syncing = true;
        row.value = settings.get_int(key);
        syncing = false;
    };

    row.connect('notify::value', () => {
        if (!syncing)
            settings.set_int(key, Math.round(row.value));
    });
    settings.connect('changed::' + key, sync);
    group.add(row);
    return row;
}

function addDoubleSpin(
    group,
    settings,
    key,
    title,
    subtitle,
    min,
    max,
    step,
    digits = 2
) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        adjustment: new Gtk.Adjustment({
            lower: min,
            upper: max,
            step_increment: step,
            page_increment: step * 5,
            value: settings.get_double(key),
        }),
        digits,
    });

    let syncing = false;
    const sync = () => {
        syncing = true;
        row.value = settings.get_double(key);
        syncing = false;
    };

    row.connect('notify::value', () => {
        if (!syncing)
            settings.set_double(key, row.value);
    });
    settings.connect('changed::' + key, sync);
    group.add(row);
    return row;
}

function addResetRow(group, title, subtitle, callback) {
    const row = new Adw.ActionRow({title, subtitle});
    const button = new Gtk.Button({
        label: 'Reset',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    button.connect('clicked', callback);
    row.add_suffix(button);
    row.activatable_widget = button;
    group.add(row);
    return row;
}

export default class VLIQPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const advanced = createLiquidGlassSettings(this.dir);

        window.set_search_enabled(true);
        window.set_default_size(760, 720);

        // -----------------------------------------------------------------
        // Appearance
        // -----------------------------------------------------------------
        const appearancePage = addPage(
            window,
            'Appearance',
            'preferences-desktop-appearance-symbolic'
        );

        const icons = new Adw.PreferencesGroup({title: 'Ubuntu Icons'});
        appearancePage.add(icons);
        addSwitch(icons, settings, 'sync-yaru-icons', 'Match Yaru icons to accent color',
            'Switch the system Yaru icon theme when the desktop accent changes, including wallpaper updates. Other icon themes are left unchanged.');

        // Independent styles: choosing Frosted Crystal never rewrites the
        // existing Liquid v10 Advanced optics or user tint/blur preferences.
        // Gio.Settings makes this switch persistent and live while Shell runs.
        const materialGroup = new Adw.PreferencesGroup({
            title: 'Glass Material',
            description:
                'Choose one material for VLIQ surfaces. The change applies live without restarting GNOME Shell.',
        });
        appearancePage.add(materialGroup);

        const glassStyle = new Adw.ComboRow({
            title: 'Material style',
            subtitle:
                'Liquid refracts and Frosted diffuses. Milky uses 60% black top headers, a 60% milky-white Bottom Taskbar, and 92% milky-white Quick Settings and Calendar.',
            model: Gtk.StringList.new([
                'Liquid Glass',
                'Frosted Crystal',
                'Milky Glass',
            ]),
        });
        const glassStyleValues = ['liquid', 'frosted', 'milky'];
        let syncingGlassStyle = false;
        const syncGlassStyle = () => {
            syncingGlassStyle = true;
            glassStyle.selected = Math.max(
                0,
                glassStyleValues.indexOf(settings.get_string('glass-style'))
            );
            syncingGlassStyle = false;
        };
        syncGlassStyle();
        glassStyle.connect('notify::selected', () => {
            if (!syncingGlassStyle &&
                glassStyle.selected < glassStyleValues.length)
                settings.set_string(
                    'glass-style',
                    glassStyleValues[glassStyle.selected]
                );
        });
        settings.connect('changed::glass-style', syncGlassStyle);
        materialGroup.add(glassStyle);

        const frost = new Adw.PreferencesGroup({
            title: 'Frosted Crystal',
            description:
                'Available with Frosted Crystal on the GPU renderer. Liquid Glass settings are saved separately.',
        });
        appearancePage.add(frost);
        addIntSpin(
            frost, settings, 'frost-density',
            'Frost density',
            'Diffuses background detail through a satin-matte crystal surface.',
            0, 100, 2
        );
        addIntSpin(
            frost, settings, 'frost-grain',
            'Micro-grain',
            'Screen-static, fine crystalline texture with no extra texture pass.',
            0, 100, 2
        );
        addIntSpin(
            frost, settings, 'frost-edge-glow',
            'Crystal edge glow',
            'Soft glints along the refractive crystal perimeter.',
            0, 100, 2
        );

        const glass = new Adw.PreferencesGroup({
            title: 'Liquid Glass Controls',
            description:
                'Backdrop controls for Liquid and Frosted on the GPU renderer.',
        });
        appearancePage.add(glass);

        addIntSpin(
            glass, settings, 'glass-blur',
            'Blur',
            'Base backdrop blur for Liquid and Frosted; Milky does not blur.',
            0, 80, 1
        );
        addIntSpin(
            glass, settings, 'glass-opacity',
            'Tint strength',
            'Amount of white or custom tint mixed into the glass.',
            0, 100, 1
        );

        const tint = new Adw.EntryRow({
            title: 'Tint color',
            text: settings.get_string('glass-tint-color'),
        });
        tint.connect('changed', () => {
            const value = tint.text.trim();
            if (/^#[0-9a-fA-F]{6}$/.test(value))
                settings.set_string('glass-tint-color', value);
        });
        settings.connect('changed::glass-tint-color', () => {
            const value = settings.get_string('glass-tint-color');
            if (tint.text !== value)
                tint.text = value;
        });
        glass.add(tint);

        const optics = new Adw.PreferencesGroup({
            title: 'Optics',
            description:
                'Tune the GPU renderer’s refraction, color dispersion and highlights.',
        });
        appearancePage.add(optics);

        addDoubleSpin(
            optics, advanced, 'glass-displacement-scale',
            'Refraction',
            'Edge lens displacement strength.',
            0, 60, 0.5, 1
        );
        addDoubleSpin(
            optics, advanced, 'glass-chroma-strength',
            'Chromatic fringe',
            'RGB dispersion at refractive edges.',
            0, 8, 0.1, 1
        );
        addDoubleSpin(
            optics, advanced, 'glass-specular-intensity',
            'Specular',
            'Directional surface highlight strength.',
            0, 2, 0.05, 2
        );
        addDoubleSpin(
            optics, advanced, 'glass-rim-intensity',
            'Rim light',
            'Fresnel-style edge lighting strength.',
            0, 2, 0.05, 2
        );
        addDoubleSpin(
            optics, advanced, 'glass-sheen-intensity',
            'Sheen',
            'Soft highlight across the glass surface.',
            0, 1, 0.02, 2
        );

        const dateMenu = new Adw.PreferencesGroup({
            title: 'Date Menu',
            description:
                'Adjust the calendar popup’s blur and tint on the GPU renderer.',
        });
        appearancePage.add(dateMenu);

        addIntSpin(
            dateMenu, settings, 'date-menu-glass-blur',
            'Blur',
            'Date Menu blur radius only.',
            0, 20, 1
        );
        addIntSpin(
            dateMenu, settings, 'date-menu-glass-opacity',
            'Tint',
            'Date Menu tint strength only.',
            0, 20, 1
        );

        // -----------------------------------------------------------------
        // Search
        // -----------------------------------------------------------------
        const searchPage = addPage(
            window,
            'Search',
            'system-search-symbolic'
        );

        const spotlight = new Adw.PreferencesGroup({
            title: 'Spotlight Search',
            description:
                'Fast native-style application search without opening GNOME Overview.',
        });
        searchPage.add(spotlight);

        addSwitch(
            spotlight,
            settings,
            'spotlight-enabled',
            'Enable Spotlight Search',
            'Super+Space opens VLIQ Search. GNOME’s input-source shortcut is restored automatically when this is disabled.'
        );

        const spotlightShortcut = new Adw.ActionRow({
            title: 'Shortcut',
            subtitle: 'Open or close VLIQ Search',
        });
        const shortcutLabel = new Gtk.ShortcutLabel({
            accelerator: '<Super>space',
            valign: Gtk.Align.CENTER,
        });
        spotlightShortcut.add_suffix(shortcutLabel);
        spotlight.add(spotlightShortcut);

        const spotlightPosition = addIntSpin(
            spotlight,
            settings,
            'spotlight-vertical-position',
            'Vertical position',
            'Position from the top of the active monitor (%). Lower values move the search bar up.',
            8, 55, 1
        );

        const syncSpotlightSensitivity = () => {
            const enabled =
                settings.get_boolean(
                    'spotlight-enabled'
                );
            spotlightShortcut.sensitive =
                enabled;
            spotlightPosition.sensitive =
                enabled;
        };
        syncSpotlightSensitivity();
        settings.connect(
            'changed::spotlight-enabled',
            syncSpotlightSensitivity
        );

        // -----------------------------------------------------------------
        // Menus
        // -----------------------------------------------------------------
        const menusPage = addPage(
            window,
            'Menus',
            'open-menu-symbolic'
        );

        const quickBrightnessGroup = new Adw.PreferencesGroup({
            title: 'Quick Settings Brightness',
            description:
                'A Brightness bar immediately below Sound. GNOME hardware backlight is reused when available; desktop monitors without backlight use reversible software dimming.',
        });
        menusPage.add(quickBrightnessGroup);

        addSwitch(
            quickBrightnessGroup,
            settings,
            'quick-brightness-enabled',
            'Brightness below Sound',
            'Use GNOME’s native slider or a software dimmer for external displays. ON by default.'
        );

        const softwareBrightnessRow = addIntSpin(
            quickBrightnessGroup,
            settings,
            'quick-soft-brightness',
            'Software brightness (%)',
            'Only used without hardware backlight. 100% = original image, no GPU effect. Range 30–100%; cannot boost physical monitor backlight.',
            30, 100, 1
        );

        const brightnessStatus = new Adw.ActionRow({
            title: 'Brightness control mode',
            subtitle: settings.get_string('quick-brightness-status'),
        });
        quickBrightnessGroup.add(brightnessStatus);

        const syncBrightnessControls = () => {
            softwareBrightnessRow.sensitive =
                settings.get_boolean('quick-brightness-enabled') &&
                settings.get_string('quick-brightness-status')
                    .startsWith('Software');
            brightnessStatus.subtitle =
                settings.get_string('quick-brightness-status');
        };
        syncBrightnessControls();
        settings.connect(
            'changed::quick-brightness-enabled', syncBrightnessControls
        );
        settings.connect(
            'changed::quick-brightness-status', syncBrightnessControls
        );

        const panelMenus = new Adw.PreferencesGroup({
            title: 'Panel Menu Behavior',
            description:
                'With the GPU renderer, control whether an open panel menu switches when the pointer crosses another panel icon.',
        });
        menusPage.add(panelMenus);

        addSwitch(
            panelMenus,
            settings,
            'panel-menu-hover-switch',
            'Switch menus on hover',
            'When off, click a panel icon or use the keyboard to switch menus.'
        );

        const hoverDelayRow = addIntSpin(
            panelMenus,
            settings,
            'panel-menu-hover-delay-ms',
            'Hover switch delay',
            'How long the pointer must remain over another panel icon before switching.',
            0, 1000, 25
        );

        const syncHoverDelaySensitivity = () => {
            hoverDelayRow.sensitive =
                settings.get_boolean('panel-menu-hover-switch');
        };
        syncHoverDelaySensitivity();
        settings.connect(
            'changed::panel-menu-hover-switch',
            syncHoverDelaySensitivity
        );

        // -----------------------------------------------------------------
        // Desktop Layout: the native GNOME header or one bottom taskbar.
        // -----------------------------------------------------------------
        const headerPage = addPage(
            window,
            'Desktop Layout',
            'video-display-symbolic'
        );
        const topHeader = new Adw.PreferencesGroup({
            title: 'Desktop Panel Position',
            description:
                'Full Header keeps the panel at the top. Bottom Taskbar moves native GNOME controls and shows pinned/running apps at the bottom. Change modes live.',
        });
        headerPage.add(topHeader);
        const headerLayout = new Adw.ComboRow({
            title: 'Desktop layout',
            subtitle:
                'Choose the original header or a single Windows-style bottom taskbar.',
            model: Gtk.StringList.new([
                'Full Header',
                'Bottom Taskbar',
            ]),
        });
        const headerLayoutValues = ['full', 'bottom'];
        let syncingHeaderLayout = false;
        const syncHeaderLayout = () => {
            syncingHeaderLayout = true;
            headerLayout.selected = Math.max(
                0, headerLayoutValues.indexOf(
                    settings.get_string('top-header-layout')
                )
            );
            syncingHeaderLayout = false;
        };
        syncHeaderLayout();
        headerLayout.connect('notify::selected', () => {
            if (!syncingHeaderLayout &&
                headerLayout.selected < headerLayoutValues.length)
                settings.set_string(
                    'top-header-layout',
                    headerLayoutValues[headerLayout.selected]
                );
        });
        settings.connect('changed::top-header-layout', syncHeaderLayout);
        topHeader.add(headerLayout);

        // This is the persisted value from GSettings, independent of
        // compositor activation. It distinguishes a stale/cached prefs UI
        // from a correctly saved request that Shell has not yet applied.
        const savedLayoutRow = new Adw.ActionRow({
            title: 'Saved layout request',
            subtitle: settings.get_string('top-header-layout'),
        });
        topHeader.add(savedLayoutRow);
        settings.connect('changed::top-header-layout', () => {
            savedLayoutRow.subtitle =
                settings.get_string('top-header-layout');
        });

        // Show what the running Shell actually activated, not merely the
        // requested ComboRow selection. A failed native layout must never
        // look like a successful Windows taskbar in Preferences.
        const layoutStatusRow = new Adw.ActionRow({
            title: 'Active desktop layout',
            subtitle: settings.get_string('top-header-runtime-status'),
        });
        topHeader.add(layoutStatusRow);
        addIntSpin(
            topHeader, settings, 'app-preview-size',
            'App preview size',
            'Live window preview size percentage.',
            50, 180, 5
        );

        settings.connect('changed::top-header-runtime-status', () => {
            layoutStatusRow.subtitle =
                settings.get_string('top-header-runtime-status');
        });

        // -----------------------------------------------------------------
        // Dock
        // -----------------------------------------------------------------
        const dockPage = addPage(
            window,
            'Dock',
            'go-bottom-symbolic'
        );

        // Bind directly to Ubuntu Dock's *installed* native GSettings
        // schema, not a duplicate VLIQ key or a replacement dock.
        // Native Dash-to-Dock remains the only hide/show state machine.
        addUbuntuDockPreferences(dockPage, Gio, Gtk, Adw);

        const dock = new Adw.PreferencesGroup({
            title: 'VLIQ Floating Dock Offset',
            description:
                'Adjust the native floating Dock when VLIQ’s GPU integration is active. Ubuntu Dock handles auto-hide and intellihide. Panel mode ignores this offset.',
        });
        dockPage.add(dock);

        addIntSpin(
            dock, settings, 'dock-vertical-offset',
            'Vertical offset',
            'Positive moves the floating dock up; negative moves it down.',
            -64, 64, 1
        );

        addResetRow(
            dock,
            'Reset dock position',
            'Return the floating dock to Ubuntu Dock’s native vertical position.',
            () => settings.reset('dock-vertical-offset')
        );

        // -----------------------------------------------------------------
        // Performance
        // -----------------------------------------------------------------
        const performancePage = addPage(
            window,
            'Performance',
            'utilities-system-monitor-symbolic'
        );

        const renderer = new Adw.PreferencesGroup({
            title: 'Renderer',
            description:
                'Tune expensive live scene synchronization without reducing native Shell input or geometry frame rate.',
        });
        performancePage.add(renderer);

        const backendValues = ['auto', 'native-css'];
        const backendRow = new Adw.ComboRow({
            title: 'Rendering backend',
            subtitle: 'Auto uses GPU effects when available. Native CSS uses black panels and keeps the system menu theme.',
            model: Gtk.StringList.new([
                'Auto (GPU with fallback)',
                'Native CSS (Ubuntu Black)',
            ]),
        });
        let syncingBackend = false;
        const syncBackend = () => {
            syncingBackend = true;
            backendRow.selected = Math.max(0, backendValues.indexOf(
                settings.get_string('renderer-backend')));
            syncingBackend = false;
        };
        syncBackend();
        backendRow.connect('notify::selected', () => {
            if (!syncingBackend &&
                backendRow.selected < backendValues.length)
                settings.set_string('renderer-backend',
                    backendValues[backendRow.selected]);
        });
        settings.connect('changed::renderer-backend', syncBackend);
        renderer.add(backendRow);

        const backendStatus = new Adw.ActionRow({
            title: 'Active backend',
        });
        const syncBackendStatus = () => {
            backendStatus.subtitle = settings.get_string(
                'renderer-runtime-status') || 'Not active';
        };
        syncBackendStatus();
        settings.connect('changed::renderer-runtime-status',
            syncBackendStatus);
        renderer.add(backendStatus);

        const liveSceneFps = addIntSpin(
            renderer,
            settings,
            'glass-live-scene-fps',
            'Live scene FPS',
            '24–30 is recommended. Higher values refresh refracted windows more often and use more GPU/CPU time.',
            15, 60, 5
        );

        const syncModeControls = () => {
            const mode = settings.get_string('glass-style');
            const gpuActive = settings.get_string('renderer-backend') === 'auto' &&
                settings.get_string('renderer-runtime-status').startsWith('Auto:');
            const glassActive = gpuActive && mode !== 'milky';

            materialGroup.set_sensitive(gpuActive);
            frost.set_sensitive(gpuActive && mode === 'frosted');
            glass.set_sensitive(glassActive);
            optics.set_sensitive(glassActive);
            dateMenu.set_sensitive(glassActive);
            liveSceneFps.set_sensitive(glassActive);
            panelMenus.set_sensitive(gpuActive);
            dock.set_sensitive(gpuActive);
        };
        syncModeControls();
        for (const key of ['glass-style', 'renderer-backend', 'renderer-runtime-status'])
            settings.connect('changed::' + key, syncModeControls);

        // VLIQ intentionally exposes only the curated controls above.
        // The vendored renderer's duplicate developer-oriented pages stay
        // hidden so Preferences remains compact and product-focused.
    }
}
