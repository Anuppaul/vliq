"""Regression tests for the exact GNOME Extensions Store archive manifest."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import re
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile


BUILDER = Path(__file__).resolve().parent / "build_ego_release.py"
spec = importlib.util.spec_from_file_location("build_ego_release", BUILDER)
assert spec and spec.loader
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class EGOReleaseArchiveTests(unittest.TestCase):
    def setUp(self) -> None:
        self.package = module.collect()
        self.checksums = module.verify(self.package)

    def test_reviewable_javascript(self):
        for name, data in self.package.items():
            if not name.endswith(".js"):
                continue
            source = data.decode()
            with self.subTest(file=name):
                for number, line in enumerate(source.splitlines(), 1):
                    self.assertLessEqual(len(line), 200, f"{name}:{number}")
                imports = re.search(
                    r"^import \{([^}]+)\} from '[./]+storeLogging\.js';",
                    source, re.M)
                if imports:
                    for helper in imports[1].split(","):
                        self.assertIn(helper.strip() + "(", source)

    def test_runtime_is_at_zip_root_not_uuid_wrapper(self):
        names = set(self.package)
        self.assertIn("extension.js", names)
        self.assertIn("metadata.json", names)
        self.assertIn("runtime.js", names)
        self.assertIn("prefs.js", names)
        self.assertNotIn("vliq@wonderer.tech/extension.js", names)
        manifest = json.loads(self.package["metadata.json"])
        self.assertEqual(manifest["uuid"], "vliq@wonderer.tech")
        self.assertEqual(manifest["shell-version"], ["50"])
        self.assertNotIn("version", manifest)

    def test_retired_desktop_widgets_are_not_packaged(self):
        names = set(self.package)
        self.assertNotIn("desktopClockWidget.js", names)
        self.assertNotIn("desktopCalendarWidget.js", names)
        self.assertNotIn("clock-widget-enabled",
                         self.package["schemas/org.gnome.shell.extensions.vliq.gschema.xml"]
                         .decode("utf-8"))
        self.assertNotIn("calendar-widget-enabled",
                         self.package["schemas/org.gnome.shell.extensions.vliq.gschema.xml"]
                         .decode("utf-8"))
        self.assertNotIn("desktopClockWidget",
                         self.package["runtime.js"].decode("utf-8"))
        self.assertNotIn("desktopCalendarWidget",
                         self.package["runtime.js"].decode("utf-8"))

    def test_retired_terminal_glass_is_not_packaged(self):
        for old_module in ("terminalBackdropBlur.js", "terminalBlurMask.js"):
            self.assertNotIn(old_module, self.package)
            self.assertNotIn(old_module,
                             self.package["runtime.js"].decode("utf-8"))
        canonical = self.package[
            "schemas/org.gnome.shell.extensions.vliq.gschema.xml"
        ].decode("utf-8")
        self.assertNotIn("terminal-backdrop-blur-", canonical)
        self.assertNotIn("VLIQ Terminal Glass",
                         self.package["prefs.js"].decode("utf-8"))

    def test_two_schemas_are_in_top_level_standard_directory(self):
        schemas = {
            k for k in self.package
            if k.startswith("schemas/") and k.endswith(".gschema.xml")
        }
        self.assertEqual(schemas, {
            "schemas/org.gnome.shell.extensions.vliq.gschema.xml",
            "schemas/org.gnome.shell.extensions.vliq.renderer.gschema.xml",
        })
        self.assertFalse(any(p.endswith("gschemas.compiled") for p in self.package))

    def test_vendor_is_runtime_only_and_attributed(self):
        names = set(self.package)
        self.assertIn("vendor/liquid-glass/LICENSE", names)
        self.assertIn("vendor/liquid-glass/UPSTREAM.md", names)
        self.assertIn("THIRD_PARTY_NOTICES.md", names)
        self.assertIn("vendor/liquid-glass/dist/liquidEffect.js", names)
        self.assertIn("vendor/liquid-glass/shaders/glass.frag", names)
        self.assertIn("vendor/liquid-glass/stylesheet.css", names)
        self.assertFalse(any("/src/" in n for n in names))
        self.assertFalse(any(n.endswith((".ts", ".map", ".so")) for n in names))
        self.assertFalse(any(n.startswith("tools/") for n in names))
        self.assertFalse(any(n.endswith("install.sh") for n in names))
        self.assertFalse(any(
            n.endswith("/metadata.json") or n.endswith("/extension.js")
            for n in names
        ))

    def test_zip_is_byte_reproducible_and_has_manifest_compatible_hashes(self):
        with tempfile.TemporaryDirectory(prefix="vliq-ego-test-") as tmp:
            first = Path(tmp) / "a.zip"
            second = Path(tmp) / "b.zip"
            module.create_zip(first, self.package)
            module.create_zip(second, self.package)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            with ZipFile(first) as archive:
                self.assertIsNone(archive.testzip())
                self.assertEqual(archive.namelist(), sorted(self.package))
                self.assertEqual(archive.read("extension.js"),
                                 self.package["extension.js"])
            self.assertEqual(self.checksums["extension.js"],
                             hashlib.sha256(self.package["extension.js"]).hexdigest())

    def test_store_profile_never_loads_development_or_external_code(self):
        entry = self.package["extension.js"].decode()
        self.assertIn("import VLIQRuntime from './runtime.js';", entry)
        self.assertNotIn("runtime.css", self.package)
        self.assertGreater(len(self.package["stylesheet.css"]), 1000)
        js = {name: data.decode() for name, data in self.package.items()
              if name.endswith(".js")}
        for name, source in js.items():
            for match in re.finditer(r"\bimport\s*\(", source):
                self.assertIn(source[match.end():].lstrip()[0], "'\"", name)
        runtime = js["liquidGlassDock.js"]
        for forbidden in ("activeUpstreamExtensionRoot", "previousRevisionVendorRoot",
                          "moduleUri(", "runtime-revisions", "VENDOR_CACHE_KEY",
                          "_registerGlassDebugHooks", "_installDebugState",
                          "_setupDiagnostics", "_toggleDumpLoop"):
            self.assertNotIn(forbidden, runtime)
        self.assertIn("stateObj?.dockManager", runtime)
        self.assertNotIn("globalThis.global?._lgGlass", runtime)
        self.assertNotIn("_registerGlassDebugHooks",
                         js["vendor/liquid-glass/dist/diagnostics/glass.js"])
        self.assertIn("import.meta.url", runtime)
        for name, source in js.items():
            if name.startswith("vendor/liquid-glass/dist/"):
                self.assertEqual(source.count("GObject.registerClass"),
                                 source.count("GTypeName: 'VLIQ"), name)

    def test_store_runtime_and_keyboard_ownership(self):
        runtime = self.package["runtime.js"].decode()
        search = self.package["spotlightSearch.js"].decode()
        canonical = self.package["schemas/" + module.CANONICAL_SCHEMA].decode()
        for marker in ("RUNTIME_SINGLETON_KEY", "__vliqDesktopActiveRuntime",
                       "_removeStaleLayers", "previousRuntime.disable"):
            self.assertNotIn(marker, runtime)
        for marker in ("setCustomKeybindingHandler", "_switchInputSource",
                       "_inputSourceManager", "Shell.ActionMode.ALL"):
            self.assertNotIn(marker, search)
        self.assertIn("Main.wm.addKeybinding", search)
        self.assertIn("Main.wm.removeKeybinding(KEYBINDING_NAME)", search)
        self.assertIn("session.isLocked || session.isGreeter", search)
        self.assertIn("Clutter.GrabState?.ALL", search)
        self.assertIn("['&lt;Super&gt;&lt;Alt&gt;space']", canonical)
        self.assertIn("settings.get_strv('spotlight-keybinding')",
                      self.package["prefs.js"].decode())

    def test_store_schema_and_logging_are_isolated(self):
        canonical = self.package["schemas/" + module.CANONICAL_SCHEMA].decode()
        renderer = self.package["schemas/" + module.VENDOR_SCHEMA].decode()
        self.assertIn('name="store-debug-logging"', canonical)
        self.assertIn('id="org.gnome.shell.extensions.vliq.renderer"', renderer)
        self.assertIn('path="/org/gnome/shell/extensions/vliq/renderer/"', renderer)
        self.assertNotIn('/org/gnome/shell/extensions/liquid-glass/', renderer)
        for name in ("prefs.js", "liquidGlassDock.js"):
            self.assertIn("org.gnome.shell.extensions.vliq.renderer",
                          self.package[name].decode())
            self.assertNotIn("thinkingcoding1231.gmail.com",
                             self.package[name].decode())
        self.assertIn(b"let verbose = false;", self.package["storeLogging.js"])
        self.assertIn(b"MAX_REPORTS = 128", self.package["storeLogging.js"])

    def test_store_retired_recorder_is_absent(self):
        dock = self.package["liquidGlassDock.js"].decode()
        effect = self.package["vendor/liquid-glass/dist/liquidEffect.js"].decode()
        registry = self.package["vendor/liquid-glass/dist/diagnostics/glass.js"].decode()
        material = self.package["vendor/liquid-glass/dist/rendering/material.js"].decode()
        for marker in ("startGlassRingSampler", "stopGlassRingSampler", "flushGlassRing",
                       "_stopDumpLoop", "_dumpSettingsId", "_glassRingSamplerActive"):
            self.assertNotIn(marker, dock)
        for marker in ("_snapshotPaint(", "_notePaint(", "_diagEnabled",
                       "_diagLastSnapshotAt", "noteStrandEntry", "startGlassRingSampler"):
            self.assertNotIn(marker, effect)
        self.assertIn("this._diagPaintCount++;", effect)
        self.assertIn("this._diagCompositedPaintCount++;", effect)
        self.assertIn("releaseFrameSerialHook()", registry)
        self.assertIn("liveEffects.delete(effect)", registry)
        self.assertNotIn("GLib.timeout_add", registry)
        self.assertNotIn("_setDiagnostics", material)
        self.assertNotIn("vendor/liquid-glass/dist/applicationManager.js", self.package)
        renderer = self.package["schemas/" + module.VENDOR_SCHEMA].decode()
        for key in ("enable-dump-shortcut", "dump-loop-keybinding", "glass-debug-diagnostics"):
            self.assertNotIn('name="' + key + '"', renderer)

    def test_missing_runtime_import_is_rejected(self):
        invalid = dict(self.package)
        invalid.pop("runtime.js")
        with self.assertRaisesRegex(ValueError, "Required runtime files missing"):
            module.verify(invalid)

    def test_nested_metadata_is_rejected(self):
        invalid = dict(self.package)
        invalid["vendor/liquid-glass/metadata.json"] = b"{}"
        with self.assertRaisesRegex(ValueError, "nested upstream"):
            module.verify(invalid)

    def test_unsafe_archive_entries_are_rejected(self):
        for name in ("../outside.js", "/absolute.js", "icons/../outside.js",
                     "icons//double.svg", "icons/./dot.svg", "C:/file.js",
                     "icons\\escape.svg", "bad\nname.js"):
            with self.subTest(name=name):
                invalid = dict(self.package)
                invalid[name] = b""
                with self.assertRaisesRegex(ValueError, "Unsafe archive path"):
                    module.verify(invalid)
        for name, content in (("icons/binary.svg", b"\x00ELF"),
                              ("extra.bin", b"text"), ("bad.js", b"\xff")):
            invalid = dict(self.package)
            invalid[name] = content
            with self.assertRaises(ValueError):
                module.verify(invalid)

    def test_external_imports_and_literal_concatenation_are_rejected(self):
        for source in (
            "import('file:///tmp/foreign.js');",
            "import('https://example.com/foreign.js');",
            "import('./runtime.js' + suffix);",
            "import(variable);",
            "import x from 'file:///tmp/foreign.js';",
            "import 'https://example.com/script.js';",
            "export {x} from 'file:///tmp/foreign.js';",
        ):
            with self.subTest(source=source):
                invalid = dict(self.package)
                invalid["extension.js"] += ("\n" + source).encode()
                with self.assertRaisesRegex(ValueError, "external|External"):
                    module.verify(invalid)
        module.verify_module_specifiers("extension.js",
            "import('./runtime.js');\nimport Gio from 'gi://Gio';\n"
            "import * as Main from 'resource:///org/gnome/shell/ui/main.js';")

    def test_schema_path_and_locked_session_are_rejected(self):
        invalid = dict(self.package)
        name = "schemas/" + module.VENDOR_SCHEMA
        invalid[name] = invalid[name].replace(
            b'/org/gnome/shell/extensions/vliq/renderer/',
            b'/org/gnome/shell/extensions/another/')
        with self.assertRaisesRegex(ValueError, "GSettings namespace or path"):
            module.verify(invalid)
        invalid = dict(self.package)
        metadata = json.loads(invalid["metadata.json"])
        metadata["session-modes"] = ["user", "unlock-dialog"]
        invalid["metadata.json"] = json.dumps(metadata).encode()
        with self.assertRaisesRegex(ValueError, "privileged session mode"):
            module.verify(invalid)


if __name__ == "__main__":
    unittest.main()
