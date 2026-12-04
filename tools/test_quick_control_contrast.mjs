import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const css = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/runtime.css', import.meta.url), 'utf8');

// Exercise the stylesheet cascade on GNOME 50's actual QuickSlider topology:
// quick-slider > StBoxLayout > icon-button.flat / slider-bin / icon-button.flat.
// Both buttons contain StIcon; keyboard focus belongs to slider-bin.
// https://gitlab.gnome.org/GNOME/gnome-shell/-/blob/50.1/js/ui/quickSettings.js
// The native paint fixture represents the opaque circles in the reported
// light/dark theme. It deliberately includes every button interaction state.
function nativeTheme(fill) {
    return `
        .quick-settings .icon-button.flat,
        .quick-settings .icon-button.flat:hover,
        .quick-settings .icon-button.flat:focus,
        .quick-settings .icon-button.flat:active,
        .quick-settings .icon-button.flat:checked,
        .quick-settings .icon-button.flat:insensitive {
            background-color: ${fill};
            background-image: none;
            border-color: ${fill};
            border-width: 1px;
            border-radius: 999px;
            box-shadow: inset 0 0 0 1px ${fill};
            padding: 6px;
            min-height: 16px;
        }
        .quick-slider .slider-bin:focus {
            box-shadow: inset 0 0 0 2px -st-accent-color;
        }
    `;
}

function actor(type, classes, parent = null, states = []) {
    return {type, classes: new Set(classes.split(/\s+/).filter(Boolean)),
        parent, states: new Set(states)};
}

// A small cascade evaluator for St's class/type/pseudo/descendant selectors.
// This uses the complete production stylesheet, including later overrides;
// testing the presence of a selector alone misses the reported ink conflict.
function matchesCompound(node, compound) {
    if (!node)
        return false;
    // GNOME 50.1 src/st/st-theme.c::pseudo_class_add_sel_matches_style
    // compares the pseudo-class name with the actor's pseudo-class list.
    // A functional selector such as :not(...) is not browser negation.
    // Never let a browser-style evaluator certify such an override.
    if (/:[-\w]+\(/.test(compound))
        return false;
    const type = compound.match(/^[\w-]+/);
    if (type && type[0] !== node.type)
        return false;
    const remainder = compound.replace(/^[\w*-]+/, '');
    const terms = [...remainder.matchAll(/([.#:])([\w-]+)/g)];
    if (terms.map(term => term[0]).join('') !== remainder)
        return false;
    return terms.every(([, prefix, name]) => prefix === '.'
        ? node.classes.has(name)
        : prefix === ':' ? node.states.has(name) : node.id === name);
}

function matchesSelector(node, selector) {
    const parts = selector.replace(/>/g, ' > ').trim().split(/\s+/);
    function matchAt(current, index) {
        if (!matchesCompound(current, parts[index]))
            return false;
        if (index === 0)
            return true;
        if (parts[index - 1] === '>')
            return matchAt(current.parent, index - 2);
        for (let parent = current.parent; parent; parent = parent.parent) {
            if (matchAt(parent, index - 1))
                return true;
        }
        return false;
    }
    return matchAt(node, parts.length - 1);
}

function specificity(selector) {
    // Only supported, non-functional selectors reach cascade matching.
    return [
        (selector.match(/#[\w-]+/g) ?? []).length,
        (selector.match(/[.:][\w-]+/g) ?? []).length,
        selector.split(/[\s>]+/).filter(part => /^[a-zA-Z]/.test(part)).length,
    ];
}

function rules(source) {
    source = source.replace(/\/\*[\s\S]*?\*\//g, '');
    return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => {
        const declarations = [...body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)]
            .map(([, key, value]) => ({key,
                value: value.replace(/\s*!important\s*$/, '').trim(),
                important: /!important\s*$/.test(value)}));
        return selectors.split(',').map(selector => ({selector: selector.trim(),
            weight: specificity(selector), declarations}));
    });
}

function computed(node, stylesheet) {
    const winners = new Map();
    for (let order = 0; order < stylesheet.length; order++) {
        const rule = stylesheet[order];
        if (!matchesSelector(node, rule.selector))
            continue;
        for (const declaration of rule.declarations) {
            const weight = [Number(declaration.important), ...rule.weight, order];
            const previous = winners.get(declaration.key);
            const difference = previous
                ? weight.map((value, i) => value - previous.weight[i]).find(value => value !== 0)
                : 1;
            if (difference === undefined || difference > 0)
                winners.set(declaration.key, {...declaration, weight});
        }
    }
    const result = Object.fromEntries([...winners].map(([key, value]) => [key, value.value]));
    if ((!result.color || result.color === 'inherit') && node.parent)
        result.color = computed(node.parent, stylesheet).color;
    return result;
}

function menu(fallback, {milky = false, native = false} = {}) {
    const stage = actor('StWidget', [milky ? 'vliq-global-milky' : '',
        native ? 'vliq-native-css vliq-native-css-dark' : ''].join(' '));
    const root = actor('StWidget', native ? ''
        : `vliq-liquid-quick-menu-root vliq-quick-foreground-${fallback}`, stage);
    const box = actor('StBoxLayout', native ? 'quick-settings'
        : `vliq-liquid-popup-content quick-settings vliq-quick-foreground-${fallback}`, root);
    const grid = actor('StWidget', 'quick-settings-grid', box);
    return {root, box, grid};
}

for (const fill of ['#ffffff', '#36373b']) {
    const sheet = rules(nativeTheme(fill) + css);
    const {grid} = menu('dark');
    const slider = actor('StWidget', 'quick-slider vliq-quick-card-text-dark', grid);
    const row = actor('StBoxLayout', '', slider);
    for (const states of [[], ['hover'], ['active'], ['checked'], ['insensitive'],
        ['focus'], ['hover', 'focus'], ['active', 'focus']]) {
        const button = actor('StButton', 'icon-button flat', row, states);
        const paint = computed(button, sheet);
        assert.equal(paint['background-color'], 'transparent',
            `${fill} native slider circle is cleared in ${states.join('+') || 'idle'}`);
        assert.equal(paint['border-color'], 'transparent');
        assert.equal(paint['background-image'], 'none');
        assert.equal(paint['box-shadow'], states.includes('focus')
            ? 'inset 0 0 0 2px -st-accent-color' : 'none');
        assert.equal(paint.padding, '6px', 'native button hit target is preserved');
        assert.equal(paint['min-height'], '16px');
        assert.equal(paint['border-width'], '1px');
        assert.equal(paint['border-radius'], '999px');
        assert.equal(computed(actor('StIcon', '', button), sheet).color, '#32343b');
    }
    assert.equal(computed(slider, sheet)['background-color'], 'rgba(219, 223, 229, 0.18)',
        'the existing translucent slider card keeps owning the surface');
    const bin = actor('StBin', 'slider-bin', row, ['focus']);
    assert.equal(computed(bin, sheet)['box-shadow'], 'inset 0 0 0 2px -st-accent-color',
        'the actual GNOME keyboard focus actor retains a visible ring');

    const native = menu('light', {native: true});
    const nativeSlider = actor('StWidget', 'quick-slider', native.grid);
    const nativeButton = actor('StButton', 'icon-button flat', nativeSlider);
    assert.equal(computed(nativeButton, sheet)['background-color'], fill,
        'the GPU glass override cannot repaint the native CSS backend');
    const nativeMilky = menu('dark', {native: true, milky: true});
    const milkySlider = actor('StWidget', 'quick-slider', nativeMilky.grid);
    const milkyButton = actor('StButton', 'icon-button flat', milkySlider, ['focus']);
    assert.equal(computed(milkyButton, sheet)['background-color'], 'transparent',
        'fixed-white native Milky cannot retain a dark circle behind its dark glyph');
    assert.equal(computed(milkyButton, sheet)['box-shadow'], 'inset 0 0 0 2px -st-accent-color');
    assert.equal(computed(actor('StIcon', '', milkyButton), sheet).color, '#32343b');
}

const sheet = rules(css);
const pending = menu('light');
pending.box.classes.add('vliq-quick-first-paint');
assert.equal(computed(pending.box, sheet)['background-color'], 'rgba(28, 30, 35, 0.88)',
    'light foreground gets a dark body until the first actual GPU composite');
pending.box.classes.delete('vliq-quick-first-paint');
assert.equal(computed(pending.box, sheet)['background-color'], 'transparent',
    'first-paint fallback cannot recolor the finished glass material');
const pendingLight = menu('dark');
pendingLight.box.classes.add('vliq-quick-first-paint');
assert.equal(computed(pendingLight.box, sheet)['background-color'], 'rgba(231, 235, 244, 0.52)',
    'the existing light fallback keeps its accepted material');

// The worst bright wallpaper plus the strongest existing pressed-card sheen
// still leaves >= 4.5:1 contrast for the dark fallback's light text.
const luminance = rgb => rgb.map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
const body = [28, 30, 35].map(value => value * 0.88 + 255 * 0.12);
const pressed = [219, 223, 229].map((value, index) => value * 0.27 + body[index] * 0.73);
assert.ok((luminance([249, 246, 242]) + 0.05) / (luminance(pressed) + 0.05) >= 4.5);

for (const [polarity, ink, fallback] of [
    ['light', '#F9F6F2', 'dark'], ['dark', '#32343b', 'light'],
]) {
    const {root, grid} = menu(fallback);
    const tile = actor('StButton', `quick-toggle vliq-quick-card-text-${polarity} vliq-quick-active`,
        grid, ['checked']);
    for (const [type, klass] of [['StLabel', 'quick-toggle-title'], ['StIcon', 'quick-toggle-icon']]) {
        assert.equal(computed(actor(type, klass, tile), sheet).color, ink,
            'a checked card uses its sampled ink over the opposite menu fallback');
    }
    const expanded = actor('StBoxLayout', `quick-toggle-menu vliq-quick-card-text-${polarity}`, root);
    const selected = actor('StButton', 'popup-menu-item vliq-quick-active', expanded, ['checked']);
    assert.equal(computed(actor('StLabel', '', selected), sheet).color, ink,
        'the sibling expanded menu keeps sampled ink on selected rows');
    assert.equal(computed(actor('StIcon', 'popup-menu-ornament', selected), sheet).color, ink);
    const slider = actor('StWidget', `quick-slider vliq-quick-card-text-${polarity}`, grid);
    const track = computed(actor('StDrawingArea', 'slider', slider), sheet);
    for (const property of ['color', '-barlevel-active-background-color',
        '-barlevel-active-border-color', '-barlevel-overdrive-color', '-slider-handle-border-color']) {
        assert.equal(track[property], ink, `slider ${property} follows its sampled card`);
    }
}

// A Milky mode switch can leave an old sampled class until the actor rescan.
// Its fixed white material must still enforce dark glyphs/handles immediately.
const milky = menu('dark', {milky: true});
const staleCard = actor('StWidget', 'quick-slider vliq-quick-card-text-light', milky.grid);
assert.equal(computed(actor('StIcon', '', staleCard), sheet).color, '#32343b');
assert.equal(computed(actor('StDrawingArea', 'slider', staleCard), sheet)
    ['-barlevel-active-background-color'], '#32343b');
const staleExpanded = actor('StBoxLayout', 'quick-toggle-menu vliq-quick-card-text-light', milky.root);
assert.equal(computed(actor('StLabel', '', staleExpanded), sheet).color, '#32343b');

console.log('Quick Settings native button paint, sampled ink precedence, slider focus and Milky contrast PASS.');

/* Exercise the full stylesheet on native status actors, not just the
 * presence of a selector. Colored application icons remain untouched. */
function testBottomTaskbarContrast(css) {
    const theme = `
        #panel #panelRight .panel-button StIcon,
        #panel #panelRight .panel-button:hover StIcon,
        #panel #panelRight .panel-button:focus StIcon,
        #panel #panelRight .panel-button:active StIcon,
        #panel #panelRight .panel-button:checked StIcon,
        #panel #panelRight .clock-display .clock { color: #ffffff; }
        .vliq-taskbar-app-button StIcon { color: #123456; }
    `;
    const sheet = rules(theme + css);
    const cases = [
        ['native light', 'vliq-native-css', 'vliq-status-ink-light', '#32343b'],
        ['native dark fallback', 'vliq-native-css vliq-native-css-dark', '', '#F9F6F2'],
        ['native Dark Style dark bar', 'vliq-native-css vliq-native-css-dark vliq-native-taskbar-dark', 'vliq-system-dark-taskbar vliq-status-ink-dark', '#F9F6F2'],
        ['native dark transition with stale light class', 'vliq-native-css vliq-native-css-dark vliq-native-taskbar-dark', 'vliq-system-dark-taskbar vliq-status-ink-light', '#F9F6F2'],
        ['native Milky', 'vliq-native-css vliq-native-css-dark vliq-global-milky', 'vliq-status-ink-light', '#32343b'],
        ['GPU bright sample', '', 'vliq-status-ink-dark', '#32343b'],
        ['GPU dark sample', '', 'vliq-status-ink-light', '#F9F6F2'],
        ['GPU Dark Style dark bar', '', 'vliq-system-dark-taskbar vliq-status-ink-light', '#F9F6F2'],
        ['GPU Dark Style stale ink', '', 'vliq-system-dark-taskbar vliq-status-ink-dark', '#F9F6F2'],
        ['GPU Dark Style shader ready', '', 'vliq-system-dark-taskbar vliq-top-header-ready vliq-status-ink-dark', '#F9F6F2'],
        ['GPU Dark Style shader attached', '', 'vliq-system-dark-taskbar vliq-bottom-taskbar-glass-attached vliq-status-ink-dark', '#F9F6F2'],
        ['GPU Dark Style attached and ready', '', 'vliq-system-dark-taskbar vliq-top-header-ready vliq-bottom-taskbar-glass-attached vliq-status-ink-dark', '#F9F6F2'],
        ['GPU Milky', 'vliq-global-milky', 'vliq-status-ink-light', '#32343b'],
    ];
    for (const [name, hostClasses, panelClasses, ink] of cases) {
        const host = actor('StWidget', hostClasses);
        const panel = actor('StWidget', 'vliq-liquid-top-panel vliq-full-header vliq-bottom-taskbar ' + panelClasses, host);
        panel.id = 'panel';
        const right = actor('StBoxLayout', '', panel);
        right.id = 'panelRight';
        const left = actor('StBoxLayout', '', panel);
        left.id = 'panelLeft';
        const activities = actor('StButton', 'panel-button', left);
        activities.id = 'panelActivities';
        const launcher = actor('StButton', 'vliq-taskbar-launcher', panel);
        const app = actor('StButton', 'vliq-taskbar-app-button', panel);
        for (const states of [[], ['hover'], ['focus'], ['active'], ['checked'], ['hover', 'focus']]) {
            for (const id of ['', 'panelQuickSettings']) {
                const quick = actor('StButton', 'panel-button quick-settings vliq-status-ink-light', right, states);
                quick.id = id;
                const group = actor('StBoxLayout', '', quick);
                assert.equal(computed(actor('StIcon', 'system-status-icon', group), sheet).color, ink, name + ' Quick Settings ' + states);
                assert.equal(computed(actor('StLabel', '', group), sheet).color, ink, name + ' status label ' + states);
            }
            const date = actor('StButton', 'panel-button clock-display', right, states);
            const clock = actor('StLabel', 'clock', actor('StBoxLayout', 'clock-display-box', date));
            assert.equal(computed(clock, sheet).color, ink, name + ' clock ' + states);
        }
        assert.equal(computed(actor('StIcon', '', launcher), sheet).color, ink, name + ' launcher');
        assert.equal(computed(actor('StWidget', 'workspace-dot', activities), sheet)['background-color'], ink, name + ' workspace');
        assert.equal(computed(actor('StIcon', '', app), sheet).color, '#123456', name + ' app icon');
        if (panelClasses.includes('vliq-system-dark-taskbar')) {
            assert.equal(computed(panel, sheet)['background-color'], 'rgba(29,31,35,0.98)', name);
            assert.equal(computed(actor('StWidget', 'vliq-taskbar-running-dot', app), sheet)['background-color'], ink, name + ' running dot');
        }
        if (hostClasses.includes('vliq-global-milky'))
            assert.equal(computed(panel, sheet)['background-color'], 'rgba(245,249,255,0.60)', name + ' Milky background');
        if (hostClasses.includes('vliq-native-taskbar-dark')) {
            const popup = actor('StBoxLayout', 'popup-menu-content quick-settings', host);
            assert.equal(computed(popup, sheet)['background-color'], 'rgba(29, 31, 35, 0.97)', 'Native Dark Quick Settings background stays unchanged');
            assert.equal(computed(actor('StLabel', '', popup), sheet).color, '#F9F6F2', 'Native Dark Quick Settings text stays unchanged');
        }
    }
}
assert.equal(matchesCompound(actor('StWidget', 'vliq-native-css'), '.vliq-native-css:not(.vliq-global-milky)'), false,
    'St does not implement functional negation');
testBottomTaskbarContrast(css);
console.log('Bottom Taskbar foreground cascade across both renderers PASS.');

const dotMethod = (await readFile(new URL('../gnome-shell/vliq@wonderer.tech/bottomTaskbar.js', import.meta.url), 'utf8'))
    .split('    _readRunningDotInk() {')[1].split('    _syncRunningDotInk() {')[0];
const readDotInk = new Function('Main', 'return function() {' + dotMethod)({});
for (const [hostClasses, panelClasses, ink] of [
    ['vliq-native-css', 'vliq-status-ink-light', '#32343b'],
    ['vliq-native-css vliq-native-css-dark', 'vliq-system-dark-taskbar vliq-status-ink-dark', '#F9F6F2'],
    ['vliq-native-css vliq-native-css-dark vliq-global-milky', 'vliq-system-dark-taskbar', '#32343b'],
    ['', 'vliq-system-dark-taskbar', '#F9F6F2'],
    ['', 'vliq-status-ink-light', '#F9F6F2'],
]) {
    const classes = value => ({has_style_class_name: name => value.split(' ').includes(name)});
    assert.equal(readDotInk.call({_panel: classes(panelClasses), _layout: {uiGroup: classes(hostClasses)}}), ink);
}
