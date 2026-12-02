"""Select the self-contained GNOME Store profile at build time.

The development checkout retains its local hot-reload workflow. All changes
below are readable source in the actual ZIP, not runtime patching or eval.
Exact anchors fail closed if the shared runtime changes incompatibly.
"""
import posixpath
import re

OLD_SCHEMA = "org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com"
STORE_SCHEMA = "org.gnome.shell.extensions.vliq.renderer"
VENDOR = "vendor/liquid-glass/dist/"


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError("Store profile anchor changed: " + old[:100])
    return source.replace(old, new, 1)


def section(source, start, end, replacement):
    a = source.index(start)
    b = source.index(end, a + len(start))
    return source[:a] + replacement + source[b:]


def apply(payload, root):
    def read(name):
        return payload[name].decode("utf-8")

    def write(name, source):
        payload[name] = source.encode("utf-8")

    # GNOME owns stylesheet loading and the submitted entry point. No
    # revision markers, GSettings-driven imports, or runtime update loader.
    payload["extension.js"] = (root / "tools/ego/extension.js").read_bytes()
    payload["stylesheet.css"] = payload.pop("runtime.css")
    payload["storeLogging.js"] = (root / "tools/ego/storeLogging.js").read_bytes()
    canonical = "schemas/org.gnome.shell.extensions.vliq.gschema.xml"
    write(canonical, replace_once(read(canonical), "  </schema>", """    <key name="store-debug-logging" type="b">
      <default>false</default>
      <summary>Verbose local diagnostic logging</summary>
      <description>Off by default. Writes only to the local GNOME Shell journal.</description>
    </key>
  </schema>"""))

    # Package-relative paths also work for distro/system installations.
    name = "orbThemeRuntime.js"
    s = read(name)
    s = section(s, "function createCanonicalVLIQSettings(uuid) {",
                "export default class VLIQRuntime", "")
    s = section(s, "        // Runtime revisions are hot-swapped",
                "        this._shellSettings =", "        this._settings = this.getSettings();\n\n")
    s = replace_once(s, "const VLIQ_SCHEMA_ID = 'org.gnome.shell.extensions.vliq';\n", "")
    # GNOME owns the Store instance; no development global singleton or
    # name-based destruction of unrelated actors.
    s = replace_once(s, "const RUNTIME_SINGLETON_KEY = '__vliqDesktopActiveRuntime';\n",
                "")
    s = section(s, "        const previousRuntime = globalThis[RUNTIME_SINGLETON_KEY];",
                "        this._disabled = false;",
                "")
    s = replace_once(s, "        globalThis[RUNTIME_SINGLETON_KEY] = this;\n",
                "")
    s = replace_once(s, "        if (globalThis[RUNTIME_SINGLETON_KEY] === this)\n            delete globalThis[RUNTIME_SINGLETON_KEY];\n",
                "")
    s = replace_once(s, "        this._removeStaleLayers();\n",
                "")
    s = section(s, "    _removeStaleLayers() {",
                "    _createLayer() {",
                "")
    write(name, s)

    # Own a dedicated Spotlight shortcut without replacing GNOME input
    # source handlers. Keep read-only conflict detection.
    name = "spotlightSearch.js"
    s = read(name)
    s = replace_once(s, "import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';\n",
                "")
    s = replace_once(s, "const INPUT_SOURCE_KEYBINDING = 'switch-input-source';\n",
                "")
    s = section(s, "function isSuperSpace(",
                "function safeDescription(",
                "")
    s = replace_once(s, "        this._inputSourceManager = null;\n        this._spotlightKeybindingInstalled = false;\n        this._inputSourceHandlerOverridden = false;",
                "        this._spotlightKeybindingInstalled = false;")
    s = section(s, "        try {\n            this._inputSourceManager =",
                "        this._settingsChangedId =",
                "")
    s = replace_once(s, "            this._wmKeySettings.connect(\n                'changed::' +\n                    INPUT_SOURCE_KEYBINDING,\n                () => this._syncShortcut()\n            );",
                "            this._wmKeySettings.connect('changed', () => this._syncShortcut());")
    s = section(s, "    _syncShortcut() {",
                "    _sessionAllowsSearch() {",
                "    _syncShortcut() {\n        this._uninstallShortcut();\n        if (!this._enabled || !this._settings.get_boolean('spotlight-enabled')) {\n            this.close(true);\n            return;\n        }\n        try {\n            const normalize = value => String(value).replace(/\\s+/g, '').toLowerCase()\n                .replace(/^(?:<[^>]+>)+/, modifiers =>\n                    (modifiers.match(/<[^>]+>/g) ?? []).sort().join(''));\n            const reserved = new Set([\n                ...this._wmKeySettings.get_strv('switch-input-source'),\n                ...this._wmKeySettings.get_strv('switch-input-source-backward'),\n            ].map(normalize));\n            const requested = this._settings.get_strv(KEYBINDING_NAME);\n            if (!requested.length || requested.some(key => reserved.has(normalize(key)))) {\n                console.warn('[VLIQ][Spotlight] Input-source shortcut conflict; leaving GNOME unchanged');\n                return;\n            }\n            const action = Main.wm.addKeybinding(\n                KEYBINDING_NAME, this._settings, Meta.KeyBindingFlags.NONE,\n                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,\n                () => this.toggle());\n            this._spotlightKeybindingInstalled = action !== Meta.KeyBindingAction.NONE;\n        } catch {\n            this._spotlightKeybindingInstalled = false;\n        }\n        if (!this._spotlightKeybindingInstalled)\n            console.warn('[VLIQ][Spotlight] Shortcut unavailable');\n    }\n\n    _uninstallShortcut() {\n        const installed = this._spotlightKeybindingInstalled;\n        this._spotlightKeybindingInstalled = false;\n        if (installed) {\n            try { Main.wm.removeKeybinding(KEYBINDING_NAME); } catch {}\n        }\n    }\n\n")
    s = replace_once(s, "        this._inputSourceManager = null;\n",
                "")
    write(name, s)
    s = read(canonical)
    s = replace_once(s, "['&lt;Super&gt;space']", "['&lt;Super&gt;&lt;Alt&gt;space']")
    s = replace_once(s, "search with Super+Space.", "search with Super+Alt+Space by default.")
    write(canonical, s)

    name = "liquidGlassDock.js"
    s = read(name)
    s = section(s, "function canonicalExtensionRoot() {",
                "export function canonicalVendorRoot()", """function canonicalExtensionRoot() {
    return Gio.File.new_for_uri(import.meta.url).get_parent().get_path();
}

""")
    s = section(s, "function activeUpstreamExtensionRoot() {",
                "export function createLiquidGlassSettings()", "")
    s = section(s, "export function createLiquidGlassSettings() {",
                "async function importVendorModules(root)", """export function createLiquidGlassSettings() {
    const source = Gio.SettingsSchemaSource.new_from_directory(
        GLib.build_filenamev([canonicalExtensionRoot(), 'schemas']),
        null, false);
    const schema = source.lookup(GLASS_SCHEMA, false);
    if (!schema)
        throw new Error('VLIQ bundled renderer schema is missing');
    return new Gio.Settings({settings_schema: schema});
}

""")
    # Literal package-local imports: preserve optional GPU initialization and
    # native CSS fallback, but never discover/import another extension's code.
    s, count = re.subn(r"import\(moduleUri\(root, '([^']+)'\)\)",
                      r"import('./vendor/liquid-glass/\1')", s)
    if count != 11:
        raise ValueError("Unexpected bundled renderer import list")
    s = section(s, "export async function loadLiquidGlassVendorModules(",
                "export class LiquidGlassIntegration", """let bundledVendorPromise = null;

export function loadLiquidGlassVendorModules() {
    if (!bundledVendorPromise) {
        bundledVendorPromise = importVendorModules(canonicalVendorRoot())
            .catch(error => {
                bundledVendorPromise = null;
                throw error;
            });
    }
    return bundledVendorPromise;
}

""")
    s = section(s, "const UPSTREAM_EXTENSION_UUID =", "const GLASS_SCHEMA =", "")
    s = section(s, "const VENDOR_CACHE_KEY =", "const DEBUG_STATE_KEY =", "")
    s = replace_once(s, """        const externalRoot = activeUpstreamExtensionRoot();
        this._externalGlobalStack = Boolean(
            externalRoot &&
            externalRoot === this._vendor.root
        );""", "        this._externalGlobalStack = false;")
    s = replace_once(s, "import GObject from 'gi://GObject';\n", "")
    # Ubuntu Dock compatibility uses the active manager, not an external
    # dynamic module import. Actor discovery remains available as fallback.
    s = section(s, "    async _setupUbuntuDockBridge() {",
                "    _nativeDockForContainer(container)", """    async _setupUbuntuDockBridge() {
        this._refreshUbuntuDockManager();
    }

    _refreshUbuntuDockManager() {
        this._ubuntuDockManager = null;
        try {
            const extension = Main.extensionManager.lookup(UBUNTU_DOCK_UUID);
            if (this._enabled && extension?.state === ExtensionState.ACTIVE)
                this._ubuntuDockManager = extension.stateObj?.dockManager ?? null;
        } catch {}
    }

""")
    # No development diagnostic shortcuts, dump loop or global debug API
    # installed by the Store runtime. Keep internal effect bookkeeping.
    s = re.sub(r"^\s*this\._installDebugState\(\);\n", "\n", s, flags=re.M)
    s = replace_once(s, "        this._setupDiagnostics();\n", "")
    s = section(s, "    _setupDiagnostics() {", "    _installDebugState() {", "")
    s = replace_once(s, "        startGlassRingSampler: liquidEffect.startGlassRingSampler,\n        stopGlassRingSampler: liquidEffect.stopGlassRingSampler,\n        flushGlassRing: liquidEffect.flushGlassRing,\n",
                "")
    s = replace_once(s, "        this._dumpLoopId = 0;\n        this._dumpSettingsId = 0;\n        this._dumpKeybindingInstalled = false;\n        this._glassRingSamplerActive = false;\n",
                "")
    s = section(s, "        this._stopDumpLoop();\n\n        if (this._dumpSettingsId",
                "        if (!this._externalGlobalStack) {",
                "")
    s = section(s, "            try {\n                this._vendor?.stopGlassRingSampler();",
                "            // Match upstream teardown ordering",
                "")
    s = section(s, "    _installDebugState() {", "    disable() {", "")
    s = replace_once(s, "        if (globalThis[DEBUG_STATE_KEY])\n            delete globalThis[DEBUG_STATE_KEY];\n", "")
    s = replace_once(s, "const DEBUG_STATE_KEY = '__vliqLiquidGlassDebugV2';\n", "")
    write(name, s)

    name = "prefs.js"
    s = section(read(name), "function createLiquidGlassSettings(extensionDir) {",
                "function addPage(", """function createLiquidGlassSettings(extensionDir) {
    const source = Gio.SettingsSchemaSource.new_from_directory(
        extensionDir.get_child('schemas').get_path(), null, false);
    const schema = source.lookup(LIQUID_GLASS_SCHEMA, false);
    if (!schema)
        throw new Error('VLIQ bundled renderer schema is missing');
    return new Gio.Settings({settings_schema: schema});
}

""")
    s = replace_once(s,
        "Super+Space opens VLIQ Search. GNOME’s input-source shortcut is restored automatically when this is disabled.",
        "Super+Alt+Space opens VLIQ Search by default. GNOME’s input-source shortcut is never overridden.")
    s = replace_once(s, "accelerator: '<Super>space',",
        "accelerator: settings.get_strv('spotlight-keybinding')[0] ?? '',")
    write(name, s)

    # Independent GSettings storage, not just a different schema filename.
    old = "schemas/" + OLD_SCHEMA + ".gschema.xml"
    new = "schemas/" + STORE_SCHEMA + ".gschema.xml"
    xml = payload.pop(old).decode("utf-8")
    xml = replace_once(xml, OLD_SCHEMA, STORE_SCHEMA)
    xml = replace_once(xml, "/org/gnome/shell/extensions/liquid-glass/",
                       "/org/gnome/shell/extensions/vliq/renderer/")
    # The Store has its own bounded logging option, not a dump recorder.
    for key in ("enable-dump-shortcut", "dump-loop-keybinding", "glass-debug-diagnostics"):
        xml, count = re.subn(r'    <key name="' + key + r'"[^>]*>.*?</key>\n',
                             "", xml, flags=re.S)
        if count != 1:
            raise ValueError("Expected exactly one retired debug key: " + key)
    write(new, xml)
    for name in ("liquidGlassDock.js", "prefs.js"):
        write(name, replace_once(read(name), OLD_SCHEMA, STORE_SCHEMA))

    # All explicitly registered renderer types must be unique to VLIQ,
    # including implicitly named GJS actor subclasses.
    for name in list(payload):
        if not name.startswith(VENDOR) or not name.endswith(".js"):
            continue
        s = read(name)
        s = re.sub(r"GTypeName:\s*'([^']+)'",
                   lambda m: "GTypeName: 'VLIQ" + m[1] + "'", s)
        s = re.sub(r"GObject\.registerClass\((\s*(?://[^\n]*\n\s*)*)class\s+(\w+)\s+extends",
                   lambda m: "GObject.registerClass({GTypeName: 'VLIQ" + m[2] + "'}," +
                   m[1] + "class " + m[2] + " extends", s)
        if "GObject.registerClass" in s and (
                s.count("GObject.registerClass") != s.count("GTypeName: 'VLIQ")):
            raise ValueError("Unisolated GObject registration: " + name)
        if name.endswith("/capture/uiLayerSampler.js"):
            s = replace_once(s, "gtypeName.startsWith('LiquidGlass')",
                             "gtypeName.startsWith('VLIQLiquidGlass') || gtypeName.startsWith('LiquidGlass')")
        if name.endswith("/liquidEffect.js"):
            # Preserve paint counts used by readiness/fallback; discard
            # snapshots consumed exclusively by the development dump.
            s = replace_once(s, "export { noteStrandEntry, setGlassRingArmed, isGlassRingArmed, startGlassRingSampler, stopGlassRingSampler, flushGlassRing } from './diagnostics/glass.js';\n",
                        "")
            s = replace_once(s, "        this._diagLast = null;\n",
                        "")
            s = replace_once(s, "        this._diagLastPaintLogAt = 0;\n        this._diagEnabled = false;\n        this._diagLastSnapshotAt = 0;\n",
                        "")
            s = replace_once(s, "        this._diagFirstPaintLogged = false;\n",
                        "")
            s = replace_once(s, "            enabled => { this._diagEnabled = enabled; },\n",
                        "")
            s = replace_once(s, "        this._notePaint();",
                        "        this._diagPaintCount++;")
            s = replace_once(s, "        this._snapshotPaint(srcTex, effectiveTex, capture, paintOpacity);",
                        "        this._diagCompositedPaintCount++;")
            s = section(s, "    _notePaint() {",
                        "    _runLiveGeometryHook() {",
                        "")
            s = section(s, "    _snapshotPaint(srcTex, effectiveTex, capture, paintOpacity) {",
                        "    getCaptureClipRect() {",
                        "")
        if name.endswith("/rendering/material.js"):
            s = replace_once(s, "    _setDiagnostics;\n",
                        "")
            s = replace_once(s, "constructor(_settings, _uniforms, _blur, _setDiagnostics,\n                _onFrostChanged = null)",
                        "constructor(_settings, _uniforms, _blur, _onFrostChanged = null)")
            s = replace_once(s, "        this._setDiagnostics = _setDiagnostics;\n",
                        "")
            s = section(s, "        // ── glass-debug-diagnostics (bool)",
                        "    }\n    setAnimationScale(scale) {",
                        "")
        if name.endswith("/capture/windowCulling.js"):
            s = replace_once(s, "'lg-cull-opt-out'", "'vliq-lg-cull-opt-out'")
        if name.endswith("/diagnostics/glass.js"):
            s = "// Store renderer ownership registry. Readiness counters live on LiquidEffect.\n// The development ring recorder and Looking Glass dump do not ship.\nimport { releaseFrameSerialHook } from '../rendering/frameClock.js';\n\nconst liveEffects = new Set();\nexport const blurCacheDefault = true;\nexport const nestedRoiDefault = true;\n\nexport function isLiveGlassEffect(effect) {\n    return liveEffects.has(effect);\n}\n\nexport function registerGlassEffect(effect) {\n    liveEffects.add(effect);\n}\n\nexport function unregisterGlassEffect(effect) {\n    if (liveEffects.delete(effect) && liveEffects.size === 0)\n        releaseFrameSerialHook();\n}\n"
        write(name, s)

    # Suppress routine success logs by default; deduplicate warnings/errors.
    # The logging helper is real runtime behavior, not a scanner suppression.
    for name in list(payload):
        if not name.endswith('.js') or name in ('storeLogging.js', 'extension.js'):
            continue
        s = read(name)
        s, exceptions = re.subn(r'\blogError\s*\(', 'storeException(', s)
        s, count = re.subn(r'\bconsole\.(log|debug|warn|error)\s*\(',
                           lambda m: {'log': 'storeLog', 'debug': 'storeLog',
                                      'warn': 'storeWarn', 'error': 'storeError'}[m[1]] + '(', s)
        if count or exceptions:
            relative = posixpath.relpath('storeLogging.js', posixpath.dirname(name) or '.')
            if not relative.startswith('.'):
                relative = './' + relative
            s = 'import {storeLog, storeWarn, storeError, storeException} from ' + repr(relative) + ';\n' + s
            write(name, s)

    # Drop unreachable JS only after following actual package-local import
    # and re-export edges. Any computed dynamic import fails the build.
    # This makes the shipping tree smaller without hiding reviewable code.
    edges = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"](\.\.?/[^'"]+)['"]""")

    seen = set()
    pending = ["extension.js", "prefs.js"]
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        s = read(name)
        # Dynamic imports with a literal on a later line are also valid.
        for match in re.finditer(r"\bimport\s*\(", s):
            if not s[match.end():].lstrip().startswith(("'", '"')):
                raise ValueError("Computed import in Store runtime: " + name)
        for rel in edges.findall(s):
            target = posixpath.normpath(posixpath.join(posixpath.dirname(name), rel))
            if target.startswith("../") or target not in payload:
                raise ValueError("Store import escapes/missing: " + name + " -> " + rel)
            pending.append(target)
    for name in list(payload):
        if name.endswith(".js") and name not in seen:
            del payload[name]

    return payload
