"""Tests for opt-in live stress runner without changing a desktop."""
from argparse import Namespace
import csv
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import vliq_stress as stress


class StressTest(unittest.TestCase):
    def run_case(self, fail=False):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            (base / "gschemas.compiled").touch()
            target = base / "stress.csv"
            args = Namespace(run=True, cycles=2, settle=2, schema_dir=base,
                             output=target, no_gpu=True, gpu_index=0)
            state = {"mode": "frosted", "enabled": False}
            changes = []

            def command(*args):
                if args == ("gnome-extensions", "list"):
                    return stress.UUID
                if args[-3:] == ("get", stress.SCHEMA, "glass-style"):
                    return "'" + state["mode"] + "'"
                if args[-4:-1] == ("set", stress.SCHEMA, "glass-style"):
                    state["mode"] = args[-1].strip("'")
                    changes.append(state["mode"])
                    if fail and state["mode"] == "milky":
                        raise RuntimeError("simulated shell failure")
                    return ""
                raise AssertionError(args)

            def set_enabled(value):
                state["enabled"] = value

            with patch.dict(stress.os.environ, {"DBUS_SESSION_BUS_ADDRESS": "test"}), \
                 patch.object(stress, "command", side_effect=command), \
                 patch.object(stress, "enabled", side_effect=lambda: state["enabled"]), \
                 patch.object(stress, "set_enabled", side_effect=set_enabled), \
                 patch.object(stress, "shell_pid", return_value=123), \
                 patch.object(stress, "process_stats", return_value=(1, 100.0)), \
                 patch.object(stress.time, "sleep"):
                if fail:
                    with self.assertRaisesRegex(RuntimeError, "simulated shell failure"):
                        stress.run(args)
                else:
                    stress.run(args)
            self.assertEqual(state, {"mode": "frosted", "enabled": False})
            self.assertEqual(changes[-1], "frosted")
            with target.open(newline="") as handle:
                rows = list(csv.DictReader(handle))
            self.assertEqual(rows[0]["phase"], "baseline")
            if not fail:
                self.assertEqual(len(rows), 11)
                self.assertEqual([row["phase"] for row in rows[1:6]],
                                 ["liquid", "frosted", "milky", "disabled", "reenabled"])

    def test_success_restores_settings_and_records_all_phases(self):
        self.run_case()

    def test_failure_restores_settings(self):
        self.run_case(fail=True)

    def test_no_permission_means_no_desktop_calls(self):
        with patch.object(stress, "command") as command:
            with self.assertRaisesRegex(ValueError, "explicitly permit"):
                stress.run(Namespace(run=False))
            command.assert_not_called()


if __name__ == "__main__":
    unittest.main()
