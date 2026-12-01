#!/usr/bin/env python3
"""Opt-in live GNOME material/restart stress test; restores original settings."""
from __future__ import annotations

import argparse
import csv
from datetime import datetime, timezone
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

from vliq_perf import gpu_sample, process_stats, shell_pid

UUID = "vliq@wonderer.tech"
SCHEMA = "org.gnome.shell.extensions.vliq"
MODES = ("liquid", "frosted", "milky")
FIELDS = ("cycle", "phase", "pid", "rss_mib", "gpu_device_memory_mib",
          "gpu_device_util_pct", "gpu_device_power_w", "gpu_device_temp_c")


def command(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True,
                          timeout=15).stdout.strip()


def enabled() -> bool:
    return UUID in command("gnome-extensions", "list", "--enabled").splitlines()


def set_enabled(value: bool) -> None:
    if enabled() != value:
        command("gnome-extensions", "enable" if value else "disable", UUID)


def run(args) -> None:
    if not args.run:
        raise ValueError("Pass --run to explicitly permit extension and appearance changes.")
    if not 1 <= args.cycles <= 100 or not 2 <= args.settle <= 60:
        raise ValueError("cycles must be 1–100 and settle must be 2–60 seconds")
    if not os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        raise ValueError("Run from a terminal inside the active GNOME desktop session.")
    if UUID not in command("gnome-extensions", "list").splitlines():
        raise ValueError("VLIQ is not installed")
    base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share"))
    schema_dir = args.schema_dir or base / "gnome-shell/extensions" / UUID / "schemas"
    if not (schema_dir / "gschemas.compiled").is_file():
        raise ValueError(f"Compiled settings schema not found: {schema_dir}")
    settings = ("gsettings", "--schemadir", str(schema_dir))
    original_mode = command(*settings, "get", SCHEMA, "glass-style")
    original_enabled = enabled()
    pid = shell_pid()
    gpu_ok = not args.no_gpu and shutil.which("nvidia-smi") is not None
    output = args.output or Path("dist/vliq-perf") / (
        datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-stress.csv")
    output.parent.mkdir(parents=True, exist_ok=True)

    def record(writer, handle, cycle, phase):
        nonlocal gpu_ok
        time.sleep(args.settle)
        if shell_pid() != pid:
            raise RuntimeError("GNOME Shell restarted; stop the test and inspect its journal")
        _, rss = process_stats(pid)
        gpu = [None] * 4
        if gpu_ok:
            try:
                gpu = gpu_sample(args.gpu_index)
            except (OSError, subprocess.SubprocessError, ValueError, IndexError):
                gpu_ok = False
        writer.writerow(dict(zip(FIELDS, (cycle, phase, pid, rss, gpu[1], gpu[0], gpu[2], gpu[3]))))
        handle.flush()
        print(f"{cycle:03d} {phase:12s} RSS {rss:.1f} MiB", flush=True)

    print("Keep applications and monitor topology unchanged during this run.")
    print("RSS is entire GNOME Shell; GPU readings are device-wide, not VLIQ-only.")
    try:
        with output.open("x", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=FIELDS)
            writer.writeheader()
            record(writer, handle, 0, "baseline")
            set_enabled(True)
            for cycle in range(1, args.cycles + 1):
                for mode in MODES:
                    command(*settings, "set", SCHEMA, "glass-style", mode)
                    record(writer, handle, cycle, mode)
                set_enabled(False)
                record(writer, handle, cycle, "disabled")
                set_enabled(True)
                record(writer, handle, cycle, "reenabled")
    finally:
        errors = []
        for restore in (
            lambda: command(*settings, "set", SCHEMA, "glass-style", original_mode),
            lambda: set_enabled(original_enabled),
        ):
            try:
                restore()
            except Exception as exc:
                errors.append(str(exc))
        if errors:
            print("RESTORE FAILED: " + "; ".join(errors), file=sys.stderr)
            raise RuntimeError("Restore VLIQ settings manually")
    print(f"Saved {output}; original glass mode and extension enable state restored.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--cycles", type=int, default=5)
    parser.add_argument("--settle", type=float, default=3)
    parser.add_argument("--schema-dir", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--gpu-index", type=int, default=0)
    parser.add_argument("--no-gpu", action="store_true")
    args = parser.parse_args()
    try:
        run(args)
    except KeyboardInterrupt:
        parser.exit(130, "Interrupted; restoration attempted.\n")
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        parser.exit(2, f"Stress test stopped: {exc}\n")


if __name__ == "__main__":
    main()
