import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from tools.supervise import Guard, RestartBudget, Supervisor


class Supervision(unittest.TestCase):
    def external_env(self, home):
        return {
            "JM_TEMPORAL_EXTERNAL": "1",
            "JM_TEMPORAL": "127.0.0.1:7233",
            "JM_ORIGIN": "http://localhost:4399",
            "PORT": "4399",
            "JM_RECOVERY_JOURNAL": str(Path(home).parent / "outside-authority.sqlite"),
        }

    def test_crash_loop_is_bounded_and_recovers_after_a_quiet_minute(self):
        budget = RestartBudget()
        self.assertEqual([budget.delay(i) for i in range(3)], [0.25, 0.5, 1])
        with self.assertRaises(RuntimeError):
            budget.delay(4)
        self.assertEqual(budget.delay(65), 0.25)

    def test_parent_death_stops_the_guarded_service(self):
        # A real killed parent has no opportunity to run a finally clause.
        with tempfile.TemporaryDirectory() as home:
            marker = Path(home) / "stopped"
            code = """
import signal,time
from pathlib import Path
def stop(*args):
    Path('stopped').touch()
    raise SystemExit
signal.signal(signal.SIGTERM, stop)
Path('started').touch()
time.sleep(15)
"""
            parent = subprocess.Popen(
                [
                    sys.executable,
                    "-c",
                    """
from tools.supervise import Guard
from pathlib import Path
import sys,time
service = Guard(Path(sys.argv[1]), 'demo', [sys.executable,'-c',sys.argv[2]], {})
time.sleep(15)
""",
                    home,
                    code,
                ]
            )
            try:
                for _ in range(100):
                    if (Path(home) / "started").exists():
                        break
                    time.sleep(0.05)
                self.assertTrue((Path(home) / "started").exists())
            finally:
                parent.kill()
                parent.wait(timeout=3)
            for _ in range(100):
                if marker.exists():
                    break
                time.sleep(0.05)
            self.assertTrue(marker.exists())

    def test_independent_shutdown(self):
        with tempfile.TemporaryDirectory() as home:
            cmd = [sys.executable, "-c", "import time; time.sleep(15)"]
            first = Guard(Path(home), "first", cmd, {})
            second = Guard(Path(home), "second", cmd, {})
            try:
                os.kill(first.pid, signal.SIGKILL)
                first.wait()
                self.assertFalse(first.alive())
                self.assertTrue(second.alive())
            finally:
                first.stop()
                second.stop()

    def test_previous_readiness_never_counts_as_new_service(self):
        with tempfile.TemporaryDirectory() as home:
            supervisor = Supervisor(Path(home), "temporal")
            for name in ("api", "worker"):
                self.assertFalse(supervisor.ready(name, "fresh"))
                marker = Path(home) / (name + ".ready")
                marker.write_text("previous")
                self.assertFalse(supervisor.ready(name, "fresh"))
                marker.write_text("fresh")
                self.assertTrue(supervisor.ready(name, "fresh"))

    def test_external_temporal_is_not_launched_or_stopped_with_the_app(self):
        with tempfile.TemporaryDirectory() as home:
            with patch.dict(os.environ, self.external_env(home)):
                supervisor = Supervisor(Path(home), "temporal")
            self.assertTrue(supervisor.external)
            self.assertEqual(supervisor.env["JM_TEMPORAL"], "127.0.0.1:7233")
            self.assertEqual(list(supervisor.commands), ["api", "worker"])

    def test_external_temporal_requires_an_explicit_address(self):
        with tempfile.TemporaryDirectory() as home:
            for missing in ("JM_TEMPORAL", "JM_ORIGIN", "PORT", "JM_RECOVERY_JOURNAL"):
                config = self.external_env(home)
                config[missing] = ""
                with patch.dict(os.environ, config):
                    with self.assertRaisesRegex(RuntimeError, "External Temporal needs"):
                        Supervisor(Path(home), "temporal")

    def test_external_temporal_recovery_journal_must_be_separate(self):
        with tempfile.TemporaryDirectory() as home:
            config = self.external_env(home)
            config["JM_RECOVERY_JOURNAL"] = str(Path(home) / "authority.sqlite")
            with patch.dict(os.environ, config):
                with self.assertRaisesRegex(RuntimeError, "outside JM_DATA"):
                    Supervisor(Path(home), "temporal")

    def test_restored_mount_permissions_fail_before_launch(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root) / "data"
            journal_dir = Path(root) / "journal"
            home.mkdir()
            journal_dir.mkdir()
            config = self.external_env(home)
            config["JM_RECOVERY_JOURNAL"] = str(journal_dir / "authority.sqlite")
            with patch.dict(os.environ, config):
                with patch("tools.supervise.os.access", side_effect=lambda path, mode: Path(path) != home):
                    with self.assertRaisesRegex(RuntimeError, "JM_DATA is not writable"):
                        Supervisor(home, "temporal")
                with patch("tools.supervise.os.access", side_effect=lambda path, mode: Path(path) != journal_dir):
                    with self.assertRaisesRegex(RuntimeError, "Recovery journal directory is not writable"):
                        Supervisor(home, "temporal")

    def test_external_temporal_must_be_healthy_before_bun_starts(self):
        with tempfile.TemporaryDirectory() as home:
            with patch.dict(os.environ, self.external_env(home)):
                supervisor = Supervisor(Path(home), "temporal")
            with patch.object(supervisor, "ready", return_value=False):
                with self.assertRaisesRegex(RuntimeError, "Bun was not started"):
                    supervisor.run()
            self.assertEqual(supervisor.services, {})

    def test_entry_point_rejects_empty_data_directory(self):
        environment = {**os.environ, "JM_DATA": ""}
        result = subprocess.run(
            [sys.executable, "tools/supervise.py", "temporal"],
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("JM_DATA must name an existing absolute directory", result.stderr)
