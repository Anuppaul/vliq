import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const src=await readFile(new URL('../gnome-shell/vliq@wonderer.tech/orbThemeRuntime.js',import.meta.url),'utf8');
const a=src.indexOf('    _publishRendererStatus(value) {');
const b=src.indexOf('\n    disable() {',a);
let imports=0, gpu=0, native=0;
class Native {constructor(){native++;this.disables=0;} async enable(){} disable(){this.disables++;}}
class GPU {constructor(){gpu++;} async enable(){} disable(){}}
const C=new Function('LiquidGlassIntegration','NativeCssIntegration','loadLiquidGlassVendorModules','console','Main','global',
    'return class C {\n'+src.slice(a,b)+'\n}')(
    GPU,Native,async()=>{imports++;},{warn(){},log(){}},{layoutManager:{}},{});
function make(stage){
    const c=new C(), old=new Native();
    const cfg={'renderer-backend':'auto','renderer-runtime-status':''};
    Object.assign(c,{_liquidGlassIntegration:old,_rendererGeneration:0,
        _rendererSwitchPromise:Promise.resolve(),_settings:{
            get_int:()=>stage,get_string:k=>cfg[k],set_string:(k,v)=>cfg[k]=v},
        _syncOrbTaskbarMode(){},_closeMenu(){},_hideAppPreview(){}});
    return {c,old,cfg};
}
const imp=make(15);
await imp.c._switchRendererBackend();
assert.equal(imp.old.disables,0,'import-only must preserve existing native layout');
assert.equal(imp.c._liquidGlassIntegration,imp.old);
assert.equal(imports,1);assert.equal(gpu,0);
assert.match(imp.cfg['renderer-runtime-status'],/import-only complete/);
const detach=make(16);
await detach.c._switchRendererBackend();
assert.equal(detach.old.disables,1);
assert.equal(detach.c._liquidGlassIntegration,null);
assert.equal(imports,1,'teardown-only must not import vendor');
assert.equal(gpu,0);
assert.match(detach.cfg['renderer-runtime-status'],/teardown-only complete/);
console.log('GPU controls: import-only preserves layout; teardown-only performs no vendor import PASS');
