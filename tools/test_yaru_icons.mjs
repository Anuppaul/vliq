import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/runtime.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('function watchYaruAccent('),
    source.indexOf('function createCanonicalVLIQSettings('));

let enabled = false;
let theme = 'Yaru-dark';
let accent = 'blue';
let writable = true;
let installed = true;
const handlers = new Map();
class Settings {
    connect(name, callback) {
        assert.ok(!handlers.has(name));
        handlers.set(name, callback);
        return name;
    }
    disconnect(name) {assert.ok(handlers.delete(name));}
    get_boolean() {return enabled;}
    get_string(key) {return key === 'icon-theme' ? theme : accent;}
    get_user_value() {return theme;}
    is_writable() {return writable;}
    set_string(key, value) {
        assert.equal(key, 'icon-theme');
        theme = value;
        return true;
    }
    set_value(key, value) {this.set_string(key, value);}
}
const watch = new Function('Gio', 'GLib', code + '\nreturn watchYaruAccent;')(
    {Settings}, {FileTest: {}, get_system_data_dirs: () => ['/usr/share'],
        build_filenamev: parts => parts.join('/'), file_test: () => installed});
const stop = watch(new Settings());
assert.equal(handlers.size, 1);
function toggle(value) {
    enabled = value;
    handlers.get('changed::sync-yaru-icons')();
}
function change(value) {
    accent = value;
    handlers.get('changed::accent-color')();
}
toggle(true);
assert.equal(theme, 'Yaru-blue-dark');
for (const [name, expected] of Object.entries({
    orange: 'Yaru', pink: 'Yaru-magenta', green: 'Yaru-olive',
    teal: 'Yaru-prussiangreen', slate: 'Yaru-sage', brown: 'Yaru-wartybrown',
    yellow: 'Yaru-yellow', purple: 'Yaru-purple', red: 'Yaru-red',
})) {
    change(name);
    assert.equal(theme, expected + '-dark');
}
change('unknown');
assert.equal(theme, 'Yaru-red-dark');
toggle(false);
assert.equal(theme, 'Yaru-dark');
assert.equal(handlers.size, 1);
theme = 'Yaru';
installed = false;
toggle(true);
change('red');
assert.equal(theme, 'Yaru');
installed = true;
writable = false;
change('blue');
assert.equal(theme, 'Yaru');
writable = true;
change('pink');
assert.equal(theme, 'Yaru-magenta');
theme = 'Papirus';
change('green');
stop();
assert.equal(theme, 'Papirus');
assert.equal(handlers.size, 0);
