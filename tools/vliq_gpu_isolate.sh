#!/usr/bin/env bash
# Interactive diagnostic; restores CSS before prompting. No reboot required.
set -euo pipefail
schema_dir="$HOME/.local/share/gnome-shell/extensions/vliq@wonderer.tech/schemas"
schema=org.gnome.shell.extensions.vliq
gs() { gsettings --schemadir "$schema_dir" "$@" ; }
[[ -f "$schema_dir/gschemas.compiled" ]] || { echo "Install the diagnostic branch first." >&2; exit 1; }
gs get "$schema" gpu-isolation-stage >/dev/null
stages=("$@")
if (( ${#stages[@]} == 0 )); then stages=(17 0); fi
for stage in "${stages[@]}"; do
    [[ "$stage" =~ ^([0-9]|1[0-7])$ ]] || { echo "Invalid stage: $stage" >&2; exit 2; }
done
log="$HOME/vliq-gpu-isolation-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$log"
restore() {
    gs set "$schema" renderer-backend native-css || true
    gs set "$schema" gpu-isolation-stage -1 || true
}
trap restore EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
restore
sleep 3
for stage in "${stages[@]}"; do
    echo "Stage $stage starting; observe desktop during the next 10 seconds."
    gs set "$schema" gpu-isolation-stage "$stage"
    since=$(date --iso-8601=seconds)
    gs set "$schema" renderer-backend auto
    sleep 10
    gs get "$schema" renderer-runtime-status > "$log/stage-$stage-status.txt" || true
    restore
    sleep 3
    journalctl -b _COMM=gnome-shell --since "$since" --no-pager > "$log/stage-$stage.log" || true
    read -r -p "Stage $stage: did the entire desktop become one colour? [y/n/u] " answer
    printf '%s\t%s\n' "$stage" "$answer" | tee -a "$log/results.tsv"
    case "$answer" in
        y|Y|yes|YES) [[ "$stage" == 15 || "$stage" == 16 || "$stage" == 17 ]] || break;;
        n|N|no|NO) ;;
        *) break;;
    esac
done
echo "Diagnostic files: $log"
