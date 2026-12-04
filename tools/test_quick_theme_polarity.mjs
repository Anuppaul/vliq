import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/popupGlass.js', import.meta.url
), 'utf8');
const timers = new Map();
let timerId = 0;
const GLib = {
    PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
    get_monotonic_time: () => 1_000_000,
    timeout_add(_priority, _delay, callback) {
        timers.set(++timerId, callback);
        return timerId;
    },
    source_remove(id) {timers.delete(id);},
};
const Main = {panel: {statusArea: {}}, layoutManager: {uiGroup: {}}};
const Surface = new Function('GLib', 'Main', 'GLASS_TEXT_PALETTE', 'VLIQ_GLASS_ADAPTERS',
    source.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '') +
    '\nreturn PopupGlassSurface;'
)(GLib, Main, {light: '#F9F6F2', dark: '#32343b'}, {quickMenu: {
    adaptiveText: true, adaptiveResampleMs: 0,
}});

function actor(styleClass = '') {
    const classes = new Set(styleClass.split(' ').filter(Boolean));
    return {
        classes, visible: true, mapped: true,
        get_style_class_name: () => [...classes].join(' '),
        has_style_class_name: name => classes.has(name),
        add_style_class_name: name => classes.add(name),
        remove_style_class_name: name => classes.delete(name),
        get_children: () => [],
        ensure_style() {},
    };
}
const box = actor('quick-settings');
const menuRoot = actor();
let nativeDark = false;
box.get_theme_node = () => ({get_foreground_color() {
    // GNOME's theme node includes the extension's applied selector rules.
    // This models the actual feedback that used to lock the initial ink.
    const roots = [box, menuRoot];
    let light = nativeDark;
    if (roots.some(root => root.classes.has('vliq-quick-foreground-dark')))
        light = false;
    else if (roots.some(root => root.classes.has('vliq-quick-foreground-light')))
        light = true;
    return {red: light ? 249 : 50, green: light ? 246 : 52, blue: light ? 242 : 59};
}});
const menu = {box, actor: menuRoot, isOpen: true};
const surface = new Surface({_vendor: {}, _settings: {}}, menu);
surface._root = {visible: true};
surface._measure = () => ({rect: [0, 0, 400, 400]});
surface._scanDateCardActors = () => {};
surface._vendor.getTransformedRect = () => [0, 0, 400, 400];
const bright = actor('quick-slider');
const dark = actor('quick-toggle');
surface._dateCardActors = [bright, dark];

for (const darkTheme of [false, true, false, true]) {
    nativeDark = darkTheme;
    surface._applyQuickThemeForegroundPolarity();
    for (const root of [box, menuRoot]) {
        assert.equal(root.classes.has('vliq-quick-foreground-light'), darkTheme,
            'native theme changes cannot read back the previous VLIQ ink');
        assert.equal(root.classes.has('vliq-quick-foreground-dark'), !darkTheme);
    }
}

const requests = [];
let active = 0, maxActive = 0;
surface._captureDateMenuFrame = async () => {
    active++;
    maxActive = Math.max(active, maxActive);
    return new Promise(resolve => requests.push(frame => {active--; resolve(frame);}));
};
surface._dateCardLuminance = (_frame, target) => target === dark ? 0.025 : 0.7;
const flush = async () => {for (let i = 0; i < 20; i++) await Promise.resolve();};
async function runTimer() {
    assert.equal(timers.size, 1);
    const [id, callback] = [...timers][0];
    timers.delete(id);
    callback();
    await flush();
}
surface._scheduleDateTextSample(16);
assert.equal(timers.size, 1, 'Quick Settings must actually schedule its backdrop correction');
await runTimer();
assert.equal(requests.length, 1);
requests.shift()({});
await flush();
assert.equal(box.classes.has('vliq-quick-foreground-dark'), true,
    'the bright glass body chooses dark ink even with a dark native theme');
assert.equal(bright.classes.has('vliq-quick-card-text-dark'), true);
assert.equal(dark.classes.has('vliq-quick-card-text-light'), true,
    'each card retains its own measured contrast');
assert.equal(timers.size, 0, 'Quick Settings has no periodic screenshot loop');

surface._scheduleDateTextSample(16);
await runTimer();
for (let i = 0; i < 3; i++) {
    surface._scheduleDateTextSample(16);
    await runTimer();
}
assert.equal(requests.length, 1, 'rapid theme/appearance events share one native capture');
requests.shift()({});
await flush();
await runTimer();
assert.equal(requests.length, 1, 'coalesced latest state gets a single fresh capture');
requests.shift()({});
await flush();
assert.equal(maxActive, 1);

surface._scheduleDateTextSample(16);
await runTimer();
surface._cancelDateTextSample();
menu.isOpen = false;
const before = [...box.classes];
requests.shift()({});
await flush();
assert.deepEqual([...box.classes], before, 'closed popup rejects an in-flight sample');
assert.equal(timers.size, 0);

menu.isOpen = true;
surface._milky = true;
surface._scheduleDateTextSample(16);
assert.equal(timers.size, 0, 'Milky uses its fixed light material without a readback');
assert.equal(box.classes.has('vliq-quick-foreground-dark'), true);
console.log('Quick theme changes, actual glass contrast, serialized samples, close cancellation and Milky isolation PASS.');
