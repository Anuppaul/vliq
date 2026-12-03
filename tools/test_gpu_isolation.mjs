import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const src=await readFile(new URL('../gnome-shell/vliq@wonderer.tech/liquidGlassDock.js',import.meta.url),'utf8');
const a=src.indexOf('    async enable() {');
const b=src.indexOf('    _ensureFullGlassOpticsProfile() {',a);
const helperStart=src.indexOf('    _isolationAllows(');
const helper=helperStart>=0 ? src.slice(helperStart,a) : '';
async function run(stage, {failAt, external = false} = {}){
    const events=[];
    const teardown=[];
    const released=name=>()=>teardown.push(name);
    const fail=name=>{if(failAt===name) throw new Error(name);};
    const mark=name=>()=>events.push(name);
    const M=class{setup(){}};
    const vendor={root:'mock',Logger:class{constructor(){fail('logger');}},OsdManager:M,
        setUtilsLogger(logger){if(!logger) teardown.push('logger');},
        stopGlassRingSampler:released('sampler'), adaptiveColorTweener:{stopAll:released('animations')},
        destroySharedBackgroundSource:released('background'), releaseAllClonedWindowActors:released('clones')};
    const deps={loadLiquidGlassVendorModules:async()=>vendor,canonicalVendorRoot:()=> 'mock',
        validateVendorApi(){fail('validation');},createLiquidGlassSettings:()=>{fail('settings');return {};},
        activeUpstreamExtensionRoot:()=>external?'mock':null, DEBUG_STATE_KEY:'test-isolation-debug',
        OrbGlassManager:M,SpotlightGlassManager:M,ShellCardGlassManager:M,PopupGlassManager:M,
        AppGridBackdropManager:M,OverviewCloseGlassManager:M,SharedAdaptiveTextManager:M,
        VLIQ_GLASS_ROLES:{osdCard:{}},Main:{layoutManager:{connect:()=>1}},
        GLib:{PRIORITY_DEFAULT:0,timeout_add:()=>1},console:{log(){},warn(){},error(){}}};
    const disable=src.slice(src.indexOf('    disable() {'),src.lastIndexOf('\n}'));
    const C=new Function(...Object.keys(deps),'return class C {\n'+helper+src.slice(a,b)+disable+'\n}')(...Object.values(deps));
    const c=new C();
    Object.assign(c,{_isolationStage:stage,_vliqSettings:{get_string:()=> 'liquid',get_int:()=>stage},
        _managerHealth:{},_nativeDashEntries:[],_ensureFullGlassOpticsProfile:mark('profile'),
        _applyFrostedCrystalSettings(){},_loadStylesheet:mark('style'),_syncMilkyAppearanceClass(){},
        _setupTopPanelGlass:mark('panel'),_setupSharedCardAppearanceSync:mark('appearance'),
        _setupUbuntuDockBridge:async()=>events.push('dock'),_setupDashToDockModeWatch(){},
        _setupDockVerticalOffsetWatch(){},_dockIsPanelMode:()=>false,_findNativeDashToDock(){},
        _setupDiagnostics:mark('diagnostics'),_installDebugState(){},_watchShaderHealth(){},
        _setupNativeNotificationStyler:mark('notification'),_installMilkyOsdAdapter(){},
        _syncMilkyOsdMaterial(){},_stopShaderHealthWatch(){},_stopDumpLoop(){},
        _cleanupSharedCardAppearanceSync:released('appearance')});
    if(failAt) await assert.rejects(c.enable(),{message:failAt});
    else await c.enable();
    const health=Object.keys(c._managerHealth);
    const foreignDebug={};
    globalThis[deps.DEBUG_STATE_KEY]=foreignDebug;
    c.disable();
    c.disable();
    const debugPreserved=globalThis[deps.DEBUG_STATE_KEY]===foreignDebug;
    delete globalThis[deps.DEBUG_STATE_KEY];
    return {events,health,teardown,debugPreserved};
}
const zero=await run(0);
assert.equal(zero.events.length,0,'vendor-only must not initialize material or chrome');
assert.deepEqual(zero.teardown,[],'import-only disable must not touch compositor resources');
assert.equal(zero.debugPreserved,true);
for(const failAt of ['validation','settings','logger']){
    const failed=await run(1,{failAt,external:true});
    assert.deepEqual(failed.teardown,[],failAt+' failure has no renderer resources to release');
    assert.equal(failed.debugPreserved,true);
}
const upstream=await run(1,{external:true});
assert.deepEqual(upstream.teardown,['appearance'],'release only VLIQ resources on an external renderer');
const two=await run(2);
assert.deepEqual(two.events,['profile','style','panel']);
assert.deepEqual(two.health,[]);
const eight=await run(8);
assert.ok(eight.events.includes('dock'));
assert.ok(eight.health.includes('popupGlassManager'));
assert.ok(eight.health.includes('shellCardGlassManager'));
assert.ok(!eight.health.includes('appGridBackdropManager'));
assert.ok(!eight.events.includes('notification'));
const all=await run(-1);
assert.deepEqual(all.teardown,['sampler','animations','background','clones','appearance','logger'],
    'a started standalone renderer still releases its resources exactly once');
assert.ok(all.health.includes('osdManager'));
assert.ok(all.events.includes('diagnostics'));
console.log('GPU isolation: vendor-only, panel, cumulative boundaries and production path PASS.');
