import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from tools.supervise import Guard, RestartBudget, Supervisor


class Supervision(unittest.TestCase):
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
