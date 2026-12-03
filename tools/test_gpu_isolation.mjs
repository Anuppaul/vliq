import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const src=await readFile(new URL('../gnome-shell/vliq@wonderer.tech/liquidGlassDock.js',import.meta.url),'utf8');
const a=src.indexOf('    async enable() {');
const b=src.indexOf('    _ensureFullGlassOpticsProfile() {',a);
const helperStart=src.indexOf('    _isolationAllows(');
const helper=helperStart>=0 ? src.slice(helperStart,a) : '';
async function run(stage){
    const events=[];
    const mark=name=>()=>events.push(name);
    const M=class{setup(){}};
    const vendor={root:'mock',Logger:class{},setUtilsLogger(){},OsdManager:M};
    const deps={loadLiquidGlassVendorModules:async()=>vendor,canonicalVendorRoot:()=> 'mock',
        validateVendorApi(){},createLiquidGlassSettings:()=>({}),activeUpstreamExtensionRoot:()=>null,
        OrbGlassManager:M,SpotlightGlassManager:M,ShellCardGlassManager:M,PopupGlassManager:M,
        AppGridBackdropManager:M,OverviewCloseGlassManager:M,SharedAdaptiveTextManager:M,
        VLIQ_GLASS_ROLES:{osdCard:{}},Main:{layoutManager:{connect:()=>1}},
        GLib:{PRIORITY_DEFAULT:0,timeout_add:()=>1},console:{log(){},warn(){},error(){}}};
    const C=new Function(...Object.keys(deps),'return class C {\n'+helper+src.slice(a,b)+'\n}')(...Object.values(deps));
    const c=new C();
    Object.assign(c,{_isolationStage:stage,_vliqSettings:{get_string:()=> 'liquid',get_int:()=>stage},
        _managerHealth:{},_nativeDashEntries:[],_ensureFullGlassOpticsProfile:mark('profile'),
        _applyFrostedCrystalSettings(){},_loadStylesheet:mark('style'),_syncMilkyAppearanceClass(){},
        _setupTopPanelGlass:mark('panel'),_setupSharedCardAppearanceSync:mark('appearance'),
        _setupUbuntuDockBridge:async()=>events.push('dock'),_setupDashToDockModeWatch(){},
        _setupDockVerticalOffsetWatch(){},_dockIsPanelMode:()=>false,_findNativeDashToDock(){},
        _setupDiagnostics:mark('diagnostics'),_installDebugState(){},_watchShaderHealth(){},
        _setupNativeNotificationStyler:mark('notification'),_installMilkyOsdAdapter(){},
        _syncMilkyOsdMaterial(){}});
    await c.enable();
    return {events,health:Object.keys(c._managerHealth)};
}
const zero=await run(0);
assert.equal(zero.events.length,0,'vendor-only must not initialize material or chrome');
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
assert.ok(all.health.includes('osdManager'));
assert.ok(all.events.includes('diagnostics'));
console.log('GPU isolation: vendor-only, panel, cumulative boundaries and production path PASS.');
