import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/popupGlass.js', import.meta.url
), 'utf8');
const Surface = new Function('GLASS_TEXT_PALETTE',
    source.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '') +
    '\nreturn PopupGlassSurface;'
)({light: '#F9F6F2', dark: '#32343b'});
const surface = Object.create(Surface.prototype);
let rect = [160, 110, 30, 30];
surface._vendor = {getTransformedRect: () => rect};
const actor = {get_style_class_name: () => 'quick-toggle'};

function frame(scale, metadata = true) {
    const width = Math.round(100 * scale), height = Math.round(100 * scale);
    const data = new Uint8Array(width * height * 4);
    // The logical top-left quarter is dark, the rest bright. A lower-right
    // card must read the bright pixels at every scale, including after PNG
    // dimensions change from logical stage pixels to physical pixels.
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const value = x < width / 2 && y < height / 2 ? 15 : 240;
            data.set([value, value, value, 255], 4 * (y * width + x));
        }
    }
    return {
        x: 100, y: 50, width, height, stride: width * 4, channels: 4, data,
        ...(metadata ? {logicalWidth: 100, logicalHeight: 100} : {}),
    };
}
const expected = surface._dateCardLuminance(frame(1), actor);
assert.ok(expected > 0.8);
for (const scale of [1, 1.25, 1.5, 2]) {
    const measured = surface._dateCardLuminance(frame(scale), actor);
    assert.ok(Math.abs(measured - expected) < 1e-12,
        `physical pixels must preserve the sampled logical card at ${scale}×`);
}
assert.equal(surface._dateCardLuminance(frame(1, false), actor), expected,
    'older frame fixtures without logical dimensions retain scale-one behavior');
rect = [105, 55, 30, 30];
for (const scale of [1, 1.25, 1.5, 2])
    assert.ok(surface._dateCardLuminance(frame(scale), actor) < 0.01,
        `the dark logical card remains dark at ${scale}×`);
console.log('Popup contrast sampling maps logical actor bounds to physical PNG pixels PASS');
