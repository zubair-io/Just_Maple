"""Run on a disposable localhost home only. Never signal an existing installation."""

import os
import re
import secrets
import signal
import socket
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return str(s.getsockname()[1])


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def wait_until(predicate, seconds=25):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if result := predicate():
            return result
        time.sleep(0.1)
    raise TimeoutError(predicate.__name__)


def run(home):
    api = port()
    temporal = port()
    while temporal == api:
        temporal = port()
    env = dict(
        os.environ,
        JM_DATA=str(home),
        PORT=api,
        JM_TEMPORAL_PORT=temporal,
        JM_SETUP=secrets.token_hex(24),
        JM_ORIGIN="http://localhost:" + api,
    )
    log = home / "supervisor.log"

    def launch():
        with log.open("wb") as output:
            return subprocess.Popen(
                ["tools/dev.sh"], env=env, stdout=output, stderr=subprocess.STDOUT
            )

    def current():
        check(host.poll() is None, "Unexpected launcher exit")
        return {
            k: int(v)
            for k, v in re.findall(
                r"^(api|worker|temporal) ready (\d+)$", log.read_text(), re.MULTILINE
            )
        }

    def ready():
        return len(current()) == 3 and "Open http" in log.read_text()

    def crash(name):
        before = current()

        # Only target the fresh service directly held by our own guard.
        def parent(pid):
            return int(subprocess.check_output(["ps", "-p", str(pid), "-o", "ppid="]))

        check(parent(parent(before[name])) == host.pid, "Service ownership changed")
        os.kill(before[name], signal.SIGKILL)
        wait_until(lambda: current()[name] != before[name])
        after = current()
        check(
            all(
                after[k] == pid and alive(pid) for k, pid in before.items() if k != name
            ),
            "Another service stopped",
        )
        print(name, "replaced independently", flush=True)

    host = launch()
    trial = None
    try:
        wait_until(ready, 75)
        db = sqlite3.connect(
            (home / "app.sqlite").as_uri() + "?mode=ro", uri=True, isolation_level=None
        )
        trial = subprocess.Popen(
            ["node", "tests/journey.mjs"], env=dict(env, JM_RESTART="1")
        )

        def dispatch():
            check(trial.poll() is None, "Journey stopped before dispatch")
            return db.execute(
                "SELECT job,attempt FROM calls WHERE slot='busy'"
            ).fetchone()

        job, attempt = wait_until(dispatch, 90)
        crash("worker")

        def requested():
            check(trial.poll() is None, "Journey stopped before API restart")
            return (home / "restart").exists()

        wait_until(requested, 180)
        crash("temporal")
        crash("api")
        (home / "restarted").touch()
        check(trial.wait(timeout=420) == 0, "Journey failed")
        calls = db.execute(
            "SELECT attempt, actual FROM calls WHERE job=?", (job,)
        ).fetchall()
        check(
            len(calls) == 1 and calls[0][0] == attempt and calls[0][1] is not None,
            "First request did not settle as one measured model call",
        )
        print("One measured call for the interrupted worker job", flush=True)
        services = current()
        host.kill()
        host.wait(timeout=5)
        wait_until(lambda: not any(map(alive, services.values())))
        print("No service survived launcher loss", flush=True)
        host = launch()
        wait_until(ready, 75)
        check(
            db.execute("SELECT state FROM jobs WHERE id=?", (job,)).fetchone()
            == ("verified",),
            "Approved work did not survive restart",
        )
        db.close()
        services = current()
        host.terminate()
        check(host.wait(timeout=30) == 0, "Unclean shutdown")
        check(not any(map(alive, services.values())), "Orphan on quit")
        print(
            "PASS: replacement ready on same home, approved work retained and clean quit"
        )
    finally:
        if trial and trial.poll() is None:
            trial.terminate()
            trial.wait(timeout=10)
        if host.poll() is None:
            host.terminate()
            host.wait(timeout=32)


if __name__ == "__main__":
    os.umask(0o077)
    Path(".local/evidence").mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=Path(".local").resolve()) as name:
        run(Path(name))
