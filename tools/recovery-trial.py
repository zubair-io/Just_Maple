"""Simulate both backup skew directions with virtual passkeys and local inference."""

import os
import secrets
import socket
import subprocess
import tempfile
import time
from contextlib import closing
from pathlib import Path

from recovery import activate, backup, check, seal, source, stage


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return str(s.getsockname()[1])


def run(root):
    first, last, live = root / "first", root / "last", root / "original"
    journal, anchor = live / "authority.sqlite", root / "sealed.json"
    port = free_port()
    env = dict(
        os.environ,
        PORT=port,
        JM_ORIGIN="http://localhost:" + port,
        JM_TEMPORAL_PORT=free_port(),
        JM_SETUP=secrets.token_hex(24),
        JM_RECOVERY_TRIAL=str(root),
    )
    env.pop("JM_RECOVERY_JOURNAL", None)
    trial = host = None

    def wait(condition):
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            check(host.poll() is None, "Host failed during trial")
            check(trial is None or trial.poll() is None, "Browser trial failed")
            if condition():
                return
            time.sleep(0.15)
        raise TimeoutError("Stage timed out")

    def start(home):
        nonlocal host
        log = root / (home.name + ".log")
        with log.open("wb") as output:
            host = subprocess.Popen(
                ["tools/dev.sh"],
                env=dict(env, JM_DATA=str(home)),
                stdout=output,
                stderr=subprocess.STDOUT,
            )
        wait(lambda: "Open http" in log.read_text())

    def stop():
        if host and host.poll() is None:
            host.terminate()
            check(host.wait(timeout=35) == 0, "Shutdown failed")

    try:
        start(live)
        trial = subprocess.Popen(["node", "tests/journey.mjs"], env=env)
        wait(lambda: (root / "snapshot").exists())
        backup(live, first)
        (root / "snapshot.ready").touch()
        if env.get("JM_PURGE") == "1":
            wait(lambda: (root / "erased").exists())
            stop()
            seal(live, journal, anchor)
            with closing(source(first / "app.sqlite.snapshot")) as before:
                check(before.execute("SELECT 1 FROM messages WHERE text LIKE '%Violet721%'").fetchone(),
                      "Missing message in original backup")
                check(before.execute("SELECT 1 FROM revisions WHERE body='Original heading'").fetchone(),
                      "Missing revision in original backup")
            home = root / "purge-home"
            report = stage(first, first, journal, anchor, home)
            check(report["post_snapshot_events"]["erasures.insert"] >= 2, "No tombstones")
            for folder in [live, home]:
                with closing(source(folder / "app.sqlite")) as db:
                    for statement in db.iterdump():
                        check("Violet721" not in statement and "Original heading" not in statement,
                              "Removed body survived in " + folder.name)
            print("Live and restored SQL rows exclude both markers")
            activate(home, journal, anchor, env["JM_ORIGIN"])
            start(home)
            (root / "erased.ready").touch()
            check(trial.wait(timeout=210) == 0, "Browser removal check failed")
            return
        wait(lambda: (root / "pause-worker").exists())
        stop()
        # Save a real chat request with no opportunity to start its workflow.
        api_log = root / "api-only.log"
        with api_log.open("wb") as output:
            host = subprocess.Popen(
                ["bun", "src/server/main.ts"],
                env=dict(env, JM_DATA=str(live)),
                stdout=output,
                stderr=subprocess.STDOUT,
            )
        wait(lambda: "Just Maple listening" in api_log.read_text())
        (root / "pause-worker.ready").touch()
        for phase, app, workflow in [
            ("workflow-ahead", first, last),
            ("app-ahead", last, first),
        ]:
            wait(lambda phase=phase: (root / phase).exists())
            stop()
            if phase == "workflow-ahead":
                backup(live, last)
                seal(live, journal, anchor)
            home = root / (phase + "-home")
            report = stage(app, workflow, journal, anchor, home, resume_local=True)
            check(
                len(report["resumed"]) == int(phase == "app-ahead"),
                "Incorrect restore plan",
            )
            check(report["verified"] == 1, "Missing receipt")
            check(
                report["missing_from_snapshot"]["revisions"]
                == int(phase == "workflow-ahead"),
                "Unexpected recovery gap",
            )
            print(
                phase,
                "missing from snapshot",
                report["missing_from_snapshot"],
                flush=True,
            )
            with closing(source(home / "app.sqlite")) as staged:
                check(
                    staged.execute("SELECT count(*) FROM sessions").fetchone() == (0,),
                    "Stale session",
                )
                check(
                    staged.execute("SELECT count(*) FROM invitations").fetchone()
                    == (0,),
                    "Stale invitation",
                )
                check(
                    staged.execute("SELECT count(*) FROM fenced_commands").fetchone()[0]
                    == report["post_snapshot_events"].get("commands.insert", 0),
                    "Replay fence mismatch",
                )
            try:
                activate(home, journal, anchor, "https://wrong.invalid")
            except ValueError:
                check((home / "recovery.pending").exists(), "Quarantine lost")
            else:
                raise RuntimeError("Wrong origin accepted")
            activate(home, journal, anchor, env["JM_ORIGIN"])
            start(home)
            (root / (phase + ".ready")).touch()
        check(trial.wait(timeout=210) == 0, "Browser recovery checks failed")
        with closing(source(home / "app.sqlite")) as db:
            check(
                db.execute(
                    "SELECT count(*),count(actual) FROM calls WHERE job=?",
                    (report["resumed"][0],),
                ).fetchone()
                == (1, 1),
                "Expected one measured call",
            )
            print("One model call for the recovered review")
    finally:
        if trial and trial.poll() is None:
            trial.terminate()
            trial.wait(timeout=10)
        stop()


if __name__ == "__main__":
    os.umask(0o077)
    Path(".local/evidence").mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=Path(".local").resolve()) as folder:
        run(Path(folder))
