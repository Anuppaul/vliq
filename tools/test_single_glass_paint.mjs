import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const root = new URL('../gnome-shell/vliq@wonderer.tech/', import.meta.url);
const [dock, popup, css, notification] = await Promise.all(
    ['liquidGlassDock.js', 'popupGlass.js', 'runtime.css', 'notificationGlass.js'].map(
        name => readFile(new URL(name, root), 'utf8')));
assert.doesNotMatch(dock, /barFilterOpacity\.toFixed/, 'dock wrappers must not stack translucent fills');
assert.doesNotMatch(dock, /filterOpacity\.toFixed\(3\)/, 'GPU shell cards must not receive a second white veil');
assert.doesNotMatch(popup, /root\.add_child\(filterLayer\)|this\._filterLayer/, 'popup shader must be the only outer material');
assert.match(dock, /buildMilkyAppearanceCss\(state\)/, 'Milky paint stays independent');
assert.match(popup, /vliq-quick-first-paint/, 'first-paint fallback retained');
assert.match(css, /vliq-native-panel-liquid-ready/, 'native panel readiness fallback retained');
assert.doesNotMatch(notification, /\bfilterLayer\b|vliq-notification-white-filter/, 'notification shader must own the entire material');
console.log('Single glass material regression PASS');

const spotlight = await readFile(new URL('spotlightGlass.js', root), 'utf8');
const start = spotlight.indexOf('    attach(target, resultsTarget, hostLayer) {');
const end = spotlight.indexOf('    _createLayer() {', start);
assert.ok(start >= 0 && end > start);
const SpotlightAttach = new Function('SPOTLIGHT_GLASS_ENTRY_CLASS',
    'SPOTLIGHT_GLASS_RESULTS_CLASS', 'return class {' + spotlight.slice(start, end) + '}')('entry', 'results');
const nativeSpotlight = Object.assign(new SpotlightAttach(), {
    _enabled: true, _root: null, _signals: [], allocations: 0,
    _detachTarget() {}, _createLayer() { this.allocations++; },
    _regions() { return []; }, _applyAppearance() {}, _syncLoopState() {},
});
const widget = {visible: true, mapped: true, connect() { return 1; }, add_style_class_name() {}};
assert.equal(nativeSpotlight.attach(widget, widget, widget), true);
assert.equal(nativeSpotlight.allocations, 0, 'native-only Spotlight must allocate zero shader scenes');
console.log('Native Spotlight allocation regression PASS');

const orb = await readFile(new URL('orbGlass.js', root), 'utf8');
const sampleStart = orb.indexOf('    _maybeSampleGlyph() {');
const sampleEnd = orb.indexOf('    cleanup() {', sampleStart);
assert.ok(sampleStart >= 0 && sampleEnd > sampleStart);
const OrbSample = new Function('VLIQ_GLASS_ADAPTERS', 'GLib', 'finiteRect',
    'return class {' + orb.slice(sampleStart, sampleEnd) + '}')(
    {orb: {adaptiveText: true}}, {get_monotonic_time: () => 10000000}, () => false);
const hiddenOrb = Object.assign(new OrbSample(), {
    _orbFace: {visible: false, mapped: false}, _orbGlyph: {},
    _lastSampleUs: 0, reads: 0,
    _vendor: {getTransformedRect() {hiddenOrb.reads++; return null;}},
});
hiddenOrb._maybeSampleGlyph();
assert.equal(hiddenOrb.reads, 0, 'hidden Orb must not request screenshot geometry');
hiddenOrb._orbFace = {visible: true, mapped: true, opacity: 255};
hiddenOrb._maybeSampleGlyph();
assert.equal(hiddenOrb.reads, 1, 'visible Orb keeps normal adaptive contrast');
console.log('Orb hidden sampling regression PASS');
