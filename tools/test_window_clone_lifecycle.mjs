import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root = '../gnome-shell/vliq@wonderer.tech/vendor/liquid-glass/dist/capture/';
const read = name => readFile(new URL(root + name, import.meta.url), 'utf8');
const clean = source => source.replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const valid = actor => Boolean(actor && !actor.destroyed);
const errors = [], logs = [];
class Actor {
    constructor(props = {}) {
        Object.assign(this, {visible: true, mapped: true, opacity: 255,
            x: 0, y: 0, translation_x: 0, translation_y: 0,
            scale_x: 1, scale_y: 1, width: 100, height: 100}, props);
        this.children = [];
        this.effects = new Map();
        this.handlers = new Map();
        this.nextSignal = 0;
        this.effectAdds = 0;
        this.effectRemoves = 0;
        this.titleReads = 0;
    }
    connect(name, cb) { const id = ++this.nextSignal; this.handlers.set(id, {name, cb}); return id; }
    disconnect(id) { assert.ok(this.handlers.delete(id)); }
    add_child(child) { this.children.push(child); child.parent = this; }
    insert_child_at_index(child, index) { this.children.splice(index, 0, child); child.parent = this; }
    set_child_at_index(child, index) {
        const old = this.children.indexOf(child);
        assert.ok(old >= 0);
        this.children.splice(old, 1);
        this.children.splice(index, 0, child);
    }
    set_name(name) { this.name = name; }
    set_position(x, y) { this.x = x; this.y = y; }
    remove_transition() {}
    show() { this.visible = true; }
    hide() { this.visible = false; }
    queue_redraw() {}
    get_meta_window() {
        if (this.failRead) throw Error('disposed while syncing');
        return {minimized: this.minimized, get_title: () => {
            this.titleReads++;
            return 'private browser title';
        }};
    }
    add_effect_with_name(name, effect) {
        assert.ok(!this.effects.has(name), 'duplicate effect');
        this.effects.set(name, effect);
        this.effectAdds++;
    }
    remove_effect(effect) {
        const entry = [...this.effects].find(([, value]) => value === effect);
        assert.ok(entry, 'removing an unowned effect');
        this.effects.delete(entry[0]);
        this.effectRemoves++;
    }
    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const child of [...this.children]) child.destroy();
        for (const {name, cb} of this.handlers.values()) if (name === 'destroy') cb();
        this.handlers.clear();
        if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
    }
}
const cullingSource = await read('windowCulling.js');
const api = new Function('GObject', 'Clutter', 'isActorValid', 'utilsLog',
    clean(cullingSource) + '\nreturn {reportClonedWindowActors, releaseClonedWindowActors, releaseAllClonedWindowActors, setCullOptOutEnabled, _cullOptOutOwners};'
)({registerClass: value => value}, {Effect: class {}}, valid, line => logs.push(line));
const report = api.reportClonedWindowActors;
const release = api.releaseClonedWindowActors;

// Regression for partially consumed Map.keys() iterators, including a
// shrink after the matching prefix and a replacement after the first item.
{
    const a = new Actor(), b = new Actor(), c = new Actor(), owner = {}, other = {};
    report(owner, new Map([[a, 1], [b, 2]]).keys());
    assert.equal(a.effects.size, 1);
    assert.equal(b.effects.size, 1);
    report(owner, new Map([[a, 1], [c, 3]]).keys());
    assert.equal(a.effects.size, 1);
    assert.equal(b.effects.size, 0);
    assert.equal(c.effects.size, 1);
    report(owner, new Map([[a, 1]]).keys());
    assert.equal(a.effects.size, 1);
    assert.equal(c.effects.size, 0);
    const mutable = new Set([a, b]);
    report(other, mutable);
    mutable.clear();
    report(owner, new Set([a]));
    release(owner);
    assert.equal(a.effects.size, 1, 'other owner retains claim');
    assert.equal(b.effects.size, 1);
    assert.equal(a.effectAdds, 1, 'unchanged claims never reattach');
    report(other, mutable);
    assert.equal(a.effects.size, 0);
    assert.equal(b.effects.size, 0);
    assert.equal(api._cullOptOutOwners.size, 0);
    assert.equal(a.titleReads + b.titleReads + c.titleReads, 0);
    assert.ok(logs.every(line => !line.includes('private browser title')));
}

let windows = [], polls = 0, failSnapshot = false;
let nestedMode = 'damage';
let allocationCount = 0;
const damageSource = await read('damageHooks.js');
const damage = new Function('isActorValid', 'innerGlassEffectOf', clean(damageSource) +
    '\nreturn {syncDamageHooks, releaseDamageHooks};')(valid, actor => actor.nested);
const cloneSource = await read('windowClones.js');
class Clone extends Actor { constructor(props) { super(props); allocationCount++; } }
const deps = {
    isCullSiteEnabled: () => false,
    createBackgroundMirror: name => new Actor({name}),
    UnpickableActor: Actor, UnpickableClone: Clone, isActorValid: valid,
    setTranslationIfChanged: (a, x, y) => Object.assign(a, {translation_x: x, translation_y: y}),
    setClipIfChanged() {}, setCloneCulled(a, value) { a._lgCulled = value; },
    setSizeIfChanged: (a, w, h) => Object.assign(a, {width: w, height: h}),
    setScaleIfChanged: (a, x, y) => Object.assign(a, {scale_x: x, scale_y: y}),
    setPivotIfChanged() {}, setOpacityIfChanged: (a, value) => { a.opacity = value; },
    isDiffWritesEnabled: () => true,
    getNestedGlassFix: () => nestedMode,
    ...damage,
    reportClonedWindowActors: report, releaseClonedWindowActors: release,
    getWindowActors() { polls++; if (failSnapshot) throw Error('snapshot'); return windows; },
    getAllocatedSize: a => [a.width, a.height], rectsIntersect: () => true,
    setActorVisible: (a, value) => {a.visible = value;},
    reportFrameLoopError: (tag, error) => errors.push({tag, error}),
};
const Manager = new Function(...Object.keys(deps),
    clean(cloneSource) + '\nreturn WindowCloneManager;')(...Object.values(deps));
const countDamage = actor => [...actor.handlers.values()].filter(h => h.name === 'damaged').length;
const a = new Actor({nested: true}), b = new Actor({nested: true}), c = new Actor();
const parent = new Actor(), manager = new Manager(parent);
windows = [a, b];
manager.sync();
assert.equal(manager._windowClones.size, 2);
assert.equal(a.effects.size, 1, 'first sync owns the new source');
assert.equal(b.effects.size, 1);
assert.equal(countDamage(a), 1, 'damage hook on first sync');
assert.equal(countDamage(b), 1);
assert.equal(a.titleReads + b.titleReads, 0);
const first = manager._windowClones.get(a);
const allocations = allocationCount;
for (let i = 0; i < 100; i++) manager.sync();
assert.equal(allocationCount, allocations, 'idle does not recreate clones');
assert.equal(a.effectAdds, 1);
const other = {};
report(other, new Set([a]));
manager.setWindowCaptureEnabled(false);
assert.equal(manager.windowClonesContainer.visible, false);
assert.equal(manager._windowClones.get(a), first);
assert.equal(a.effects.size, 1, 'other glass still owns its source');
assert.equal(b.effects.size, 0, 'hidden glass releases exclusive opt-out immediately');
assert.equal(countDamage(a), 0);
assert.equal(countDamage(b), 0);
const hiddenPolls = polls;
for (let i = 0; i < 100; i++) manager.sync();
assert.equal(polls, hiddenPolls, 'Overview does not poll window actors');
release(other);
assert.equal(a.effects.size, 0);
windows = [a, c];
manager.setWindowCaptureEnabled(true);
assert.equal(manager.windowClonesContainer.visible, true);
assert.equal(manager._windowClones.get(a), first, 'restoration reuses allocated clone');
assert.equal(manager._windowClones.has(b), false);
assert.equal(a.effects.size, 1);
assert.equal(c.effects.size, 1);
assert.equal(b.effects.size, 0);
assert.equal(countDamage(b), 0);
failSnapshot = true;
manager.sync();
assert.equal(manager._windowClones.size, 2, 'failed global snapshot keeps last valid scene');
failSnapshot = false;
a.failRead = true;
manager.sync();
assert.equal(manager._windowClones.has(a), false);
assert.equal(manager._windowClones.has(c), true, 'one broken actor cannot freeze another');
assert.equal(a.effects.size, 0);
assert.equal(countDamage(a), 0);
assert.deepEqual(errors.map(e => e.tag), ['WindowCloneManager.snapshot', 'WindowCloneManager.window']);
manager.windowClonesContainer.destroy();
assert.equal(manager._windowClones.size, 0);
assert.equal(c.effects.size, 0, 'external container destruction releases ownership');
assert.equal(api._cullOptOutOwners.size, 0);
a.failRead = false;
windows = [a, c];
manager.rebuildClones();
assert.equal(a.effects.size, 1);
manager.setWindowCaptureEnabled(false);
manager.rebuildClones();
assert.equal(manager.windowClonesContainer.visible, false);
assert.equal(a.effects.size, 0);
manager.setWindowCaptureEnabled(true);
assert.equal(a.effects.size, 1);
manager.destroy();
manager.destroy();
assert.equal(api._cullOptOutOwners.size, 0);
assert.equal(a.effects.size + b.effects.size + c.effects.size, 0);
assert.equal(countDamage(a) + countDamage(b), 0);
console.log('Clone ownership: iterable safety, same-frame claims, shared owners, Overview idle, external destruction and recovery PASS.');
