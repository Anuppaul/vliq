import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../gnome-shell/vliq@wonderer.tech/nativeCssIntegration.js',import.meta.url),'utf8');
const css=await readFile(new URL('../gnome-shell/vliq@wonderer.tech/runtime.css',import.meta.url),'utf8');
const stage={};const host={};
let material='liquid', constructed=0, seq=0;
const Shell={BlurMode:{BACKGROUND:1},BlurEffect:class{constructor(p){Object.assign(this,p);constructed++;}}};
const Main={layoutManager:{monitors:[{x:0,y:0,width:1920,height:1080}]}};
const glib={PRIORITY_DEFAULT_IDLE:200,SOURCE_REMOVE:0,idle_add(){return ++seq;},source_remove(){}};
const Integration=new Function('Shell','Main','GLib','global','MilkyActorPainter',
    source.replace(/^import[\s\S]*?;\s*$/gm,'').replace(/^export /gm,'')+'\nreturn NativeCssIntegration;')(
    Shell,Main,glib,{stage},class{});
const c=new Integration({vliqSettings:{get_string:()=>material},nativeBlur:true});
c._enabled=true;c._host=host;
const actor={mapped:true,visible:true,w:400,h:200,effects:new Map(),ids:new Map(),classes:new Set(),
    get_stage:()=>stage,has_allocation:()=>true,get_transformed_position:()=>[20,20],
    get_transformed_size(){return [this.w,this.h];},
    connect(name,cb){this.ids.set(++seq,{name,cb});return seq;},
    disconnect(id){this.ids.delete(id);},
    get_effect(n){return this.effects.get(n);},get_effects(){return [...this.effects.values()];},
    add_effect_with_name(n,e){this.effects.set(n,e);},
    remove_effect(e){for(const [n,v] of this.effects)if(v===e)this.effects.delete(n);},
    add_style_class_name(n){this.classes.add(n);},remove_style_class_name(n){this.classes.delete(n);}};
c._trackNativeBlur(actor,'card');
actor.w=0;c._syncNativeBlur();assert.equal(constructed,0);
actor.w=1920;actor.h=1080;c._syncNativeBlur();assert.equal(constructed,0);
actor.w=400;actor.h=200;c._syncNativeBlur();assert.equal(constructed,1);
assert.equal(actor.effects.get('vliq-native-material-blur').radius,14);
material='frosted';c._syncNativeBlur();assert.equal(constructed,1);
assert.equal(actor.effects.get('vliq-native-material-blur').radius,32);
material='milky';c._syncNativeBlur();assert.equal(actor.effects.size,0);
assert.equal(actor.classes.size,0);
material='liquid';c._syncNativeBlur();assert.equal(constructed,2);
actor.mapped=false;c._syncNativeBlur();assert.equal(actor.effects.size,0);
c._releaseNativeBlur(actor);assert.equal(actor.ids.size,0);
assert.equal(c._blurEntries.size,0);
for(const mode of ['liquid','frosted'])assert.ok(css.includes('vliq-native-material-'+mode));
console.log('Native material bounds, native blur modes, Milky no blur and cleanup PASS');
