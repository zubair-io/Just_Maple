"""Local preview only. Supervise processes, leaving job recovery to Bun and Temporal."""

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
        self.setup = self.env.pop("JM_SETUP", None) or secrets.token_hex(24)
        self.port = int(self.env.get("JM_TEMPORAL_PORT", "17233"))
        self.env.update(JM_DATA=str(home), JM_TEMPORAL=f"127.0.0.1:{self.port}")
        self.services = {}
        self.stopping = False
        root = Path.cwd()
        self.commands = {
            "temporal": [
                binary,
                "server",
                "start-dev",
                "--ip",
                "127.0.0.1",
                "--port",
                str(self.port),
                "--headless",
                "--db-filename",
                str(home / "temporal.db"),
            ],
            "api": ["bun", str(root / "src/server/main.ts")],
            "worker": ["node", str(root / "src/worker/main.mjs")],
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
            if name == "api":
                env["JM_SETUP"] = self.setup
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
            signal.signal(signal.SIGTERM, self.stop)
            signal.signal(signal.SIGINT, self.stop)
            try:
                for name in self.commands:
                    self.launch(name)
                if not self.stopping:
                    print(
                        "Open "
                        + self.env["JM_ORIGIN"]
                        + ". First enrollment only, host setup key "
                        + self.setup,
                        flush=True,
                    )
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
        Supervisor(Path(os.environ["JM_DATA"]).resolve(), sys.argv[1]).run()
