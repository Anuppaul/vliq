#!/usr/bin/env python3
"""Build and verify a minimal GNOME Extensions Store submission ZIP.

No Git command, executable binary, compiled schema, development installer,
TypeScript source or nested upstream extension is shipped. The package
contains the actual VLIQ GJS runtime and the vendored MIT renderer's
reviewable JavaScript, GLSL and licenses.

Usage:
    python3 tools/build_ego_release.py
    python3 tools/build_ego_release.py --check-only

The resulting ZIP can be uploaded at https://extensions.gnome.org/upload/.
This builder cannot replace GNOME Shell 50 runtime/device acceptance.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import runpy
import sys
import zipfile
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "gnome-shell" / "vliq@wonderer.tech"
VENDOR = EXT / "vendor" / "liquid-glass"
ARCHIVE_NAME = "vliq@wonderer.tech.shell-extension.zip"

CANONICAL_SCHEMA = "org.gnome.shell.extensions.vliq.gschema.xml"
VENDOR_SCHEMA_SOURCE = (
    "org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com.gschema.xml"
)
VENDOR_SCHEMA = "org.gnome.shell.extensions.vliq.renderer.gschema.xml"

# Filename extensions allowed by EGO's source-only review.
EXTENSIONS = {".js", ".json", ".xml", ".css", ".frag", ".svg", ".md", ".txt"}
DANGEROUS = {".so", ".dll", ".exe", ".deb", ".pyc", ".ts", ".map", ".node"}


def validate_archive_name(name: str) -> None:
    path = PurePosixPath(name)
    if (not name or path.is_absolute() or path.as_posix() != name
            or ".." in path.parts or "\\" in name or ":" in name
            or any(ord(c) < 32 or ord(c) == 127 for c in name)):
        raise ValueError(f"Unsafe archive path: {name!r}")


def read_repo_source(source: Path) -> bytes:
    # Do not silently copy a symlink target, even when its filename has an
    # allowed extension. This includes symlinked parent directories.
    if (not source.is_file() or not source.is_relative_to(ROOT)
            or source.resolve(strict=True) != source):
        raise ValueError(f"Missing or unsafe submission source: {source}")
    return source.read_bytes()


def verify_text_entry(name: str, content: bytes) -> None:
    validate_archive_name(name)
    if PurePosixPath(name).suffix not in EXTENSIONS and PurePosixPath(name).name != "LICENSE":
        raise ValueError(f"Unapproved Store file type: {name}")
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ValueError(f"Non-UTF-8 Store source: {name}") from error
    if any(ord(c) < 32 and c not in "\t\r\n" for c in text):
        raise ValueError(f"Binary/control data in Store source: {name}")


STATIC_SPECIFIERS = re.compile(
    r"""(?m)^[ \t]*(?:import\s*(?:(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*\s+as\s+[\w$]+)?\s*from\s*)?|export\s*(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)\s*from\s*)(['"])([^'"\r\n]+)\1"""
)


def verify_module_specifiers(name: str, source: str) -> None:
    # The current shipped JS style uses ordinary ESM declarations. This is
    # a defense-in-depth source preflight, not a substitute for JS analysis.
    for match in re.finditer(r"\bimport\s*\(", source):
        literal = re.match(r"""\s*(['"])([^'"\\\r\n]+)\1\s*\)""",
                           source[match.end():])
        if not literal or not literal[2].startswith(("./", "../")):
            raise ValueError(f"External or computed dynamic import: {name}")
    for _, specifier in STATIC_SPECIFIERS.findall(source):
        if specifier.startswith(("./", "../")):
            continue
        if re.fullmatch(r"gi://[A-Za-z][A-Za-z0-9]*(?:\?version=[0-9.]+)?", specifier):
            continue
        if (specifier.startswith(("resource:///org/gnome/shell/",
                                  "resource:///org/gnome/Shell/Extensions/js/"))
                and ".." not in specifier.split("/") and "\\" not in specifier):
            continue
        raise ValueError(f"Unexpected external module: {name} -> {specifier}")


def collect() -> dict[str, bytes]:
    payload: dict[str, bytes] = {}

    def add(source: Path, target: str | None = None) -> None:
        name = target or source.relative_to(EXT).as_posix()
        validate_archive_name(name)
        if name in payload:
            raise ValueError(f"Duplicate archive path: {name}")
        payload[name] = read_repo_source(source)

    # All top-level GJS runtime modules + their native popup/style resources.
    # This is deliberately narrower than blindly archiving the whole repo.
    for kind in ("*.js", "*.css"):
        for source in sorted(EXT.glob(kind)):
            add(source)
    add(EXT / "metadata.json")
    for source in sorted((EXT / "icons").glob("*.svg")):
        add(source)

    # EGO requires the top-level schema XML. Copy the vendored renderer's
    # schema XML ALONGSIDE VLIQ's canonical schema so the GNOME extension
    # installer can compile both in one standard schemas/ pass. Do NOT ship
    # vendor/..../schemas/gschemas.compiled; the user should not need to run
    # install.sh, build binaries or precompile the vendor schema after install.
    add(EXT / "schemas" / CANONICAL_SCHEMA)
    add(VENDOR / "schemas" / VENDOR_SCHEMA_SOURCE, "schemas/" + VENDOR_SCHEMA_SOURCE)

    # The production renderer uses its well-formatted dist/ JavaScript,
    # shader files, icons and CSS. Exclude development TypeScript, duplicate
    # extension.js/prefs.js/metadata.json, npm tooling, package-lock, and
    # graphical README/demo assets unrelated to the installed runtime.
    for kind in ("*.js",):
        for source in sorted((VENDOR / "dist").rglob(kind)):
            add(source)
    for source in sorted((VENDOR / "shaders").glob("*.frag")):
        add(source)
    for source in sorted((VENDOR / "icons").glob("*.svg")):
        add(source)
    add(VENDOR / "stylesheet.css")

    # Legally required copyright/license/provenance files.
    add(ROOT / "LICENSE", "LICENSE")
    add(ROOT / "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md")
    add(VENDOR / "LICENSE")
    add(VENDOR / "UPSTREAM.md")

    for template in ("prepare.py", "extension.js", "storeLogging.js"):
        read_repo_source(ROOT / "tools/ego" / template)
    profile = runpy.run_path(str(ROOT / "tools/ego/prepare.py"))
    payload = profile["apply"](payload, ROOT)
    return dict(sorted(payload.items()))


def verify(payload: dict[str, bytes]) -> dict[str, str]:
    names = set(payload)
    for name in names:
        validate_archive_name(name)
    required = {
        "metadata.json",
        "extension.js",
        "storeLogging.js",
        "prefs.js",
        "stylesheet.css",
        "runtime.js",
        "orbThemeRuntime.js",
        "quickBrightness.js",
        "displayColor.js",
        "icons/display-color-symbolic.svg",
        "nativeCssIntegration.js",
        "milkyPaint.js",
        "fullscreenPanelGuard.js",
        "schemas/" + CANONICAL_SCHEMA,
        "schemas/" + VENDOR_SCHEMA,
        "vendor/liquid-glass/dist/liquidEffect.js",
        "vendor/liquid-glass/dist/rendering/material.js",
        "vendor/liquid-glass/shaders/glass.frag",
        "vendor/liquid-glass/stylesheet.css",
        "LICENSE",
        "THIRD_PARTY_NOTICES.md",
        "vendor/liquid-glass/LICENSE",
    }
    absent = required - names
    if absent:
        raise ValueError("Required runtime files missing: " + ", ".join(sorted(absent)))

    if any(n.endswith("gschemas.compiled") for n in names):
        raise ValueError("Compiled GSettings schemas must not be submitted")
    if any(n.endswith("/metadata.json") for n in names):
        raise ValueError("A nested upstream extension metadata.json is forbidden")
    if any(n.endswith((".sh", ".py", ".ts", ".map", ".lock")) for n in names):
        raise ValueError("Development/build source leaked into Store ZIP")
    if any(n.startswith(("tools/", "docs/", ".github/", "vendor/liquid-glass/src/")) for n in names):
        raise ValueError("Unnecessary development source leaked into Store ZIP")
    if any(PurePosixPath(n).suffix in DANGEROUS for n in names):
        raise ValueError("Unexpected executable or TypeScript in Store ZIP")
    if any(n.endswith("node_modules") or "/node_modules/" in n for n in names):
        raise ValueError("Bundled npm dependencies are not permitted")

    meta = json.loads(payload["metadata.json"].decode("utf-8"))
    if meta.get("uuid") != "vliq@wonderer.tech":
        raise ValueError("Incorrect EGO extension UUID")
    if meta.get("shell-version") != ["50"]:
        raise ValueError("The supported shell version must be GNOME 50 only")
    if meta.get("settings-schema") != "org.gnome.shell.extensions.vliq":
        raise ValueError("Canonical GSettings schema mismatch")

    if "version" in meta or meta.get("session-modes", ["user"]) != ["user"]:
        raise ValueError("Unexpected Store version or privileged session mode")
    expected_schemas = {
        "schemas/" + CANONICAL_SCHEMA: ("org.gnome.shell.extensions.vliq",
                                       "/org/gnome/shell/extensions/vliq/"),
        "schemas/" + VENDOR_SCHEMA: ("org.gnome.shell.extensions.vliq.renderer",
                                    "/org/gnome/shell/extensions/vliq/renderer/"),
    }
    if {name for name in names if name.endswith(".gschema.xml")} != set(expected_schemas):
        raise ValueError("Unexpected packaged GSettings schema")
    for name, (schema_id, schema_path) in expected_schemas.items():
        xml = ElementTree.fromstring(payload[name])
        schemas = xml.findall("schema")
        if (xml.tag != "schemalist" or len(schemas) != 1
                or schemas[0].get("id") != schema_id
                or schemas[0].get("path") != schema_path):
            raise ValueError(f"Unexpected GSettings namespace or path: {name}")
    for name, content in payload.items():
        verify_text_entry(name, content)

    # Catch missing local ESM dependencies before submitting the ZIP. GJS
    # built-in gi:// and resource:/// imports are intentionally exempt.
    for name, content in payload.items():
        if not name.endswith(".js"):
            continue
        text = content.decode("utf-8")
        verify_module_specifiers(name, text)
        rels = re.findall(
            r"""(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"](\.\.?/[^'"]+)['"]""",
            text,
        )
        for rel in rels:
            parts = list(PurePosixPath(name).parent.parts)
            for part in PurePosixPath(rel).parts:
                if part == "..":
                    if not parts:
                        raise ValueError(f"Import escapes package root: {name} -> {rel}")
                    parts.pop()
                elif part != ".":
                    parts.append(part)
            target = PurePosixPath(*parts).as_posix()
            if target not in names:
                raise ValueError(f"Broken import: {name} -> {rel} (missing {target})")

    return {name: hashlib.sha256(data).hexdigest() for name, data in payload.items()}


def create_zip(path: Path, payload: dict[str, bytes]) -> None:
    for name in payload:
        validate_archive_name(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED,
                         compresslevel=9, strict_timestamps=True) as archive:
        for name, data in payload.items():
            # Deterministic bytes make it possible to compare independently
            # built reviewer artifacts without a Git checkout on device.
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED,
                             compresslevel=9)
    with zipfile.ZipFile(path) as archive:
        if archive.testzip() is not None:
            raise ValueError("Archive CRC verification failed")
        extracted = {name: archive.read(name) for name in archive.namelist()}
        if extracted != payload:
            raise ValueError("ZIP round-trip content mismatch")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out-dir", type=Path, default=ROOT / "dist" / "ego")
    p.add_argument("--check-only", action="store_true")
    args = p.parse_args()

    payload = collect()
    checksums = verify(payload)
    total_bytes = sum(map(len, payload.values()))
    if args.check_only:
        print(f"EGO source package preflight PASS: {len(payload)} files, "
              f"{total_bytes:,} bytes uncompressed")
        return
    path = args.out_dir / ARCHIVE_NAME
    create_zip(path, payload)
    manifest = args.out_dir / "vliq-ego-manifest.json"
    manifest.write_text(json.dumps({
        "uuid": "vliq@wonderer.tech",
        "gnome_shell": ["50"],
        "archive_name": path.name,
        "archive_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "file_count": len(payload),
        "uncompressed_bytes": total_bytes,
        "files_sha256": checksums,
    }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"EGO source package PASS: {path}")
    print(f"  Files: {len(payload)}; source bytes: {total_bytes:,}; "
          f"zip bytes: {path.stat().st_size:,}")
    print(f"  SHA256: {hashlib.sha256(path.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"EGO source package FAILED: {error}", file=sys.stderr)
        raise SystemExit(1) from error
