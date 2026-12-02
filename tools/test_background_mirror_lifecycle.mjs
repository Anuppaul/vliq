import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/vendor/liquid-glass/dist/capture/background.js', import.meta.url
), 'utf8');
const logs = [];
let nextSignal = 0;
const bindings = new Set();
class SignalObject {
    constructor() { this.handlers = new Map(); }
    connect(name, fn) {
        if (this.failSignal === name) throw Error('signal unavailable: ' + name);
        const id = ++nextSignal;
        this.handlers.set(id, {name, fn});
        return id;
    }
    disconnect(id) { assert.ok(this.handlers.delete(id), 'disconnect owned signal once'); }
    emit(name, ...args) {
        for (const {name: signal, fn} of [...this.handlers.values()]) {
            if (name === signal) fn(this, ...args);
        }
    }
    bind_property(prop, dst, dest) {
        dst[dest] = this[prop];
        const src = this;
        const id = this.connect('notify::' + prop, () => {
            dst[dest] = src[prop];
            dst.emit('notify::' + dest);
        });
        const binding = {
            dup_source: () => src, dup_target: () => dst,
            unbind() { src.disconnect(id); bindings.delete(binding); },
        };
        bindings.add(binding);
        return binding;
    }
}
class Actor extends SignalObject {
    constructor(props = {}) {
        super();
        Object.assign(this, {visible: true, opacity: 255, x: 0, y: 0, width: 1920, height: 1080, children: []}, props);
    }
    _init() {}
    get_children() { return [...this.children]; }
    add_child(child) {
        if (this.failAdd) throw Error('actor insertion failed');
        this.children.push(child); child.parent = this;
        this.emit('child-added', child);
    }
    remove_child(child) {
        this.children = this.children.filter(c => c !== child);
        child.parent = null;
        this.emit('child-removed', child);
    }
    set_child_at_index(child, i) {
        this.children = this.children.filter(c => c !== child);
        this.children.splice(i, 0, child);
    }
    set_position(x, y) { this.x = x; this.y = y; }
    set_size(w, h) { this.width = w; this.height = h; }
    set_name(name) { this.name = name; }
    add_constraint() { if (this.failConstraint) throw Error('constraint failure'); }
    destroy() {
        if (this.destroyed) return;
        this.emit('destroy');
        for (const child of [...this.children]) child.destroy();
        if (this.parent) this.parent.remove_child(this);
        this.handlers.clear();
        this.destroyed = true;
    }
}
class BackgroundContent extends SignalObject {
    constructor(background = null) { super(); this.background = background; }
    set_background(value) { this.background = value; this.emit('notify::background'); }
}
let failMirror = null;
class BackgroundActor extends Actor {
    constructor(props) {
        super(props);
        this.content = new BackgroundContent();
        if (failMirror === 'watch') this.content.failSignal = 'notify::background';
        if (failMirror === 'constraint') this.failConstraint = true;
    }
}
class Clone extends Actor {}
const Main = {layoutManager: {}};
const valid = actor => !!actor && !actor.destroyed;
const GObject = {
    BindingFlags: {SYNC_CREATE: 1},
    registerClass: cls => class extends cls {
        constructor(params) { super(); this._init(params); }
    },
};
const Clutter = {
    Actor, BindCoordinate: {X: 0, Y: 1, WIDTH: 2, HEIGHT: 3},
    BindConstraint: class { constructor(props) { Object.assign(this, props); } },
};
const api = new Function('GObject', 'Clutter', 'Main', 'utilsLog', 'Meta', 'isActorValid', 'Shell', 'UnpickableClone', 'global',
    source.replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn {createBackgroundMirror, getSharedBackgroundSource, destroySharedBackgroundSource};'
)(GObject, Clutter, Main, line => logs.push(line), {BackgroundContent, BackgroundActor}, valid, {
    util_set_hidden_from_pick() {},
}, Clone, {display: {}});
function setup() {
    const group = new Actor(), uiGroup = new Actor();
    const child = new Actor({content: new BackgroundContent(), monitor: 0});
    group.add_child(child);
    Main.layoutManager = {_backgroundGroup: group, uiGroup};
    return {group, uiGroup, child};
}
{
    const {group, uiGroup, child} = setup();
    const first = api.createBackgroundMirror('first');
    const second = api.createBackgroundMirror('second');
    const shared = api.getSharedBackgroundSource();
    assert.ok(shared);
    assert.equal(first.source, shared);
    assert.equal(second.source, shared);
    assert.equal(uiGroup.children.length, 1);
    assert.equal(group.handlers.size, 4);
    assert.equal(shared.opacity, 0);
    const mirror = shared._mirrors.get(child);
    assert.equal(mirror.visible, false, 'never paint NULL MetaBackground');
    const wallpaper = {};
    child.content.set_background(wallpaper);
    assert.equal(mirror.content.background, wallpaper);
    assert.equal(mirror.visible, true);
    child.content.set_background(null);
    assert.equal(mirror.visible, false, 'NULL background remains guarded during updates');
    child.content.set_background(wallpaper);
    child.visible = false;
    child.emit('notify::visible');
    assert.equal(mirror.visible, false);
    child.visible = true;
    child.emit('notify::visible');
    assert.equal(mirror.visible, true);
    mirror.destroy();
    assert.equal(shared._mirrors.size, 0);
    assert.equal(child.handlers.size, 0);
    assert.equal(child.content.handlers.size, 0);
    assert.equal(bindings.size, 0);
    group.emit('child-added', child);
    assert.ok(shared._mirrors.get(child));
    assert.notEqual(shared._mirrors.get(child), mirror);
    group.remove_child(child);
    assert.equal(shared._mirrors.size, 0);
    assert.equal(bindings.size, 0);
    api.destroySharedBackgroundSource();
    assert.equal(group.handlers.size, 0);
    assert.equal(uiGroup.children.length, 0);
    assert.equal(api.getSharedBackgroundSource(), null);
    api.destroySharedBackgroundSource();
}
{
    const {group, uiGroup} = setup();
    group.failSignal = 'notify::first-child';
    const clone = api.createBackgroundMirror('fallback');
    assert.equal(clone.source, group);
    assert.equal(group.handlers.size, 0, 'partially registered group hooks rolled back');
    assert.equal(uiGroup.children.length, 0);
    assert.equal(api.getSharedBackgroundSource(), null);
    group.failSignal = null;
    api.createBackgroundMirror('retry');
    assert.ok(api.getSharedBackgroundSource());
    api.destroySharedBackgroundSource();
    assert.equal(bindings.size, 0);
}
for (const mode of ['watch', 'constraint']) {
    const {group, child} = setup();
    failMirror = mode;
    api.createBackgroundMirror('recover');
    const shared = api.getSharedBackgroundSource();
    assert.equal(shared._mirrors.size, 0);
    assert.equal(shared.children.length, 0);
    assert.equal(child.handlers.size, 0);
    assert.equal(child.content.handlers.size, 0);
    assert.equal(bindings.size, 0, 'partial mirror releases every binding');
    failMirror = null;
    group.emit('child-added', child);
    assert.equal(shared._mirrors.size, 1);
    api.destroySharedBackgroundSource();
    assert.equal(group.handlers.size, 0);
    assert.equal(bindings.size, 0);
}
{
    const {group, uiGroup, child} = setup();
    uiGroup.failAdd = true;
    const clone = api.createBackgroundMirror('fallback');
    assert.equal(clone.source, group);
    assert.equal(api.getSharedBackgroundSource(), null);
    assert.equal(group.handlers.size, 0);
    assert.equal(child.handlers.size, 0);
    assert.equal(bindings.size, 0);
    uiGroup.failAdd = false;
    api.createBackgroundMirror('retry');
    assert.ok(api.getSharedBackgroundSource());
    api.destroySharedBackgroundSource();
}
console.log('BackgroundMirror: shared source, NULL background guard, failure rollback, binding and actor ownership PASS.');
