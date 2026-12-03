import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const src=await readFile(new URL('../gnome-shell/vliq@wonderer.tech/spotlightSearch.js',import.meta.url),'utf8');
const clean=src.replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const Shell={ActionMode:{NORMAL:1,OVERVIEW:2,ALL:-1,SYSTEM_MODAL:32,LOCK_SCREEN:4}};
const Main={sessionMode:{isLocked:false,isGreeter:false},actionMode:1,overview:{visible:false}};
const Controller=new Function('Main','Shell','return '+clean.slice(clean.indexOf('class SpotlightSearchController')))(Main,Shell);
const c=Object.create(Controller.prototype);
c._enabled=true;c._visible=false;c._pendingOpen=false;
let opened=0;
c._open=()=>opened++;
c.toggle();
assert.equal(opened,1);
for(const mode of [4,8,16,32,64,128,-1,0]){
    Main.actionMode=mode;c.toggle();
}
assert.equal(opened,1);
Main.actionMode=1;Main.sessionMode.isLocked=true;c.toggle();
Main.sessionMode.isLocked=false;Main.sessionMode.isGreeter=true;c.toggle();
Main.sessionMode=null;c.toggle();
assert.equal(opened,1);
Main.sessionMode={isLocked:false,isGreeter:false};Main.actionMode=2;c.toggle();
assert.equal(opened,2);
const original=Controller.prototype._open;
c._settings={get_boolean:()=>true};
c._ensureUi=()=>{throw Error('locked session reached UI construction');};
Main.sessionMode.isLocked=true;original.call(c);
Main.sessionMode.isLocked=false;
assert.match(src,/Clutter\.GrabState\?\.ALL/);
assert.doesNotMatch(src,/Clutter\.GrabState\.ALL/);
// Exercise the actual GNOME 50 _open path, where neither the enum nor
// get_seat_state exists. A rejected legacy grab must still be released.
const layer = {opacity:0,show(){},ease(){},contains(){return false;}};
let focus=layer, handle={}, closes=0, focused=0;
Main.actionMode=1;
Main.pushModal=()=>handle;
const NativeController=new Function('Main','Shell','Clutter','global','console',
    'return '+clean.slice(clean.indexOf('class SpotlightSearchController')))(
    Main,Shell,{AnimationMode:{EASE_OUT_QUAD:1}},
    {stage:{get_key_focus:()=>focus}},{warn(){}});
const native=Object.create(NativeController.prototype);
Object.assign(native,{_enabled:true,_visible:false,_settings:{get_boolean:()=>true},
    _layer:layer,_card:{ease(){}},_entry:{grab_key_focus(){focused++;}},
    _ensureUi(){},_syncGeometry(){},_clearSearch(){},
    _scheduleAdaptiveTextRefresh(){},close(){closes++;this._visible=false;}});
native._open();
assert.equal(focused,1);
assert.equal(closes,0);
native._visible=false;
focus={};
native._open();
assert.equal(closes,1);
native._visible=false;
focus=layer;handle=null;
native._open();
assert.equal(closes,2);
console.log('Spotlight session guard: lock, greeter, modal and normal/overview PASS.');
