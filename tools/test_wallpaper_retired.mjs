import assert from 'node:assert/strict';
import {readFile, access} from 'node:fs/promises';
const root = new URL('../gnome-shell/vliq@wonderer.tech/', import.meta.url);
for (const name of ['liquidGlassDock.js','appGridBackdrop.js','prefs.js','nativeCssIntegration.js']) {
    const source = await readFile(new URL(name, root), 'utf8');
    assert.doesNotMatch(source, /WallpaperAtmosphere|wallpaperAtmosphere|wallpaper-milky-tint|_atmosphereManager/);
}
for (const name of ['wallpaperAtmosphere.js','wallpaperAtmosphereConfig.js',
    'wallpaperAtmosphereEffect.js','wallpaperAtmospherePreferences.js']) {
    await assert.rejects(access(new URL(name, root)), {code:'ENOENT'});
}
const schema = await readFile(new URL('schemas/org.gnome.shell.extensions.vliq.gschema.xml',root),'utf8');
assert.doesNotMatch(schema, /name="wallpaper-(style|runtime-status|filmic|vignette|ambient|grain|adaptive-contrast)"/);
const installer = await readFile(new URL('../install.sh',root),'utf8');
assert.match(installer,/rm -f[\s\S]*?\$\{root\}\/wallpaperAtmosphere\.js/);
const overview = await readFile(new URL('appGridBackdrop.js',root),'utf8');
assert.match(overview,/new Shell\.BlurEffect/,'keep native Overview backdrop blur');
console.log('Wallpaper tint retired: no startup allocation, menu, schema or shipped module PASS');
