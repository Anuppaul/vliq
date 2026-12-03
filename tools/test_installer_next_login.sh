#!/usr/bin/env bash
# Exercise the compatible-bootstrap installer without a running GNOME Shell.
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
fixture_home="$temporary/user"
export XDG_CONFIG_HOME="$temporary/config"
export XDG_DATA_HOME="$fixture_home/.local/share" XDG_STATE_HOME="$temporary/state"
export GSETTINGS_BACKEND=keyfile GSETTINGS_SCHEMA_DIR="$temporary/shell-schema"
uuid=vliq@wonderer.tech
schema=org.gnome.shell.extensions.vliq
source_dir="$repo/gnome-shell/$uuid"
installed="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
mkdir -p "$installed/schemas" "$temporary/bin" "$GSETTINGS_SCHEMA_DIR"
export PATH="$temporary/bin:$PATH"

# Public shell APIs are absent in this isolated environment. Settings are real
# GLib settings with a private persistent backend across installer invocations.
cat > "$GSETTINGS_SCHEMA_DIR/org.gnome.shell.gschema.xml" <<'XML'
<schemalist>
  <schema id="org.gnome.shell" path="/org/gnome/shell/">
    <key name="enabled-extensions" type="as"><default>[]</default></key>
    <key name="disabled-extensions" type="as"><default>[]</default></key>
  </schema>
</schemalist>
XML
glib-compile-schemas --strict "$GSETTINGS_SCHEMA_DIR"
printf '%s\n' '#!/bin/sh' 'echo "GNOME Shell 50.1"' > "$temporary/bin/gnome-shell"
printf '%s\n' '#!/bin/sh' 'exit 1' > "$temporary/bin/gnome-extensions"
for command in dconf gapplication; do
    printf '%s\n' '#!/bin/sh' 'exit 0' > "$temporary/bin/$command"
done
chmod +x "$temporary/bin/"*
for file in metadata.json extension.js stylesheet.css; do
    cp "$source_dir/$file" "$installed/$file"
done
cp "$source_dir/schemas/$schema.gschema.xml" "$installed/schemas/"
glib-compile-schemas --strict "$installed/schemas"

# Simulate a previous installation that would still select its old module.
old_revision=aaaaaaaaaaaaaaaaaaaa
mkdir -p "$installed/runtime-revisions/$old_revision"
printf '%s\n' '// old runtime' > "$installed/runtime-revisions/$old_revision/runtime.js"
settings() { gsettings --schemadir "$installed/schemas" "$@"; }
settings set "$schema" runtime-revision "$old_revision"
env HOME="$fixture_home" bash "$repo/gnome-shell/install.sh"

selected=$(settings get "$schema" runtime-revision | tr -d "'")
if [[ "$selected" == "$old_revision" || ! "$selected" =~ ^[0-9a-f]{20}$ ]]; then
    echo "Next login would select the old or missing runtime: $selected" >&2
    exit 1
fi
selected_dir="$installed/runtime-revisions/$selected"
for file in runtime.js runtime.css orbThemeRuntime.js; do
    cmp "$source_dir/$file" "$selected_dir/$file"
done
cmp "$source_dir/vendor/liquid-glass/dist/liquidEffect.js" \
    "$installed/vendor/liquid-glass/dist/liquidEffect.js"
[[ "$(settings get "$schema" runtime-loaded-revision)" == "''" ]]
[[ "$(gsettings get org.gnome.shell enabled-extensions)" == "['$uuid']" ]]
echo 'Next login selects the updated runtime while the Shell is unavailable: PASS.'
