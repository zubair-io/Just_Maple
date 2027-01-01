"""Supervise Bun and Node, with managed Temporal only for local previews."""

import fcntl
import os
import secrets
import select
import signal
import subprocess
import sys
import time
from pathlib import Path


class RestartBudget:
    def __init__(self):
        self.failures = []

    def delay(self, now):
        self.failures = [t for t in self.failures if now - t < 60]
        if len(self.failures) >= 3:
            raise RuntimeError("restart limit reached")
        self.failures.append(now)
        return 0.25 * 2 ** (len(self.failures) - 1)


def guard_child():
    # The supervisor alone owns the write end. EOF works even on SIGKILL.
    with open(sys.argv[2] + ".log", "ab") as log:
        child = subprocess.Popen(
            sys.argv[3:],
            cwd=os.environ.pop("JM_ROOT", None),
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            start_new_session=True,
        )
        try:
            print(child.pid, flush=True)
            while child.poll() is None:
                if select.select([0], [], [], 0.1)[0]:
                    break
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=7)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


class Guard:
    def __init__(self, home, name, command, env):
        self.process = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), "--guard", name, *command],
            cwd=home,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            env=env,
            start_new_session=True,
            text=True,
        )
        try:
            self.pid = int(self.process.stdout.readline())
        except ValueError:
            self.stop()
            raise RuntimeError(f"{name} did not launch") from None
        finally:
            self.process.stdout.close()

    def alive(self):
        return self.process.poll() is None

    def wait(self):
        self.process.wait(timeout=10)
        self.process.stdin.close()

    def stop(self):
        self.process.stdin.close()
        self.wait()


class Supervisor:
    def __init__(self, home, binary):
        self.home = home
        self.binary = binary
        self.env = dict(os.environ)
        mode = self.env.pop("JM_TEMPORAL_EXTERNAL", "0")
        if mode not in ("0", "1"):
            raise RuntimeError("JM_TEMPORAL_EXTERNAL must be 0 or 1")
        self.external = mode == "1"
        self.env.pop("JM_SETUP", None)
        if self.external:
            required = ("JM_TEMPORAL", "JM_ORIGIN", "PORT", "JM_RECOVERY_JOURNAL")
            if any(not self.env.get(name) for name in required):
                raise RuntimeError("External Temporal needs JM_TEMPORAL, JM_ORIGIN, PORT and JM_RECOVERY_JOURNAL")
            journal = Path(self.env["JM_RECOVERY_JOURNAL"])
            if not journal.is_absolute() or journal.resolve().is_relative_to(home.resolve()):
                raise RuntimeError("Keep the recovery journal at an absolute path outside JM_DATA")
        if not os.access(home, os.W_OK | os.X_OK):
            raise RuntimeError("JM_DATA is not writable by this service account; check restored mount ownership and mode")
        if self.external:
            if not os.access(journal.parent, os.W_OK | os.X_OK):
                raise RuntimeError("Recovery journal directory is not writable; check restored mount ownership and mode")
            if journal.exists() and not os.access(journal, os.W_OK):
                raise RuntimeError("Recovery journal is not writable by this service account")
        if not self.external:
            port = int(self.env.get("JM_TEMPORAL_PORT", "17233"))
            self.env["JM_TEMPORAL"] = f"127.0.0.1:{port}"
        self.env["JM_DATA"] = str(home)
        self.services = {}
        self.stopping = False
        root = Path.cwd()
        self.commands = {
            "api": ["bun", str(root / "src/server/main.ts")],
            "worker": ["node", str(root / "src/worker/main.mjs")],
        }
        if not self.external:
            self.commands = {
                "temporal": [
                    binary,
                    "server",
                    "start-dev",
                    "--ip",
                    "127.0.0.1",
                    "--port",
                    str(port),
                    "--headless",
                    "--db-filename",
                    str(home / "temporal.db"),
                ],
                **self.commands,
            }
        self.env["JM_ROOT"] = str(root)
        self.budgets = {name: RestartBudget() for name in self.commands}

    def stop(self, *_):
        self.stopping = True

    def ready(self, name, start):
        if name == "temporal":
            try:
                check = subprocess.run(
                    [
                        self.binary,
                        "operator",
                        "cluster",
                        "health",
                        "--address",
                        self.env["JM_TEMPORAL"],
                    ],
                    env=self.env,
                    check=False,
                    timeout=2,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                return check.returncode == 0
            except subprocess.TimeoutExpired:
                return False
        marker = self.home / (name + ".ready")
        return marker.exists() and marker.read_text() == start

    def launch(self, name):
        while not self.stopping:
            start = secrets.token_hex(16)
            env = dict(self.env, JM_START_ID=start)
            service = Guard(self.home, name, self.commands[name], env)
            self.services[name] = service
            deadline = time.monotonic() + 25
            while service.alive() and time.monotonic() < deadline and not self.stopping:
                time.sleep(0.2)
                if self.ready(name, start) and service.alive():
                    print(f"{name} ready {service.pid}", flush=True)
                    return
            service.stop()
            self.backoff(name)

    def backoff(self, name):
        if self.stopping:
            return
        try:
            delay = self.budgets[name].delay(time.monotonic())
        except RuntimeError as error:
            raise RuntimeError(
                f"{name} restart limit reached. Inspect {self.home / (name + '.log')}"
            ) from error
        print(f"{name} stopped. Restarting in {delay}s.", flush=True)
        time.sleep(delay)

    def run(self):
        if (self.home / "recovery.pending").exists():
            raise RuntimeError("Review the staged recovery before launching services")
        with (self.home / "launcher.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if self.external and not self.ready("temporal", ""):
                raise RuntimeError("External Temporal is unavailable; Bun was not started")
            signal.signal(signal.SIGTERM, self.stop)
            signal.signal(signal.SIGINT, self.stop)
            try:
                for name in self.commands:
                    self.launch(name)
                if not self.stopping:
                    print("Open " + self.env["JM_ORIGIN"], flush=True)
                while not self.stopping:
                    for name, service in self.services.items():
                        if not service.alive():
                            service.wait()
                            self.backoff(name)
                            self.launch(name)
                    time.sleep(0.2)
            finally:
                # Stop accepting requests before draining the worker, then close Temporal.
                for name in ("api", "worker", "temporal"):
                    if name in self.services:
                        self.services[name].stop()


if __name__ == "__main__":
    if sys.argv[1] == "--guard":
        guard_child()
    else:
        os.umask(0o077)
        data = os.environ.get("JM_DATA", "")
        if not data or not Path(data).is_absolute() or not Path(data).is_dir():
            raise RuntimeError("JM_DATA must name an existing absolute directory")
        Supervisor(Path(data).resolve(), sys.argv[1]).run()
