import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Native GNOME 50 Date/Clock uses the fixed two-color material palette.
// It must not participate in background screenshot sampling.
// Exercise the real adaptive-text class without requiring a compositor.
const source = (await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/sharedAdaptiveText.js',
    import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\s*$/gm, '')
    .replace(/^export\s+/gm, '');

let monotonic = 1_000_000;
const GLib = {get_monotonic_time: () => ++monotonic};
class Actor {
    constructor({name = '', classes = '', rect = [0, 0, 100, 40]} = {}) {
        this.name = name;
        this.classes = new Set(classes.split(' ').filter(Boolean));
        this.rect = rect;
        this.visible = true;
        this.mapped = true;
        this.opacity = 255;
        this.style = null;
        this.children = [];
        this.parent = null;
        this.handlers = new Map();
        this.nextSignalId = 0;
    }
    add_child(actor) {this.children.push(actor); actor.parent = this;}
    get_children() {return this.children;}
    get_parent() {return this.parent;}
    get_name() {return this.name;}
    get_style_class_name() {return [...this.classes].join(' ');}
    has_style_class_name(name) {return this.classes.has(name);}
    add_style_class_name(name) {this.classes.add(name);}
    remove_style_class_name(name) {this.classes.delete(name);}
    get_style() {return this.style;}
    set_style(style) {this.style = style;}
    get_paint_opacity() {return 255;}
    connect(_signal, handler) {
        const id = ++this.nextSignalId;
        this.handlers.set(id, handler);
        return id;
    }
    disconnect(id) {assert.ok(this.handlers.delete(id));}
    has_style_pseudo_class() {return false;}
}
class Label extends Actor {}
class Entry extends Actor {}
const St = {Label, Entry};
const panel = new Actor({
    name: 'panel', classes: 'vliq-bottom-taskbar',
    rect: [0, 1040, 1920, 40],
});
const otherLabel = new Label({
    classes: 'native-indicator-label',
    rect: [20, 1046, 90, 22],
});
const right = new Actor();
const dateButton = new Actor({
    classes: 'panel-button clock-display',
    rect: [1670, 1040, 175, 40],
});
const clock = new Label({
    classes: 'clock', rect: [1685, 1046, 142, 22],
});
panel.add_child(otherLabel);
panel.add_child(right);
right.add_child(dateButton);
dateButton.add_child(clock);
const uiGroup = new Actor();
uiGroup.add_child(panel);
const Main = {
    panel,
    uiGroup,
    layoutManager: {uiGroup},
};
panel.statusArea = {
    dateMenu: {
        _clockDisplay: clock,
        label_actor: clock,
        container: dateButton,
    },
};
const vendor = {getTransformedRect: actor => actor.rect};
const SharedAdaptiveTextManager = new Function(
    'GLib', 'St', 'Main', 'GLASS_TEXT_PALETTE', 'console',
    source + '\nreturn SharedAdaptiveTextManager;'
)(GLib, St, Main,
    {light: '#F9F6F2', dark: '#19171D'}, console);

const manager = new SharedAdaptiveTextManager({vendor});
manager._enabled = true;
const hidden = new Actor();
hidden.mapped = false;
let visits = 0;
hidden.get_children = () => { visits++; return []; };
uiGroup.add_child(hidden);
manager._scan(true);
assert.equal(visits, 0, 'unmapped actor trees are skipped');
hidden.mapped = true;
manager._scan(true);
assert.equal(visits, 1, 'newly mapped trees are rediscovered');
manager._scan(true);
assert.ok(manager._targets.has(panel), 'native panel stays a target');
assert.ok(manager._targets.has(clock), 'right-hand native clock has local target');
assert.equal(manager._targets.get(clock).kind, 'fixed-clock',
    'clock must not be subject to contrast sampling');
assert.deepEqual(manager._textActors(panel), [otherLabel],
    'whole-panel sampling must not overwrite local clock polarity');
assert.deepEqual(manager._textActors(clock), [clock],
    'clock is styled directly, not by reparenting or a duplicate label');

assert.ok(!manager._visibleEntries('surface')
    .some(entry => entry.actor === clock),
    'clock is excluded from adaptive screenshots');
assert.match(clock.style, /color: #F9F6F2 !important;/,
    'clock is pure white immediately when Bottom Taskbar becomes active');

// A thin 1920px panel should not sample every column just because the
// height is small. A uniform background must retain its exact polarity.
const panelPixels = {
    x: 0, y: 1040, width: 1920, height: 40, stride: 1920 * 3,
    channels: 3,
};
let panelReads = 0;
panelPixels.data = new Proxy({}, {get() {panelReads++; return 255;}});
assert.equal(manager._luminance(panelPixels, panel.rect), 1);
assert.ok(panelReads <= 24 * 24 * 3,
    `panel contrast sampling exceeded its pixel budget: ${panelReads} reads`);

manager._applyRootPolarity(panel, false);
assert.match(otherLabel.style, /color: #F9F6F2;/);
assert.match(clock.style, /color: #F9F6F2 !important;/,
    'whole-panel styling must not turn the clock dark');

// Simulate a different theme or an external restyle while taskbar is active.
clock.set_style('color: #000000;');
manager._scan(true);
assert.match(clock.style, /color: #F9F6F2 !important;/,
    'next scan restores white even when an external theme sets black');
uiGroup.classes.add('vliq-global-milky');
manager._scan(true);
assert.match(clock.style, /color: #19171D !important;/,
    'white Milky bar uses dark clock ink');
assert.ok(panel.classes.has('vliq-status-ink-dark'));
uiGroup.classes.delete('vliq-global-milky');
manager._scan(true);
assert.match(clock.style, /color: #F9F6F2 !important;/);

// Native startup/renderer handoff must never reuse a stale GPU foreground.
uiGroup.classes.add('vliq-native-css');
manager._applyRootPolarity(panel, false);
assert.match(clock.style, /color: #19171D !important;/,
    'native light material ignores a previous light GPU sample');
assert.match(otherLabel.style, /color: #19171D;/,
    'panel labels follow the same resolved material polarity');
uiGroup.classes.add('vliq-native-css-dark');
manager._applyRootPolarity(panel, true);
assert.match(clock.style, /color: #F9F6F2 !important;/,
    'native dark fallback uses light foreground');
panel.classes.add('vliq-system-dark-taskbar');
manager._applyRootPolarity(panel, false);
assert.match(clock.style, /color: #F9F6F2 !important;/,
    'native Dark Style uses light ink even with a stale GPU polarity');
assert.match(otherLabel.style, /color: #F9F6F2;/);
assert.ok(panel.classes.has('vliq-status-ink-light'));
uiGroup.classes.add('vliq-global-milky');
manager._applyRootPolarity(panel, false);
assert.match(clock.style, /color: #19171D !important;/,
    'Milky retains the fixed white bar and dark ink');
uiGroup.classes.delete('vliq-global-milky');
panel.classes.delete('vliq-system-dark-taskbar');
uiGroup.classes.delete('vliq-native-css-dark');
uiGroup.classes.delete('vliq-native-css');
panel.classes.add('vliq-system-dark-taskbar');
manager._applyRootPolarity(panel, true);
assert.match(clock.style, /color: #F9F6F2 !important;/,
    'GPU dark material ignores stale bright backdrop samples');
assert.match(otherLabel.style, /color: #F9F6F2;/);
assert.ok(panel.classes.has('vliq-status-ink-light'));
panel.classes.delete('vliq-system-dark-taskbar');
manager._applyRootPolarity(panel, true);
assert.match(clock.style, /color: #19171D !important;/,
    'a bright GPU sample uses dark clock foreground');
manager._applyRootPolarity(panel, false);
assert.match(clock.style, /color: #F9F6F2 !important;/,
    'a dark GPU sample uses light clock foreground');

// Switching back to Full Header must release local ownership and restore
// the original style; the normal panel polarity then owns the date again.
panel.classes.delete('vliq-bottom-taskbar');
manager._scan(true);
assert.ok(!manager._targets.has(clock));
assert.equal(clock.style, null,
    'leaving Bottom mode restores original GNOME clock style');
assert.equal(clock.handlers.size, 0,
    'restored actors release their destroy listeners');
assert.ok(!clock.classes.has('vliq-shared-text-light'));
assert.deepEqual(manager._textActors(panel), [otherLabel, clock]);
manager._applyRootPolarity(panel, true);
assert.match(clock.style, /color: #19171D;/,
    'normal header returns to full-panel adaptive text');
assert.equal(clock.handlers.size, 1,
    'restyling the same actor owns exactly one destroy listener');
manager.cleanup();
assert.equal(clock.handlers.size, 0);
assert.equal(otherLabel.handlers.size, 0);

const css = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/runtime.css', import.meta.url
), 'utf8');
const clockPaintStart = css.indexOf(
    '/* GNOME/Yaru paints a separate rounded pill on the inner .clock label');
assert.ok(clockPaintStart >= 0, 'nested GNOME clock pill override is present');
const clockPaintEnd = css.indexOf('}', clockPaintStart);
const clockPaint = css.slice(clockPaintStart, clockPaintEnd);
for (const state of ['', ':hover', ':focus', ':active', ':checked']) {
    const nativeSelector = '#panel.vliq-bottom-taskbar #panelRight ' +
        '.clock-display' + state + ' .clock';
    assert.ok(clockPaint.includes(nativeSelector),
        'native clock label paint suppressed during ' + (state || 'idle'));
}
assert.ok(clockPaint.includes('color: #F9F6F2 !important'),
    'clock text stays pure white');
assert.ok(clockPaint.includes('background-color: transparent !important'),
    'GNOME clock label cannot paint a second pill background');
assert.ok(clockPaint.includes('box-shadow: none !important'),
    'GNOME clock label cannot paint a second inset highlight');

// Date gets the same outer milky card as the other right-side panel
// indicators; both its nested .clock-display-box and .clock label paint are suppressed.
const outerStart = css.indexOf(
    '#panel.vliq-bottom-taskbar #panelRight .panel-button:hover,');
const outerEnd = css.indexOf('}', outerStart);
assert.ok(outerStart >= 0 && outerEnd > outerStart);
const outerHover = css.slice(outerStart, outerEnd);
assert.ok(outerHover.includes('rgba(245, 249, 255, 0.24)'),
    'Date retains original milky outer hover fill');
assert.ok(outerHover.includes('inset 0 0 0 1px rgba(255, 255, 255, 0.20)'),
    'Date retains original outer inset rim');
for (const state of ['', ':hover', ':focus', ':active', ':checked']) {
    const selector = '#panel.vliq-bottom-taskbar #panelRight ' +
        '.clock-display .clock-display-box' + state;
    assert.ok(css.includes(selector),
        'only nested Date paint is cleared at ' + (state || 'idle'));
}
const innerStart = css.indexOf('/* Date/Clock: retain the accepted outer');
const innerEnd = css.indexOf('}', innerStart);
assert.ok(innerStart >= 0 && innerEnd > innerStart);
const innerClear = css.slice(innerStart, innerEnd);
assert.ok(innerClear.includes('background-color: transparent !important'),
    'nested clock background cannot paint a second card');
assert.ok(innerClear.includes('box-shadow: none !important'),
    'nested clock inset shadow is removed');
assert.ok(!css.includes('.panel-button.clock-display:hover'),
    'outer Date milky card must not be suppressed');

console.log('Bottom Taskbar Date: fixed material-based foreground and native mode restoration PASS.');
