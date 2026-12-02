// Native Ubuntu Dock controls embedded into VLIQ Preferences.
// These rows bind directly to the installed org.gnome.shell.extensions.
// dash-to-dock schema. They never create a competing VLIQ settings copy,
// mutate settings on page open, or override the native hide/show state machine.
export const UBUNTU_DOCK_SCHEMA =
    'org.gnome.shell.extensions.dash-to-dock';

export function openUbuntuDockSettings(Gio) {
    try {
        const source = Gio.SettingsSchemaSource.get_default();
        const schema = source?.lookup?.(UBUNTU_DOCK_SCHEMA, true);
        return schema
            ? new Gio.Settings({settings_schema: schema})
            : null;
    } catch {
        return null;
    }
}

export function addUbuntuDockPreferences(
    page, Gio, Gtk, Adw, native = openUbuntuDockSettings(Gio)
) {
    const group = (title, description) => {
        const g = new Adw.PreferencesGroup({title, description});
        page.add(g);
        return g;
    };

    if (!native) {
        const unavailable = group(
            'Ubuntu Dock is unavailable',
            'Enable ubuntu-dock@ubuntu.com to manage its native settings here.'
        );
        unavailable.add(new Adw.ActionRow({
            title: 'Native Ubuntu Dock settings not found',
            subtitle:
                'VLIQ does not create a second dock. Install or enable Ubuntu Dock, then reopen Preferences.',
        }));
        return null;
    }

    const schema = native.settings_schema ??
        native.get_property?.('settings-schema') ??
        Gio.SettingsSchemaSource.get_default()?.lookup?.(
            UBUNTU_DOCK_SCHEMA, true
        ) ??
        null;
    const has = key => Boolean(schema?.has_key?.(key));
    const bindSwitch = (g, key, title, subtitle) => {
        if (!has(key))
            return null;
        const row = new Adw.SwitchRow({title, subtitle});
        native.bind(
            key, row, 'active', Gio.SettingsBindFlags.DEFAULT
        );
        g.add(row);
        return row;
    };
    const nativeSpin = (
        g, key, title, subtitle, min, max, step, digits = 0
    ) => {
        if (!has(key))
            return null;

        const isInt = digits === 0;
        const read = () => isInt
            ? native.get_int(key)
            : native.get_double(key);
        const current = read();
        const row = new Adw.SpinRow({
            title, subtitle,
            adjustment: new Gtk.Adjustment({
                // Existing upstream/native values may exceed our preferred
                // UI range. Never clamp/write them just by opening VLIQ.
                lower: Math.min(min, current),
                upper: Math.max(max, current),
                step_increment: step,
                page_increment: step * 5,
                value: current,
            }),
            digits,
        });
        let syncing = false;
        const sync = () => {
            const value = read();
            if (Math.abs(row.value - value) < 0.00001)
                return;
            syncing = true;
            try {
                // External native settings can exceed our preferred range.
                // Expand the adjustment before assigning or GTK will clamp
                // the display and leave it inconsistent with GSettings.
                const adjustment = row.adjustment;
                if (adjustment) {
                    if (value < adjustment.lower)
                        adjustment.lower = value;
                    if (value > adjustment.upper)
                        adjustment.upper = value;
                }
                row.value = value;
            } finally {
                syncing = false;
            }
        };
        row.connect('notify::value', () => {
            if (syncing)
                return;
            const next = isInt
                ? Math.round(row.value)
                : row.value;
            if (Math.abs(read() - next) >= 0.00001) {
                const written = isInt
                    ? native.set_int(key, next)
                    : native.set_double(key, next);
                if (written === false)
                    sync();
            }
        });
        native.connect('changed::' + key, sync);
        g.add(row);
        return row;
    };
    const nativeEnum = (g, key, title, subtitle, options) => {
        if (!has(key))
            return null;
        const row = new Adw.ComboRow({
            title, subtitle,
            model: Gtk.StringList.new(options.map(([, label]) => label)),
        });
        let syncing = false;
        const sync = () => {
            const value = native.get_enum(key);
            const index = options.findIndex(([id]) => id === value);
            if (index < 0)
                return;
            syncing = true;
            try {
                row.selected = index;
            } finally {
                syncing = false;
            }
        };
        sync();
        row.connect('notify::selected', () => {
            if (syncing || row.selected >= options.length)
                return;
            const value = options[row.selected][0];
            if (native.get_enum(key) !== value &&
                native.set_enum(key, value) === false)
                sync();
        });
        native.connect('changed::' + key, sync);
        g.add(row);
        return row;
    };

    const visibility = group(
        'Native Ubuntu Dock — Visibility & Auto-hide',
        'These are Ubuntu Dock’s real settings, shared with system Settings. Intelligent hide (window overlap) and edge auto-hide can both be on. Always visible takes priority; native Ubuntu Dock handles reveal/pressure/animation.'
    );
    const fixed = bindSwitch(
        visibility, 'dock-fixed', 'Always visible',
        'Keep the native dock on screen; disables hide modes.'
    );
    const intelligent = bindSwitch(
        visibility, 'intellihide', 'Intelligent hide',
        'Hide when an applicable window overlaps the dock.'
    );
    const auto = bindSwitch(
        visibility, 'autohide', 'Auto-hide at screen edge',
        'Reveal the dock by approaching the screen edge.'
    );
    const intelligentMode = nativeEnum(
        visibility, 'intellihide-mode', 'Hide when',
        'Choose which windows should trigger intelligent hide.',
        [
            [0, 'Any overlapping window'],
            [1, 'Focused application windows'],
            [2, 'Maximized windows'],
            [3, 'Always-on-top windows'],
        ]
    );
    const pressure = bindSwitch(
        visibility, 'require-pressure-to-show', 'Require edge pressure',
        'When disabled, ordinary pointer dwell can reveal the dock.'
    );
    const threshold = nativeSpin(
        visibility, 'pressure-threshold', 'Pressure threshold',
        'Sensitivity of native edge-pressure reveal.',
        1, 400, 10, 1
    );
    // Native pressure-threshold is a double; preserving that type is more
    // important than suppressing its one decimal place.
    bindSwitch(
        visibility, 'autohide-in-fullscreen',
        'Allow reveal in fullscreen',
        'Use the native auto-hide reveal logic while a window is fullscreen.'
    );
    const showDelay = nativeSpin(
        visibility, 'show-delay', 'Reveal delay (seconds)',
        'Time before edge dwell reveals the dock.',
        0, 2, 0.05, 2
    );
    const hideDelay = nativeSpin(
        visibility, 'hide-delay', 'Hide delay (seconds)',
        'Time before the pointer-leaving dock hides it.',
        0, 2, 0.05, 2
    );
    const animate = nativeSpin(
        visibility, 'animation-time', 'Slide animation (seconds)',
        'Duration of Ubuntu Dock’s own hide/reveal animation.',
        0, 1.5, 0.05, 2
    );
    const manualHide = bindSwitch(
        visibility, 'manualhide', 'Manual hide',
        'Hide the dock entirely until this switch is disabled.'
    );

    if (['dock-fixed', 'manualhide', 'autohide', 'intellihide',
         'require-pressure-to-show'].every(has)) {
        const restore = new Adw.ActionRow({
            title: 'Restore Intelligent Auto-hide',
            subtitle:
                'Unpin dock, enable overlap avoidance and edge reveal, disable manual hide and the pressure barrier.',
        });
        const button = new Gtk.Button({
            label: 'Restore',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        const restoreDescription = restore.subtitle;
        button.connect('clicked', () => {
            // This is an explicit user action, never a silent migration.
            // Batch native GSettings changes to avoid intermediate
            // fixed/manual-hidden states while toggling related controls.
            // delay() is irreversible on a GSettings instance. Never
            // put the live, row-bound instance into delay-apply mode.
            const changes = [
                ['manualhide', false], ['dock-fixed', false],
                ['intellihide', true], ['autohide', true],
                ['require-pressure-to-show', false],
            ];
            let transaction = null;
            try {
                if (changes.some(([key]) => native.is_writable?.(key) === false))
                    throw new Error('One or more native Dock settings are locked');
                const params = {settings_schema: schema};
                if (native.backend)
                    params.backend = native.backend;
                if (native.path)
                    params.path = native.path;
                transaction = new Gio.Settings(params);
                transaction.delay();
                for (const [key, value] of changes) {
                    if (transaction.set_boolean(key, value) === false)
                        throw new Error('Native Dock setting rejected: ' + key);
                }
                transaction.apply();
                restore.subtitle = restoreDescription;
            } catch (error) {
                // Discard staged changes; never apply a half-written profile.
                try { transaction?.revert(); } catch {}
                restore.subtitle = 'Restore failed: ' + (error?.message ?? error);
                console.warn('[VLIQ][DockPreferences] ' + error);
            }
        });
        restore.add_suffix(button);
        restore.activatable_widget = button;
        visibility.add(restore);
    }

    // Dynamic sensitivity only; reading this page never writes a key.
    const syncVisibility = () => {
        const flag = key => has(key) && native.get_boolean(key);
        const always = flag('dock-fixed');
        const hidden = flag('manualhide');
        const canHide = !always && !hidden;
        if (intelligent) intelligent.sensitive = canHide;
        if (auto) auto.sensitive = canHide;
        if (intelligentMode) intelligentMode.sensitive =
            canHide && flag('intellihide');
        if (pressure) pressure.sensitive =
            canHide && flag('autohide');
        if (threshold) threshold.sensitive =
            canHide && flag('autohide') &&
            flag('require-pressure-to-show');
        if (showDelay) showDelay.sensitive =
            canHide && flag('autohide');
        if (hideDelay) hideDelay.sensitive = canHide;
        if (animate) animate.sensitive = true;
        if (fixed) fixed.sensitive = !hidden;
    };
    for (const key of [
        'dock-fixed', 'manualhide', 'autohide', 'intellihide',
        'require-pressure-to-show',
    ]) {
        if (has(key))
            native.connect('changed::' + key, syncVisibility);
    }
    syncVisibility();

    const layout = group(
        'Position, Size & Layout',
        'Ubuntu Dock’s original layout; extended Panel mode remains square and uses VLIQ’s existing panel material.'
    );
    nativeEnum(
        layout, 'dock-position', 'Dock position',
        'Choose the monitor edge used by the native dock.',
        [
            [0, 'Top'], [1, 'Right'],
            [2, 'Bottom'], [3, 'Left'],
        ]
    );
    bindSwitch(
        layout, 'extend-height', 'Panel mode',
        'Extend the dock background across the monitor edge.'
    );
    bindSwitch(
        layout, 'always-center-icons', 'Center icons in panel mode',
        'Center app icons when the native dock is extended.'
    );
    nativeSpin(
        layout, 'dash-max-icon-size', 'Maximum icon size',
        'Native icon size limit in pixels.',
        16, 64, 2
    );
    bindSwitch(
        layout, 'icon-size-fixed', 'Fixed icon sizes',
        'Keep icon sizes fixed when scrolling the dock.'
    );
    nativeSpin(
        layout, 'height-fraction', 'Maximum dock length',
        'Fraction of the display edge the floating dock may occupy.',
        0.2, 1.0, 0.05, 2
    );
    bindSwitch(
        layout, 'multi-monitor', 'Dock on every monitor',
        'Display a native dock on each connected monitor.'
    );
    bindSwitch(
        layout, 'custom-theme-shrink', 'Compact icon spacing',
        'Use Ubuntu Dock’s compact native icon spacing.'
    );

    const apps = group(
        'Applications & Content',
        'Control which native Ubuntu Dock icons appear. VLIQ’s own Orb app source remains separate.'
    );
    for (const [key, title, subtitle] of [
        ['show-favorites', 'Show favorites', 'Display pinned applications.'],
        ['show-running', 'Show running apps', 'Display currently running applications.'],
        ['show-trash', 'Show Trash', 'Keep a Trash icon on the dock.'],
        ['show-mounts', 'Show removable drives', 'Show mounted drives and volumes.'],
        ['show-mounts-network', 'Show network drives', 'Include available network volumes.'],
        ['show-show-apps-button', 'Show Applications button',
            'Display the native Show Apps launcher.'],
        ['show-windows-preview', 'Native window previews',
            'Control Ubuntu Dock’s native window list previews, not VLIQ’s hover mini preview.'],
        ['isolate-workspaces', 'Limit apps to current workspace',
            'Only show windows from the current workspace.'],
        ['isolate-monitors', 'Limit apps to current monitor',
            'Only show windows from the dock’s monitor.'],
    ]) {
        bindSwitch(apps, key, title, subtitle);
    }

    const interactions = group(
        'Actions & Indicators',
        'Ubuntu Dock’s built-in icon behavior and native running indicators.'
    );
    nativeEnum(
        interactions, 'click-action', 'Click on a running application',
        'Uses Ubuntu Dock’s native click action.',
        [
            [0, 'Do nothing'], [1, 'Minimize'], [2, 'Launch new window'],
            [3, 'Cycle windows'], [4, 'Minimize or Overview'],
            [5, 'Window previews'], [6, 'Minimize or previews'],
            [7, 'Focus or previews'], [8, 'Focus or app spread'],
            [9, 'Focus, minimize or previews'],
            [10, 'Focus, minimize or app spread'], [11, 'Quit'],
        ]
    );
    nativeEnum(
        interactions, 'scroll-action', 'Scroll over the dock',
        'Choose Ubuntu Dock’s native wheel action.',
        [
            [0, 'Do nothing'], [1, 'Cycle windows'],
            [2, 'Switch workspace'],
        ]
    );
    nativeEnum(
        interactions, 'running-indicator-style',
        'Running app indicators',
        'Native indicator shape; VLIQ keeps its existing glass styling.',
        [
            [0, 'Default'], [1, 'Dots'], [2, 'Squares'],
            [3, 'Dashes'], [4, 'Segmented'], [5, 'Solid'],
            [6, 'Ciliora'], [7, 'Metro'], [8, 'Binary'], [9, 'Dot'],
        ]
    );
    bindSwitch(
        interactions, 'hot-keys', 'Super + number shortcuts',
        'Launch or switch dock apps with Super+1 through Super+9.'
    );
    bindSwitch(
        interactions, 'show-dock-urgent-notify', 'Reveal for urgent apps',
        'Let Ubuntu Dock appear for urgent native app notifications.'
    );

    return native;
}
