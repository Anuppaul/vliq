import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root = '../gnome-shell/vliq@wonderer.tech/';
const [glass, css, spotlight] = await Promise.all([
    'spotlightGlass.js', 'runtime.css', 'spotlightSearch.js',
].map(f => readFile(new URL(root + f, import.meta.url), 'utf8')));
assert.doesNotMatch(glass, /LiquidEffect|WindowCloneManager|before-update|_createLayer\(|_syncScene\(/,
    'native Spotlight must contain no dormant optical scene or frame loop');

const cssBegin = css.indexOf('/* VLIQ Spotlight — GLOBAL dark rounded-rectangle');
assert.ok(cssBegin > 0);
const darkEnd = css.indexOf('/* Clock palette is material-based', cssBegin);
const dark = css.slice(cssBegin, darkEnd > cssBegin ? darkEnd : undefined);
assert.match(dark, /rgba\(28, 30, 35, 0\.98\) !important/);
assert.match(dark, /border-radius: 16px !important/);
assert.match(dark, /color: #F9F6F2 !important/);
assert.match(dark, /\.vliq-global-milky \.search-entry\.vliq-spotlight-glass-entry/);
assert.match(dark, /vliq-shared-text-dark/);
assert.match(dark, /StLabel\.hint-text/);
assert.match(dark, /vliq-spotlight-results\.vliq-spotlight-glass-results/);
assert.doesNotMatch(dark, /#overviewGroup|\.vliq-search-surface/,
    'the standard GNOME App Grid search is not altered');
assert.match(spotlight, /style_class: 'search-entry vliq-spotlight-glass-entry'/);
assert.match(spotlight, /this\._onEntryKeyPress\(event\)/);

const Manager = new Function(glass.replace(/^export /gm, '') +
    '\nreturn SpotlightGlassManager;')();
class Actor {
    constructor(classes = []) {
        this.classes = new Set(classes);
        this.signals = new Map();
        this.nextId = 0;
    }
    has_style_class_name(name) { return this.classes.has(name); }
    add_style_class_name(name) { this.classes.add(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    connect(name, callback) {
        assert.equal(name, 'destroy', 'no visibility or frame signal');
        const id = ++this.nextId;
        this.signals.set(id, callback);
        return id;
    }
    disconnect(id) { this.signals.delete(id); }
    destroy() {
        for (const callback of [...this.signals.values()]) callback();
        this.signals.clear();
    }
}
const input = new Actor(['vliq-spotlight-glass-entry']);
const results = new Actor();
const host = new Actor();
const manager = new Manager();
assert.equal(manager.attach(input, results, host), false);
manager.setup();
assert.equal(manager.attach(input, results, host), true);
assert.ok(results.classes.has('vliq-spotlight-glass-results'));
assert.equal(input.signals.size + results.signals.size + host.signals.size, 3);
assert.equal(manager.attach(input, results, host), true);
assert.equal(input.signals.size + results.signals.size + host.signals.size, 3);
const stale = input.signals.values().next().value;
const next = new Actor();
assert.equal(manager.attach(next, results, host), true);
stale();
assert.equal(manager._attachment.target, next);
assert.ok(input.classes.has('vliq-spotlight-glass-entry'),
    'pre-existing native CSS class belongs to the controller');
assert.equal(input.signals.size, 0);
host.destroy();
assert.equal(manager._attachment, null);
assert.equal(next.classes.size, 0);
assert.equal(results.classes.size, 0);
assert.equal(next.signals.size + results.signals.size, 0);
manager.cleanup();
manager.cleanup();
assert.equal(manager.attach(next, results, host), false);

const list = dark.slice(dark.indexOf('/* VLIQ Spotlight: the RESULTS list'));
assert.ok(list.startsWith('/* VLIQ Spotlight: the RESULTS list'));
assert.match(list, /rgba\(28, 30, 35, 0\.98\)/);
assert.match(list, /border-radius: 16px !important/);
assert.match(list, /list-search-result-title/);
assert.match(list, /list-search-result-description/);
assert.match(list, /list-search-result:focus/);
assert.match(list, /rgba\(255, 255, 255, 0\.10\)/);
assert.match(list, /\.vliq-global-milky \.vliq-spotlight-card/);
assert.doesNotMatch(list, /#overviewGroup|\.vliq-search-surface/,
    'normal GNOME Overview search must not change');
console.log('Spotlight search and results globally dark, native, rounded PASS.');
