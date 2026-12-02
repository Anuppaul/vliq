import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const root=new URL('../gnome-shell/vliq@wonderer.tech/',import.meta.url);
const src=await readFile(new URL('orbThemeRuntime.js',root),'utf8');
const preview=await readFile(new URL('bottomTaskbarPreview.js',root),'utf8');
let nextId=0;
const timers=new Map(), errors=[], disconnected=[];
const GLib={PRIORITY_DEFAULT:0,SOURCE_REMOVE:false,
    timeout_add(_p,_d,cb){const id=++nextId;timers.set(id,cb);return id;},
    source_remove(id){timers.delete(id);}};
const Main={layoutManager:{disconnect:id=>disconnected.push(id)}};
function methods(source,names) {
    return names.map(([name,next])=>{
        const a=source.indexOf('    '+name),b=source.indexOf('\n    '+next,a+1);
        assert.ok(a>=0&&b>a,name);
        return source.slice(a,b);
    }).join('\n');
}
const code=methods(src,[
    ['disable()','_removeStaleLayers()'],
    ['_scheduleOrbAutoHide()','_cancelOrbAutoHideTimer()'],
    ['_cancelOrbAutoHideTimer()','_scheduleOrbAutoFade()'],
    ['_scheduleOrbAutoFade()','_cancelOrbAutoFadeTimer()'],
    ['_cancelOrbAutoFadeTimer()','_fadeOrbOut()'],
    ['_cancelOpenTimer()','_cancelCloseTimer()'],
    ['_cancelCloseTimer()','_openMenu('],
    ['_cancelAppPreviewHide()','_hideAppPreview('],
    ['_releaseDockPreviewHook(','_scanDockHoverPreviews()'],
    ['_cleanupDockHoverPreviews()','_monitorAt('],
]);
const Runtime=new Function('GLib','Main','RUNTIME_SINGLETON_KEY','logError',
    'return class Runtime {\n'+code+'\n}')(GLib,Main,'mock-runtime',(e,c)=>errors.push([e,c]));
const rt=new Runtime();
const settings={get_boolean:key=>key==='auto-hide-orb',get_int:()=>100,disconnect:id=>disconnected.push(id)};
Object.assign(rt,{_settings:settings,_shellSettings:settings,_appSystem:settings,_settingsChangedId:10,
    _rendererSettingsChangedId:15,_favoritesChangedId:11,_installedChangedId:12,_appStateChangedId:13,_monitorsChangedId:14,
    _orb:{get_hover:()=>false},_disabled:false});
rt._hideOrbToEdge=()=>{throw Error('obsolete timer fired');};
rt._scheduleOrbAutoHide();
const stale=timers.get(rt._orbAutoHideTimeoutId);
rt._cancelOrbAutoHideTimer();rt._scheduleOrbAutoHide();
const replacement=rt._orbAutoHideTimeoutId;
stale();
assert.equal(rt._orbAutoHideTimeoutId,replacement);
const released={};
const mark=name=>()=>{released[name]=(released[name]??0)+1;};
const fail=()=>{throw Error('foreign actor disposed');};
Object.assign(rt,{
    _globalWindowPreview:{destroy:fail},_hideAppPreview:fail,
    _displayColorManager:{cleanup:mark('color')},_quickBrightnessManager:{cleanup:mark('brightness')},
    _spotlightSearch:{destroy:fail},_searchSurfaceManager:{cleanup:mark('search')},
    _dragGrab:{dismiss:mark('grab')},_liquidGlassIntegration:{disable:mark('renderer')},
    _startingBackend:{disable:mark('starting')},_closeMenu(){this._scheduleOrbAutoHide();this._scheduleOrbAutoFade();fail();},
    _destroyClosingActors:mark('closing'),_hideOrbPageIndicator:mark('indicator'),_destroyGeometryActors:mark('geometry'),
    _layer:{destroy:mark('layer')},_orbPageSession:{inactiveButtons:new Map([[1,[{destroy:mark('detached')}]]])},
    _nativeDockIndicatorHooks:new Map(),_restoreNativeDockIndicator:()=>{},
});
const actor={disconnect:mark('actorSignal')};
const hook={hoverId:1,destroyId:2,labelVisibleId:3,labelIdleId:GLib.timeout_add(0,10,()=>false),
    label:{disconnect:mark('labelSignal')}};
rt._dockPreviewHooks=new Map([[actor,hook]]);
rt.disable();
assert.equal(timers.size,0);
assert.deepEqual(disconnected,[10,15,11,12,13,14]);
for(const name of ['color','brightness','search','grab','renderer','starting','closing','indicator','geometry','layer','detached','labelSignal'])
    assert.equal(released[name],1,name);
assert.equal(released.actorSignal,2);
assert.equal(rt._settings,null);
assert.equal(rt._orbPageSession,null);
assert.ok(errors.length>=3);
rt.disable();
assert.equal(released.renderer,1);
const other=new Runtime(), dying={};
const entry={labelIdleId:GLib.timeout_add(0,10,()=>false),labelVisibleId:1,label:{disconnect:mark('destroyedLabel')}};
other._dockPreviewHooks=new Map([[dying,entry]]);
other._restoreNativeDockIndicator=()=>{};
other._releaseDockPreviewHook(dying,entry,true);
assert.equal(released.destroyedLabel,1);
assert.equal(timers.size,0);
assert.equal(other._dockPreviewHooks.size,0);

const Preview=new Function('GLib','HOVER_DELAY_MS','LEAVE_GRACE_MS',
    'return class Preview {\n'+methods(preview,[
        ['_clearTimer(','_schedule('],
        ['_schedule(','onButtonHover('],
        ['onButtonHover(','_scheduleHide()'],
        ['_scheduleHide()','_getWindows('],
        ['_hidePopup()','destroy()'],
    ])+'\n}')(GLib,260,260);
const mgr=new Preview();
mgr._enabled=true;
const A={button:{get_parent:()=>true}},B={button:{get_parent:()=>true}};
let opened=null;
mgr._open=item=>{opened=item;};
mgr.onButtonHover(A,true);
const old=timers.get(mgr._showTimer);
mgr.onButtonHover(B,true);
const live=mgr._showTimer;
mgr.onButtonHover(A,false);
old();
assert.equal(mgr._showTimer,live);
timers.get(live)();
timers.delete(live);
assert.equal(opened,B);
let destroyed=0;
mgr._popup={destroy(){destroyed++;}};
mgr._popupAddedAsChrome=true;
mgr._layout={removeChrome(){throw Error('chrome disposed');}};
mgr._hidePopup();
assert.equal(destroyed,1);
assert.equal(mgr._popup,null);
assert.equal(mgr._popupAddedAsChrome,false);
console.log('Runtime and preview teardown: independent cleanup, stale timers, detached actors, Dock hooks and late hover PASS.');


// Real GPU integration teardown must continue after a foreign actor throws.
{
    const dockSource = await readFile(new URL(
        '../gnome-shell/vliq@wonderer.tech/liquidGlassDock.js', import.meta.url), 'utf8');
    const start = dockSource.indexOf('    disable() {');
    const end = dockSource.lastIndexOf('\n}');
    const done = [];
    const Backend = new Function('DEBUG_STATE_KEY', 'Main', 'GLib', 'console',
        'return class Backend {\n' + dockSource.slice(start, end) + '\n}')(
        'test-backend-debug', {}, {}, {warn() {}, error() {}});
    const backend = new Backend();
    Object.assign(backend, {
        _enabled: true, _vendor: {}, _externalGlobalStack: false,
        _stopShaderHealthWatch() {}, _stopDumpLoop() {},
        _cleanupTopPanelGlass() {throw Error('panel gone');},
        _cancelDockModeTransition() {done.push('transition');},
        _cleanupDockVerticalOffsetWatch() {throw Error('dock gone');},
        _nativeDashEntries: [{id:1},{id:2}],
        _releaseNativeDash(entry) {
            done.push(entry.id);
            if (entry.id === 1) throw Error('first Dock gone');
        },
        _cleanupDashToDockModeWatch() {done.push('dock settings');},
        _cleanupSharedCardAppearanceSync() {throw Error('appearance gone');},
        _popupGlassManager: {cleanup() {done.push('popup');}},
        _sharedAdaptiveTextManager: {cleanup() {done.push('text');}},
        _cleanupNativeNotificationStyler() {throw Error('notifications gone');},
        _osdManager: {cleanup() {done.push('osd');}},
        _logger: {cleanup() {done.push('logger');}},
        _unloadStylesheet() {done.push('stylesheet');},
    });
    backend.disable();
    assert.deepEqual(done, ['transition',1,2,'dock settings','popup','text','osd','logger','stylesheet']);
    assert.equal(backend._vendor, null);
    assert.equal(backend._enabled, false);
    assert.equal(backend._nativeDashEntries.length, 0);
    backend.disable();
    assert.equal(done.length, 9);
}
console.log('GPU backend isolated teardown PASS.');
