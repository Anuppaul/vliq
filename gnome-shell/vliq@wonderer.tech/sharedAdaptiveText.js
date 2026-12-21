import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    GLASS_TEXT_PALETTE,
} from './glassMaterialSystem.js';

const TEXT_LIGHT_CLASS = 'vliq-shared-text-light';
const TEXT_DARK_CLASS = 'vliq-shared-text-dark';

const SHELL_CARD_CLASS = 'vliq-liquid-shell-card';
const POPUP_CLASS = 'vliq-liquid-popup-content';
const SEARCH_PROVIDER_CLASS = 'search-section-content';
const SPOTLIGHT_SEARCH_CLASS =
    'vliq-spotlight-glass-entry';

const SCAN_INTERVAL_US = 1000000;
const FRAME_TICK_GATE_US = 250000;
const SURFACE_SAMPLE_INTERVAL_US = 1800000;
const PANEL_SAMPLE_INTERVAL_US = 3200000;
const SAMPLE_GRID = 24;
const SWITCH_ADVANTAGE = 1.18;
const MIN_READABLE_CONTRAST = 4.5;

const LIGHT_TEXT = GLASS_TEXT_PALETTE.light;
const DARK_TEXT = GLASS_TEXT_PALETTE.dark;

function classesOf(actor) {
    return String(
        actor?.get_style_class_name?.() ??
        actor?.style_class ??
        ''
    ).split(/\s+/).filter(Boolean);
}

function finiteRect(rect) {
    return (
        Array.isArray(rect) &&
        rect.length >= 4 &&
        rect.every(Number.isFinite) &&
        rect[2] > 1 &&
        rect[3] > 1
    );
}

function clampNumber(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function srgbToLinear(channel) {
    const n = channel / 255;
    return n <= 0.04045
        ? n / 12.92
        : Math.pow((n + 0.055) / 1.055, 2.4);
}

function rgbLuminance(r, g, b) {
    return (
        0.2126 * srgbToLinear(r) +
        0.7152 * srgbToLinear(g) +
        0.0722 * srgbToLinear(b)
    );
}

function hexLuminance(hex) {
    const value = Number.parseInt(hex.slice(1), 16);
    return rgbLuminance(
        (value >> 16) & 255,
        (value >> 8) & 255,
        value & 255
    );
}

function trimmedMean(values, trimRatio = 0.30) {
    if (!values.length)
        return null;

    const sorted = values.slice().sort((a, b) => a - b);
    const trim = Math.min(
        Math.floor(sorted.length * trimRatio),
        Math.floor((sorted.length - 1) / 2)
    );

    let sum = 0;
    for (let i = trim; i < sorted.length - trim; i++)
        sum += sorted[i];

    return sum / Math.max(
        1,
        sorted.length - trim * 2
    );
}

function contrastRatio(a, b) {
    return (
        (Math.max(a, b) + 0.05) /
        (Math.min(a, b) + 0.05)
    );
}

function hasPseudo(actor, name) {
    try {
        return Boolean(
            actor?.has_style_pseudo_class?.(name)
        );
    } catch {
        return false;
    }
}

const LIGHT_LUMA = hexLuminance(LIGHT_TEXT);
const DARK_LUMA = hexLuminance(DARK_TEXT);

const SEMANTIC_CLASS_FRAGMENTS = Object.freeze([
    'error',
    'warning',
    'critical',
    'success',
    'destructive',
    'suggested',
    'accent',
    'calendar-today',
    'semantic-tint',
]);

export class SharedAdaptiveTextManager {
    constructor(params) {
        this._vendor = params.vendor;

        this._enabled = false;
        this._screenshot = null;

        this._targets = new Map();
        this._styledActors = new Map();
        this._statusIconRoot = null;
        this._statusClusterRoot = null;

        this._stageId = 0;
        this._lastTickUs = 0;
        this._lastScanUs = 0;

        // A single screenshot operation at a time for both sampling lanes.
        this._sampleFlight = null;
        this._sampleQueue = new Set();
        this._lastSurfaceSampleUs = 0;
        this._lastPanelSampleUs = 0;

        this._surfaceGeneration = 0;
        this._panelGeneration = 0;
    }

    setup() {
        if (this._enabled)
            return;

        this._enabled = true;
        this._scan(true);

        // Keep sampling aligned with the compositor's frame boundary. The
        // cadence checks inside _tick() make this callback effectively a cheap
        // timestamp test on ordinary frames, while screenshots never start
        // from an arbitrary GLib timeout in the middle of pointer/input work.
        this._stageId = global.stage.connect(
            'before-update',
            () => this._tick()
        );

        console.log(
            '[VLIQ][AdaptiveText] shared Shell text polarity active'
        );
    }

    _isManagedPopup(actor) {
        const classes = classesOf(actor);
        if (!classes.includes(POPUP_CLASS))
            return false;

        // Date Menu + Quick Settings already have finer per-card adaptive
        // foreground sampling. Do not stack a second polarity owner on them.
        return !(
            classes.includes('datemenu-popover') ||
            classes.includes('quick-settings')
        );
    }

    _bottomTaskbarClock() {
        const panel = Main.panel;
        if (!panel || !classesOf(panel).includes('vliq-bottom-taskbar'))
            return null;

        // GNOME Shell 50's DateMenuButton owns a native St.Label named
        // _clockDisplay (also exposed as label_actor). Keep that actor:
        // no duplicate text, no altered menu input or container ownership.
        const dateMenu = panel.statusArea?.dateMenu;
        const label = dateMenu?._clockDisplay ??
            dateMenu?.label_actor ?? null;
        return label instanceof St.Label && label.get_parent()
            ? label : null;
    }

    _isTarget(actor) {
        if (!actor)
            return false;

        if (actor === Main.panel)
            return true;

        const classes = classesOf(actor);

        return (
            classes.includes(SHELL_CARD_CLASS) ||
            classes.includes(SEARCH_PROVIDER_CLASS) ||
            classes.includes(SPOTLIGHT_SEARCH_CLASS) ||
            this._isManagedPopup(actor)
        );
    }

    _scan(force = false) {
        if (!this._enabled)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (
            !force &&
            this._lastScanUs > 0 &&
            nowUs >= this._lastScanUs &&
            nowUs - this._lastScanUs < SCAN_INTERVAL_US
        ) {
            return;
        }
        this._lastScanUs = nowUs;

        const found = new Set();

        if (Main.panel)
            found.add(Main.panel);

        // Give the native clock a dedicated two-color owner, independent of
        // background sampling and the desktop accent.
        const dateClock = this._bottomTaskbarClock();
        if (dateClock)
            found.add(dateClock);

        const walk = actor => {
            // Unmapped branches cannot contribute a visible sample. Revisit
            // them on the next scan after mapping, including overview search.
            if (!actor || actor.mapped === false)
                return;

            const name = actor.get_name() ?? '';
            const spotlightTree =
                name.startsWith(
                    'vliq-spotlight'
                );

            if (
                (
                    name.startsWith('vliq-') &&
                    !spotlightTree
                ) ||
                name.startsWith('lg-')
            ) {
                return;
            }

            if (this._isTarget(actor))
                found.add(actor);

            for (const child of actor.get_children() ?? [])
                walk(child);
        };

        walk(Main.uiGroup);

        for (const [actor] of this._targets) {
            if (found.has(actor))
                continue;
            this._releaseTarget(actor);
        }

        let addedSurface = false;
        let addedPanel = false;

        for (const actor of found) {
            if (this._targets.has(actor))
                continue;

            const kind = actor === Main.panel
                ? 'panel'
                : (actor === dateClock ? 'fixed-clock' : 'surface');

            const state = {useDarkText: null, kind, destroyId: 0};
            this._targets.set(actor, state);
            try {
                state.destroyId = actor.connect('destroy', () => {
                    if (this._targets.get(actor) === state)
                        this._releaseTarget(actor, true);
                });
            } catch {
                this._targets.delete(actor);
                continue;
            }

            if (kind === 'panel')
                addedPanel = true;
            else if (kind === 'surface')
                addedSurface = true;
        }

        // Keep the native clock and status cluster on one panel polarity.
        // The clock is still excluded from screenshot sampling.
        this._syncStatusIconPolarity(this._targets.get(Main.panel)?.useDarkText);
        if (addedSurface)
            this._lastSurfaceSampleUs = 0;
        if (addedPanel)
            this._lastPanelSampleUs = 0;
    }

    _releaseTarget(actor, destroyed = false) {
        const state = this._targets.get(actor);
        if (!state)
            return;
        this._targets.delete(actor);
        if (!destroyed && state.destroyId) {
            try { actor.disconnect(state.destroyId); } catch {}
        }
        this._restoreRoot(actor, destroyed);
    }

    _rootVisible(actor) {
        if (!actor)
            return false;
        try {
            return Boolean(
                actor.visible &&
                actor.mapped &&
                (actor.get_paint_opacity() ?? actor.opacity ?? 255) > 0
            );
        } catch {
            return false;
        }
    }

    _isSemanticText(actor, root) {
        let node = actor;
        let guard = 32;

        while (node && guard-- > 0) {
            if (
                hasPseudo(node, 'default') ||
                hasPseudo(node, 'checked') ||
                hasPseudo(node, 'selected')
            ) {
                return true;
            }

            const classes = classesOf(node);
            if (
                classes.some(name =>
                    SEMANTIC_CLASS_FRAGMENTS.some(fragment =>
                        name.includes(fragment)
                    )
                )
            ) {
                return true;
            }

            if (node === root)
                break;

            node = node.get_parent() ?? null;
        }

        return false;
    }

    _textActors(root) {
        const found = [];
        // Only in Bottom mode: the shared-polarity clock must not be
        // overwritten by the whole-panel contrast sampler.
        const separatelySampledClock =
            root === Main.panel ? this._bottomTaskbarClock() : null;

        const walk = actor => {
            if (!actor || actor === separatelySampledClock)
                return;

            if (
                actor !== root &&
                (
                    actor instanceof St.Label ||
                    actor instanceof St.Entry
                )
            ) {
                if (
                    actor.visible &&
                    !this._isSemanticText(actor, root)
                ) {
                    found.push(actor);
                }
            }

            for (const child of actor.get_children() ?? [])
                walk(child);
        };

        if (root instanceof St.Entry ||
            (root instanceof St.Label && root.visible))
            found.push(root);
        else
            walk(root);

        return found;
    }

    _styleTextActor(actor, root, useDarkText) {
        if (!actor)
            return;

        let state = this._styledActors.get(actor);

        if (!state) {
            state = {
                root,
                originalStyle:
                    actor.get_style?.() ??
                    actor.style ??
                    null,
                useDarkText: null,
                destroyId: 0,
            };
            this._styledActors.set(actor, state);

            try {
                state.destroyId = actor.connect('destroy', () => {
                    this._styledActors.delete(actor);
                });
            } catch {}
        } else {
            state.root = root;
        }

        // Explicit Bottom Taskbar preference wins over adaptive text:
        // ONLY the native Date/Clock uses the fixed two-color palette.
        const color = useDarkText ? DARK_TEXT : LIGHT_TEXT;

        if (state.useDarkText !== useDarkText) {
            try {
                actor.remove_style_class_name?.(
                    TEXT_LIGHT_CLASS
                );
                actor.remove_style_class_name?.(
                    TEXT_DARK_CLASS
                );
                actor.add_style_class_name?.(
                    useDarkText
                        ? TEXT_DARK_CLASS
                        : TEXT_LIGHT_CLASS
                );
            } catch {}

            state.useDarkText = useDarkText;
        }

        // Match the approved Overview caption behavior exactly: apply the
        // black/white decision directly to the text actor. This outranks
        // Yaru/GNOME descendant foreground rules that can otherwise keep
        // theme/accent colours such as green even after our polarity class
        // is correct.
        try {
            const original =
                state.originalStyle ?? '';
            const prefix = original
                ? original.replace(/;\s*$/, '') + '; '
                : '';

            const desiredStyle =
                prefix + 'color: ' + color + (actor === this._bottomTaskbarClock() ? ' !important;' : ';');

            // Sampling unchanged polarity must not trigger another Shell
            // style invalidation. Still correct a later external override.
            const currentStyle =
                actor.get_style?.() ??
                actor.style ??
                null;
            if (currentStyle !== desiredStyle)
                actor.set_style?.(desiredStyle);
        } catch {}
    }

    _syncStatusIconPolarity(useDarkText) {
        const panel = Main.panel;
        const root = panel ?? null;
        if (this._statusIconRoot !== root) {
            this._clearStatusIconPolarity();
            this._statusIconRoot = root;
        }
        if (!root)
            return;
        const host = Main.layoutManager?.uiGroup ?? Main.uiGroup;
        const milky = host?.has_style_class_name?.('vliq-global-milky');
        const bottom = panel.has_style_class_name('vliq-bottom-taskbar');
        // Match the material-specific clock on Bottom, and the fixed black
        // Milky header elsewhere. Otherwise reuse the existing panel sample.
        if (bottom && milky)
            useDarkText = true;
        else if (bottom && host?.has_style_class_name?.('vliq-native-css'))
            useDarkText = !host.has_style_class_name('vliq-native-css-dark');
        else if (bottom && panel.has_style_class_name('vliq-system-dark-taskbar'))
            useDarkText = false;
        else if (bottom)
            useDarkText = useDarkText ?? false;
        else if (milky)
            useDarkText = false;
        const cluster = panel?.statusArea?.quickSettings ?? null;
        if (this._statusClusterRoot !== cluster) {
            this._clearStatusClusterPolarity();
            this._statusClusterRoot = cluster;
        }
        if (useDarkText === null || useDarkText === undefined)
            return;
        const wanted = useDarkText ? 'vliq-status-ink-dark' : 'vliq-status-ink-light';
        const other = useDarkText ? 'vliq-status-ink-light' : 'vliq-status-ink-dark';
        if (root.has_style_class_name?.(other))
            root.remove_style_class_name(other);
        if (!root.has_style_class_name?.(wanted))
            root.add_style_class_name(wanted);
        if (cluster?.has_style_class_name?.(other))
            cluster.remove_style_class_name(other);
        if (!cluster?.has_style_class_name?.(wanted))
            cluster?.add_style_class_name?.(wanted);
        const clock = this._bottomTaskbarClock();
        if (clock)
            this._styleTextActor(clock, clock, useDarkText);
        return useDarkText;
    }

    _clearStatusClusterPolarity() {
        const cluster = this._statusClusterRoot;
        this._statusClusterRoot = null;
        try {
            cluster?.remove_style_class_name?.('vliq-status-ink-dark');
            cluster?.remove_style_class_name?.('vliq-status-ink-light');
        } catch {}
    }

    _clearStatusIconPolarity() {
        this._clearStatusClusterPolarity();
        const root = this._statusIconRoot;
        this._statusIconRoot = null;
        try {
            root?.remove_style_class_name?.('vliq-status-ink-dark');
            root?.remove_style_class_name?.('vliq-status-ink-light');
        } catch {}
    }

    _applyRootPolarity(root, useDarkText) {
        if (!root || useDarkText === null)
            return;

        if (root === Main.panel) {
            const panelPolarity = this._syncStatusIconPolarity(useDarkText);
            if (root.has_style_class_name?.('vliq-bottom-taskbar'))
                useDarkText = panelPolarity ?? useDarkText;
        }

        for (const actor of this._textActors(root))
            this._styleTextActor(
                actor,
                root,
                useDarkText
            );
    }

    _restoreTextActor(actor, state) {
        this._styledActors.delete(actor);
        if (state.destroyId) {
            try { actor.disconnect(state.destroyId); } catch {}
        }

        try {
            actor.remove_style_class_name?.(TEXT_LIGHT_CLASS);
            actor.remove_style_class_name?.(TEXT_DARK_CLASS);
        } catch {}

        try { actor.set_style?.(state.originalStyle ?? null); } catch {}
    }

    _restoreRoot(root, destroyed = false) {
        for (const [actor, state] of this._styledActors) {
            if (state.root !== root)
                continue;
            if (destroyed && actor === root)
                this._styledActors.delete(actor);
            else
                this._restoreTextActor(actor, state);
        }
    }

    _captureFrame(rect, isCurrent = () => true) {
        if (!finiteRect(rect))
            return Promise.resolve(null);

        const [x, y, width, height] = rect;
        const left = Math.max(0, Math.floor(x));
        const top = Math.max(0, Math.floor(y));
        const right = Math.min(
            global.stage.width,
            Math.ceil(x + width)
        );
        const bottom = Math.min(
            global.stage.height,
            Math.ceil(y + height)
        );

        if (right <= left || bottom <= top)
            return Promise.resolve(null);

        if (!this._screenshot)
            this._screenshot = new Shell.Screenshot();

        return new Promise(resolve => {
            let stream = null;

            try {
                stream = Gio.MemoryOutputStream.new_resizable();

                this._screenshot.screenshot_area(
                    left,
                    top,
                    right - left,
                    bottom - top,
                    stream,
                    (object, result) => {
                        try {
                            if (!object)
                                throw new Error(
                                    'null screenshot object'
                                );

                            const [ok] =
                                object.screenshot_area_finish(
                                    result
                                );
                            stream.close(null);

                            // Always finish the native request and close its
                            // output stream, but don't decode obsolete PNGs.
                            if (!ok || !isCurrent()) {
                                resolve(null);
                                return;
                            }

                            const bytes = stream.steal_as_bytes();
                            const input = Gio.MemoryInputStream.new_from_bytes(bytes);
                            let pixbuf;
                            try {
                                pixbuf = GdkPixbuf.Pixbuf.new_from_stream(input, null);
                            } finally {
                                try { input.close(null); } catch {}
                            }

                            if (!pixbuf) {
                                resolve(null);
                                return;
                            }

                            resolve({
                                x: left,
                                y: top,
                                width: pixbuf.get_width(),
                                height: pixbuf.get_height(),
                                stride: pixbuf.get_rowstride(),
                                channels: pixbuf.get_n_channels(),
                                data: pixbuf.get_pixels(),
                            });
                        } catch {
                            try {
                                stream?.close(null);
                            } catch {}
                            resolve(null);
                        }
                    }
                );
            } catch {
                try {
                    stream?.close(null);
                } catch {}
                resolve(null);
            }
        });
    }

    _luminance(frame, rect) {
        if (!frame || !finiteRect(rect))
            return null;

        let [x, y, width, height] = rect;

        const insetX = Math.min(10, width * 0.04);
        const insetY = Math.min(8, height * 0.10);

        x += insetX;
        y += insetY;
        width -= insetX * 2;
        height -= insetY * 2;

        const left = clampNumber(
            Math.floor(x - frame.x),
            0,
            frame.width - 1
        );
        const top = clampNumber(
            Math.floor(y - frame.y),
            0,
            frame.height - 1
        );
        const right = clampNumber(
            Math.ceil(x + width - frame.x),
            left + 1,
            frame.width
        );
        const bottom = clampNumber(
            Math.ceil(y + height - frame.y),
            top + 1,
            frame.height
        );

        if (right <= left || bottom <= top)
            return null;

        const sampleWidth = right - left;
        const sampleHeight = bottom - top;
        const columns = Math.min(sampleWidth, SAMPLE_GRID);
        const rows = Math.min(sampleHeight, SAMPLE_GRID);
        const stepX = sampleWidth / columns;
        const stepY = sampleHeight / rows;

        const values = [];
        const {data, stride, channels} = frame;

        for (let y = 0; y < rows; y++) {
            const row = (top + Math.floor((y + 0.5) * stepY)) * stride;

            for (let x = 0; x < columns; x++) {
                const px = left + Math.floor((x + 0.5) * stepX);
                const offset = row + px * channels;
                let r = data[offset] ?? 0;
                let g = data[offset + 1] ?? 0;
                let b = data[offset + 2] ?? 0;

                if (channels >= 4) {
                    const alpha = data[offset + 3] ?? 255;

                    if (alpha > 0 && alpha < 255) {
                        const inv = 255 / alpha;
                        r = clampNumber(
                            Math.round(r * inv),
                            0,
                            255
                        );
                        g = clampNumber(
                            Math.round(g * inv),
                            0,
                            255
                        );
                        b = clampNumber(
                            Math.round(b * inv),
                            0,
                            255
                        );
                    }
                }

                values.push(
                    rgbLuminance(r, g, b)
                );
            }
        }

        return trimmedMean(values, 0.30);
    }

    _chooseDarkText(target, luminance) {
        if (!Number.isFinite(luminance))
            return null;

        const lightContrast = contrastRatio(
            luminance,
            LIGHT_LUMA
        );
        const darkContrast = contrastRatio(
            luminance,
            DARK_LUMA
        );

        const state = this._targets.get(target);
        const previous = state?.useDarkText ?? null;

        if (previous === null)
            return darkContrast > lightContrast;

        const current =
            previous ? darkContrast : lightContrast;
        const alternative =
            previous ? lightContrast : darkContrast;

        if (
            current < MIN_READABLE_CONTRAST &&
            alternative >= MIN_READABLE_CONTRAST
        ) {
            return !previous;
        }

        if (
            alternative >
            current * SWITCH_ADVANTAGE
        ) {
            return !previous;
        }

        return previous;
    }

    _visibleEntries(kind) {
        const entries = [];

        for (const [actor, state] of this._targets) {
            if (
                state.kind !== kind ||
                !this._rootVisible(actor)
            ) {
                continue;
            }

            // Fixed-clock is deliberately not sampled: its palette is
            // chosen from the taskbar material, not captured pixels. Every other target
            // retains the existing adaptive sampling behavior.
            const rect = this._vendor.getTransformedRect(actor);

            if (!finiteRect(rect))
                continue;

            entries.push({actor, rect, state});
        }

        return entries;
    }

    async _sampleEntries(entries, generation, kind) {
        if (
            !this._enabled ||
            !entries.length
        ) {
            return;
        }

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        for (const {rect} of entries) {
            minX = Math.min(minX, rect[0]);
            minY = Math.min(minY, rect[1]);
            maxX = Math.max(maxX, rect[0] + rect[2]);
            maxY = Math.max(maxY, rect[1] + rect[3]);
        }

        const isCurrent = () => this._enabled && generation === (
            kind === 'panel' ? this._panelGeneration : this._surfaceGeneration
        );
        const frame = await this._captureFrame([
            minX,
            minY,
            maxX - minX,
            maxY - minY,
        ], isCurrent);

        if (!frame || !isCurrent())
            return;

        for (const {actor, rect, state} of entries) {
            // A popup can disappear or be replaced while the GPU capture
            // is pending. Never recolor an actor no longer in this scan.
            if (this._targets.get(actor) !== state || !this._rootVisible(actor))
                continue;
            const luminance =
                this._luminance(frame, rect);
            const useDarkText =
                this._chooseDarkText(
                    actor,
                    luminance
                );

            if (useDarkText === null)
                continue;

            state.useDarkText = useDarkText;

            this._applyRootPolarity(
                actor,
                useDarkText
            );
        }
    }

    _maybeSample(kind, nowUs = GLib.get_monotonic_time()) {
        if (!this._enabled)
            return;
        const panel = kind === 'panel';
        const last = panel ? this._lastPanelSampleUs : this._lastSurfaceSampleUs;
        const interval = panel ? PANEL_SAMPLE_INTERVAL_US : SURFACE_SAMPLE_INTERVAL_US;
        if (last > 0 && nowUs >= last && nowUs - last < interval)
            return;
        // Set deduplicates repeated refreshes without retaining stale actor
        // arrays or screenshot closures. Geometry is read at dispatch time.
        this._sampleQueue.add(kind);
        this._drainSamples();
    }

    _drainSamples() {
        if (!this._enabled || this._sampleFlight)
            return;
        while (this._sampleQueue.size) {
            const kind = this._sampleQueue.values().next().value;
            this._sampleQueue.delete(kind);
            const panel = kind === 'panel';
            const nowUs = GLib.get_monotonic_time();
            const last = panel ? this._lastPanelSampleUs : this._lastSurfaceSampleUs;
            const interval = panel ? PANEL_SAMPLE_INTERVAL_US : SURFACE_SAMPLE_INTERVAL_US;
            if (last > 0 && nowUs >= last && nowUs - last < interval)
                continue;
            // Only scan transformed geometry for a lane that can really run.
            let entries;
            try { entries = this._visibleEntries(kind); } catch { continue; }
            if (panel)
                this._lastPanelSampleUs = nowUs;
            else
                this._lastSurfaceSampleUs = nowUs;
            if (!entries.length)
                continue;
            const generation = panel ? ++this._panelGeneration : ++this._surfaceGeneration;
            const flight = {kind, generation};
            this._sampleFlight = flight;
            this._sampleEntries(entries, generation, kind)
                .catch(() => {})
                .finally(() => {
                    if (this._sampleFlight !== flight)
                        return;
                    this._sampleFlight = null;
                    // A refresh may have invalidated the result but it cannot
                    // release the native screenshot slot before completion.
                    this._drainSamples();
                });
            return;
        }
    }

    _tick() {
        if (!this._enabled)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (
            this._lastTickUs > 0 &&
            nowUs >= this._lastTickUs &&
            nowUs - this._lastTickUs <
                FRAME_TICK_GATE_US
        ) {
            return;
        }
        this._lastTickUs = nowUs;

        this._scan(false);
        this._maybeSample('surface', nowUs);
        this._maybeSample('panel', nowUs);
    }

    refresh() {
        if (!this._enabled)
            return;
        this._surfaceGeneration++;
        this._panelGeneration++;
        // Leave the in-flight native request owned until its callback finishes.
        this._sampleQueue.clear();
        this._lastTickUs = 0;
        this._lastSurfaceSampleUs = 0;
        this._lastPanelSampleUs = 0;
        this._scan(true);

        // Explicit appearance refreshes enqueue both lanes immediately;
        // the shared slot serializes their native screenshot requests.
        this._maybeSample('surface');
        this._maybeSample('panel');
    }

    cleanup() {
        if (!this._enabled)
            return;

        this._enabled = false;
        this._clearStatusIconPolarity();

        if (this._stageId) {
            global.stage.disconnect(
                this._stageId
            );
            this._stageId = 0;
        }

        this._surfaceGeneration++;
        this._panelGeneration++;

        for (const actor of [...this._targets.keys()])
            this._releaseTarget(actor);
        for (const [actor, state] of this._styledActors)
            this._restoreTextActor(actor, state);

        this._screenshot = null;
        this._sampleQueue.clear();
        // Do not clear _sampleFlight: the old native callback owns it until
        // completion, including across cleanup/setup of this manager.
        this._lastScanUs = 0;
        this._lastTickUs = 0;
        this._lastSurfaceSampleUs = 0;
        this._lastPanelSampleUs = 0;

        console.log(
            '[VLIQ][AdaptiveText] stopped'
        );
    }
}
