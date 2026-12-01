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
