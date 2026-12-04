import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL(
    '../gnome-shell/vliq@wonderer.tech/popupGlass.js', import.meta.url), 'utf8');
const begin = source.indexOf('    _captureDateMenuFrame(rect) {');
const end = source.indexOf('\n    _dateCardLuminance(', begin);
assert.ok(begin >= 0 && end > begin);

function fixture(failure = '') {
    const events = {finishes: 0, decodes: 0, outputCloses: 0, inputCloses: 0};
    let complete;
    class Screenshot {
        screenshot_area(_x, _y, _width, _height, _stream, callback) {
            if (failure === 'start')
                throw new Error('native screenshot request failed');
            complete = () => callback(this, {});
        }
        screenshot_area_finish() {
            events.finishes++;
            if (failure === 'finish')
                throw new Error('native screenshot result failed');
            return [failure !== 'unsuccessful'];
        }
    }
    const Gio = {
        MemoryOutputStream: {new_resizable: () => ({
            close() {events.outputCloses++; this.closed = true;},
            steal_as_bytes() {assert.equal(this.closed, true); return {};},
        })},
        MemoryInputStream: {new_from_bytes: () => ({
            close() {events.inputCloses++;},
        })},
    };
    const data = new Uint8Array(4800);
    const GdkPixbuf = {Pixbuf: {new_from_stream() {
        events.decodes++;
        if (failure === 'decode')
            throw new Error('invalid PNG');
        return {
            get_width: () => 40, get_height: () => 40,
            get_rowstride: () => 120, get_n_channels: () => 3,
            get_pixels: () => data,
        };
    }}};
    const capture = new Function('Shell', 'Gio', 'GdkPixbuf', 'global',
        'return ({' + source.slice(begin, end) + '})._captureDateMenuFrame;')(
        {Screenshot}, Gio, GdkPixbuf, {stage: {width: 1920, height: 1080}});
    const surface = {_dateTextGeneration: 7, _menu: {isOpen: true}, _destroyed: false};
    return {surface, events, data, start: () => capture.call(surface, [1, 2, 20, 20]),
        complete: () => complete()};
}

test('successful popup sampling releases both streams and keeps usable pixels', async () => {
    const {events, data, start, complete} = fixture();
    const pending = start();
    complete();
    const frame = await pending;
    assert.deepEqual(frame, {x: 1, y: 2, logicalWidth: 20, logicalHeight: 20,
        width: 40, height: 40, stride: 120, channels: 3, data});
    assert.deepEqual(events, {finishes: 1, decodes: 1, outputCloses: 1, inputCloses: 1});
});

for (const state of ['superseded', 'closed', 'destroyed']) {
    test('a ' + state + ' popup finishes its native capture without decoding stale pixels', async () => {
        const {surface, events, start, complete} = fixture();
        const pending = start();
        if (state === 'superseded')
            surface._dateTextGeneration++;
        if (state === 'closed')
            surface._menu.isOpen = false;
        if (state === 'destroyed')
            surface._destroyed = true;
        complete();
        assert.ok((await pending) === null, 'stale capture must be discarded before decode');
        assert.deepEqual(events, {finishes: 1, decodes: 0, outputCloses: 1, inputCloses: 0});
    });
}

for (const failure of ['start', 'finish', 'unsuccessful', 'decode']) {
    test('popup capture releases its resources when ' + failure + ' fails', async () => {
        const {events, start, complete} = fixture(failure);
        const pending = start();
        if (failure !== 'start')
            complete();
        assert.equal(await pending, null);
        assert.equal(events.outputCloses, 1);
        assert.equal(events.inputCloses, failure === 'decode' ? 1 : 0);
    });
}
