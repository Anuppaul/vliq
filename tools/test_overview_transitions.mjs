import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Execute the *shipped* GJS class methods with minimal GNOME actor mocks.
// This exercises the real layout/animation contracts without a display.
async function loadClass(path, type, injections = {}) {
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    const body = source
        .replace(/^import\s[\s\S]*?;\s*$/gm, '')
        .replace(/^export\s+default\s+class\s+/gm, 'class ')
        .replace(/^export\s+class\s+/gm, 'class ');
    const keys = Object.keys(injections);
    return new Function(...keys, body + '\nreturn ' + type + ';')(
        ...Object.values(injections)
    );
}

// Check that the native Overview shader radius does not toggle while the
// first Apps grid is opening or when switching between Overview states.
const Backdrop = await loadClass(
    '../gnome-shell/vliq@wonderer.tech/appGridBackdrop.js',
    'AppGridBackdropManager', {
        Main: {
            layoutManager: {overviewGroup: {
                visible: true, mapped: true,
                add_style_class_name() {}, remove_style_class_name() {},
            }},
            overview: {visible: true},
        },
    }
);
const backdrop = new Backdrop();
const blurChanges = [];
backdrop._enabled = true;
backdrop._layer = {
    visible: false, show() {this.visible = true;},
    hide() {this.visible = false;},
};
backdrop._updateBlur = radius => blurChanges.push(radius);
for (const phase of ['showing', 'shown', null, 'hiding']) {
    backdrop._syncVisibility(phase);
    assert.equal(backdrop._layer.visible, true);
}
assert.deepEqual(blurChanges, [], 'no mid-transition blur invalidation');
