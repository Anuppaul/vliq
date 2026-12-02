import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const root=new URL('../gnome-shell/vliq@wonderer.tech/',import.meta.url);
const panel=await readFile(new URL('bottomTaskbar.js',root),'utf8');
const dock=await readFile(new URL('liquidGlassDock.js',root),'utf8');
function section(source,a,b){
    const i=source.indexOf('    '+a),j=source.indexOf('\n    '+b,i+1);
    assert.ok(i>=0&&j>i,a);
    return source.slice(i,j);
}
const Taskbar=new Function('return class Taskbar {\n'+
    section(panel,'_hookNativePanelRelayout()','setup()')+'\n}')();
let nativeCalls=0, placements=0;
const base=function(n){nativeCalls++;return this.value+n;};
const layout={value:10};
Object.defineProperty(layout,'_updateBoxes',{value:base,writable:true,configurable:true,enumerable:false});
const descriptor=Object.getOwnPropertyDescriptor(layout,'_updateBoxes');
const bar=new Taskbar();
bar._layout=layout;bar._enabled=true;bar._placePanel=()=>placements++;
bar._hookNativePanelRelayout();
const first=layout._updateBoxes;
bar._hookNativePanelRelayout();
assert.equal(layout._updateBoxes,first);
assert.equal(first.call(layout,2),12);
assert.equal(placements,1);
bar._unhookNativePanelRelayout();
assert.deepEqual(Object.getOwnPropertyDescriptor(layout,'_updateBoxes'),descriptor);
bar._hookNativePanelRelayout();
const installed=layout._updateBoxes;
const later=function(...args){return installed.apply(this,args);};
layout._updateBoxes=later;
bar._unhookNativePanelRelayout();
assert.equal(layout._updateBoxes,later);
bar._enabled=true;
assert.equal(later.call(layout,3),13);
assert.equal(placements,1);
assert.equal(nativeCalls,2);
const inherited=Object.create({_updateBoxes:base});
bar._layout=inherited;
bar._hookNativePanelRelayout();
bar._unhookNativePanelRelayout();
assert.equal(Object.hasOwn(inherited,'_updateBoxes'),false);
class Parent{
    constructor(){this.children=[];}
    get_children(){return this.children;}
    remove_child(a){this.children=this.children.filter(x=>x!==a);a.parent=null;}
    insert_child_at_index(a,i){this.children.splice(i,0,a);a.parent=this;}
    add_child(a){if(this.reject)throw Error('native add failed');this.insert_child_at_index(a,this.children.length);if(this.partial)throw Error('partial add');}
}
const left=new Parent(),right=new Parent();
const date={get_parent(){return this.parent;}},other={};
left.add_child(other);left.add_child(date);
right.reject=true;
assert.equal(bar._moveNativeDate(date,right),false);
assert.equal(date.parent,left);
assert.equal(left.children[1],date);
right.reject=false;right.partial=true;
assert.equal(bar._moveNativeDate(date,right),false);
assert.equal(date.parent,left);
assert.equal(right.children.length,0);
right.partial=false;
assert.equal(bar._moveNativeDate(date,right),true);
assert.equal(date.parent,right);
assert.equal(bar._moveNativeDate(date,left,1),true);
assert.equal(left.children[1],date);
const active=1, inactive=0;
let ext=null;
const Main={extensionManager:{lookup:()=>ext}};
const Gio={File:{new_for_path:()=>({query_exists:()=>true})}};
const GLib={build_filenamev:a=>a.join('/')};
const Dock=new Function('Main','Gio','GLib','ExtensionState','UBUNTU_DOCK_UUID',
    'return class Dock {\n'+section(dock,'async _setupUbuntuDockBridge()','_disconnectNativeDockSignals(entry)')+'\n}'
)(Main,Gio,GLib,{ACTIVE:active},'ubuntu-dock');
const manager=new Dock();manager._enabled=true;manager._enableGeneration=1;
const container={}, native={dash:{_dashContainer:container}};
ext={state:active,stateObj:{dockManager:{_allDocks:[native]}}};
assert.equal(manager._nativeDockForContainer(container),native);
ext.state=inactive;
assert.equal(manager._nativeDockForContainer(container),null);
assert.equal(manager._ubuntuDockManager,null);
ext.state=active;ext.stateObj.dockManager={_allDocks:{}};
assert.equal(manager._nativeDockForContainer(container),null);
let resolve;
manager._loadUbuntuDockModule=()=>new Promise(r=>{resolve=r;});
ext={state:active,path:'/mock'};
const pending=manager._setupUbuntuDockBridge();
const previous=ext;
ext={state:active,stateObj:{dockManager:{_allDocks:[native]}}};
resolve({dockManager:{_allDocks:[]}});
await pending;
assert.equal(manager._ubuntuDockModule,null);
assert.equal(manager._nativeDockForContainer(container),native);
ext=previous;
const livePending=manager._setupUbuntuDockBridge();
resolve({dockManager:{allDocks:[native]}});
await livePending;
assert.equal(manager._nativeDockForContainer(container),native);
ext.state=inactive;
assert.equal(manager._nativeDockForContainer(container),null);
assert.equal(manager._ubuntuDockModule,null);
ext.state=active;
const stale=manager._setupUbuntuDockBridge();
manager._enabled=false;manager._enableGeneration++;
resolve({dockManager:{allDocks:[native]}});
await stale;
assert.equal(manager._ubuntuDockModule,null);
assert.equal(manager._nativeDockForContainer(container),null);
console.log('Native API ownership: detachable relayout, descriptor restore, Date Menu rollback and stale Dock manager PASS.');
