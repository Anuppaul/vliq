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

// Dock rebuilds can temporarily leave the icon container outside the named
// Dock. Searching the surrounding Shell tree can select another monitor or
// the Overview's background, which must never be styled as the native Dock.
const Background = new Function('Main', 'DOCK_PANEL_READY_CLASS', 'DOCK_PANEL_BACKGROUND_CLASS',
    'DOCK_GLASS_BACKGROUND_CLASS', 'return class Background {\n' +
    section(dock, '_findDockPanelBackground(container)', '_removeDockPanelBlur(actor)') +
    '\n' + section(dock, '_disconnectDockPanelBackgroundWatcher(entry)', '_applyDockPanelPaint(entry, enabled)') +
    '\n}')(Main, 'ready', 'panel', 'glass');
function actor(name, parent = null, styleClass = '') {
    const node = {children: [], get_name: () => name, get_parent: () => parent,
        get_style_class_name: () => styleClass, get_children() { return this.children; }};
    parent?.children.push(node);
    return node;
}
const shellGroup = actor('uiGroup');
Main.layoutManager = {uiGroup: shellGroup};
actor('other-dock-background', shellGroup, 'dash-background');
const movingContainer = actor('dashtodockDashContainer', shellGroup);
const backgrounds = new Background();
assert.equal(backgrounds._findDockPanelBackground(movingContainer), null,
    'a transitional Dock container must not select a foreign background');
const overviewDash = actor('dash', shellGroup);
actor('overview-background', overviewDash, 'dash-background');
assert.equal(backgrounds._findDockPanelBackground(actor('dashtodockDashContainer', overviewDash)), null,
    'the Overview dash does not own a native Dock background');
const dockRoot = actor('dashtodockContainer', shellGroup);
const dash = actor('dash', dockRoot);
const bg = actor('background', dash, 'dash-background');
const icons = actor('dashtodockDashContainer', dash);
assert.equal(backgrounds._findDockPanelBackground(icons), bg);
const handlers = new Map();
let sequence = 0;
bg.connect = (name, fn) => { handlers.set(++sequence, {name, fn}); return sequence; };
bg.disconnect = id => { assert.ok(handlers.delete(id)); };
const entry = {container: icons};
let removed = 0;
backgrounds._removePanelBackdrop = () => removed++;
assert.equal(backgrounds._watchDockPanelBackground(entry), bg);
const destroyed = [...handlers.values()].find(signal => signal.name === 'destroy');
assert.ok(destroyed, 'release observers and capture when the Dock background is destroyed');
destroyed.fn();
assert.equal(entry.panelBackgroundActor, null);
assert.equal(removed, 1);
bg.disconnect = () => assert.fail('attempted to disconnect from a disposed widget');
backgrounds._disconnectDockPanelBackgroundWatcher(entry);

// Release a live widget on subtree loss. This restores its original style
// and removes both observers while the actor is still valid.
const liveBg = actor('replacement', dash, 'dash-background');
dash.children = [liveBg, icons];
const liveHandlers = new Set();
liveBg.connect = () => { liveHandlers.add(++sequence); return sequence; };
liveBg.disconnect = id => assert.ok(liveHandlers.delete(id));
liveBg.get_style = () => 'native';
liveBg.set_style = style => { liveBg.style = style; };
const markers = new Set(['panel', 'glass', 'ready']);
liveBg.remove_style_class_name = marker => markers.delete(marker);
backgrounds._removeDockPanelBlur = () => {};
assert.equal(backgrounds._watchDockPanelBackground(entry), liveBg);
entry.panelPaintActive = true;
entry.container = movingContainer;
assert.equal(backgrounds._watchDockPanelBackground(entry), null);
assert.equal(entry.panelBackgroundActor, null);
assert.equal(liveHandlers.size, 0);
assert.equal(liveBg.style, 'native');
assert.equal(markers.size, 0);
console.log('Native API ownership: panel relayout, Date Menu rollback, Dock lifetime and background restoration PASS.');
