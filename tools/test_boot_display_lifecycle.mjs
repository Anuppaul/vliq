import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read = name => readFile(new URL('../gnome-shell/vliq@wonderer.tech/' + name, import.meta.url), 'utf8');
const [display, runtime, cards] = await Promise.all(['displayColor.js','runtime.js','shellCards.js'].map(read));
class Signals {
    constructor(){this.handlers=new Map();this.seq=0;}
    connect(name,cb){const id=++this.seq;this.handlers.set(id,{name,cb});return id;}
    disconnect(id){this.handlers.delete(id);}
    emit(name){for(const v of [...this.handlers.values()])if(v.name===name)v.cb();}
}
const stage={width:1920,height:1080};
const shell=new Signals();shell.stage=stage;
let leases=0;
shell.compositor={disable_unredirect(){leases++;},enable_unredirect(){leases--;}};
const host={mapped:true,width:1920,height:1080,has_allocation:()=>true,get_stage:()=>stage,
    effects:new Map(),get_effect(n){return this.effects.get(n);},
    add_effect_with_name(n,e){this.effects.set(n,e);},
    remove_effect(e){for(const [n,v] of this.effects)if(v===e)this.effects.delete(n);},
    queue_redraw(){}};
const layout=new Signals();layout._startingUp=false;
const session=new Signals();session.isLocked=false;
class Toggle extends Signals {
    constructor(props){super();Object.assign(this,props);}
    set checked(v){this.value=v;this.emit('notify::checked');}
    get checked(){return this.value;}
    destroy(){}
}
const Main={layoutManager:layout,sessionMode:session,panel:{statusArea:{quickSettings:{menu:{addItem(){}}}}}};
const Gio={File:{new_for_uri:()=>({get_parent:()=>({resolve_relative_path:()=>({})})})},FileIcon:class{}};
const Display=new Function('Clutter','Gio','Main','QuickToggle','getFullDesktopBrightnessHost','global','console',
    display.replace(/^import .*;$/gm,'').replace(/^export /gm,'').replaceAll('import.meta.url','"mock"')+
    '\nreturn DisplayColorManager;')({DesaturateEffect:class{}},Gio,Main,Toggle,()=>host,shell,{warn(){}});
const m=new Display();m.setup();
assert.equal(m._toggle.checked,false);assert.equal(leases,0);
layout._startingUp=true;m._toggle.checked=true;assert.equal(m._toggle.checked,false);
layout._startingUp=false;m._toggle.checked=true;assert.equal(leases,1);
layout.emit('monitors-changed');assert.equal(leases,0);assert.equal(m._toggle.checked,false);
m._toggle.checked=true;session.isLocked=true;session.emit('updated');
assert.equal(leases,0);assert.equal(m._toggle.checked,false);
session.isLocked=false;m._toggle.checked=true;assert.equal(leases,1);
shell.emit('shutdown');assert.equal(leases,0);assert.equal(m._toggle.checked,false);
m._toggle.checked=true;assert.equal(leases,0);
m.cleanup();assert.equal(host.effects.size,0);
assert.equal(layout.handlers.size+session.handlers.size+shell.handlers.size,0);
const next=new Display();next.setup();assert.equal(next._toggle.checked,false);next.cleanup();
const a=runtime.indexOf('    _waitForDesktopStartup() {'), b=runtime.indexOf('    _publishRendererStatus(',a);
const Runtime=new Function('Main','return class Runtime {\n'+runtime.slice(a,b)+'\n}')(Main);
const rt=new Runtime();layout._startingUp=true;let ready=false;
const waiting=rt._waitForDesktopStartup().then(()=>ready=true);
await Promise.resolve();assert.equal(ready,false);
layout._startingUp=false;layout.emit('startup-complete');await waiting;
assert.equal(ready,true);assert.equal(layout.handlers.size,0);
layout._startingUp=true;const cancelled=rt._waitForDesktopStartup();
rt._cancelDesktopStartup();await cancelled;assert.equal(layout.handlers.size,0);
const x=cards.indexOf('    _syncSceneLayers() {'),y=cards.indexOf('    _syncPaint() {',x);
const Scene=new Function('global','GLib','return class Scene {\n'+cards.slice(x,y)+'\n}')({stage},{get_monotonic_time:()=>1});
const c=new Scene();let allocated=0;
c._material={mapped:true,opacity:255,get_size:()=>[200,100],
    get_transformed_position:()=>[NaN,0],get_transformed_size:()=>[200,100]};
c._sceneRoot={};c._ensureSceneManager=()=>{allocated++;return {};};
c._syncSceneLayers();assert.equal(allocated,0);assert.equal(c._material.opacity,0);
c._material.get_transformed_position=()=>[0,0];c._material.get_transformed_size=()=>[0,100];
c._syncSceneLayers();assert.equal(allocated,0);
console.log('Cold startup gate, grayscale shutdown/lock/monitor reset and invalid shell-card geometry PASS.');

const overviewSource = (await read('overviewCloseGlass.js'))
    .replace(/^import\s[\s\S]*?;\s*$/gm, '').replace(/^export /gm, '');
const OverviewGlass = new Function('Main', 'GLASS_TEXT_PALETTE', 'console',
    overviewSource + '\nreturn OverviewCloseGlassManager;'
)(Main, {light: '#ffffff', dark: '#000000'}, {log() {}});
let disposedDisconnects = 0;
class SignalActor extends Signals {
    hide() {this.visible = false;}
    connectObject(...args) {
        const owner = args.pop();
        this._ownedIds = [];
        for (let i = 0; i < args.length; i += 2)
            this._ownedIds.push(this.connect(args[i], args[i + 1]));
        this._owner = owner;
        this._ownerId = owner.connect('destroy', () => this.disconnectObject(owner));
    }
    disconnectObject(owner) {
        assert.equal(this._owner, owner);
        for (const id of this._ownedIds)
            this.disconnect(id);
        owner.disconnect(this._ownerId);
        this._owner = null;
    }
    disconnect(id) {
        if (this.disposed)
            disposedDisconnects++;
        super.disconnect(id);
    }
    destroy() {
        this.emit('destroy');
        if (this._owner)
            this.disconnectObject(this._owner);
        this.handlers.clear();
        this.disposed = true;
    }
}
const button = new SignalActor();
Main.overview = new Signals();
Main.overview.dash = {showAppsButton: button};
const overview = new OverviewGlass({});
overview._enabled = true;
overview._root = new SignalActor();
overview._overview = new Signals();
overview._setupOverviewFrameLoop();
assert.ok(button.handlers.size, 'watch the native Show Apps button');
button.destroy();
const replacement = new SignalActor();
Main.overview.dash.showAppsButton = replacement;
Main.overview.emit('showing');
const rebound = replacement.handlers.size > 0;
Main.overview.dash.showAppsButton = {checked: false};
Main.overview.emit('showing');
assert.equal(replacement.handlers.size, 0, 'release a live button replaced by a Dash placeholder');
const lastButton = new SignalActor();
Main.overview.dash.showAppsButton = lastButton;
Main.overview.emit('showing');
assert.ok(lastButton.handlers.size, 'resume input tracking after the placeholder');
overview.cleanup();
assert.equal(disposedDisconnects, 0,
    'teardown must never disconnect signals on a disposed Dash button');
assert.equal(rebound, true, 'the next overview uses the replacement Show Apps button');
assert.equal(lastButton.handlers.size, 0, 'detach the live button on disable');
console.log('Overview Dash button replacement and teardown PASS.');
