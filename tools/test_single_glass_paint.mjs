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
