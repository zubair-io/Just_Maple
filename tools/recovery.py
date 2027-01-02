"""Restore a development home into a fresh directory. Never edit the source."""

import argparse
import fcntl
import hashlib
import json
import os
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path


def check(value, reason):
    if not value:
        raise ValueError(reason)


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def read(path):
    return json.loads(path.read_text())


def write(path, record):
    with path.open("x") as f:
        json.dump(record, f, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())


def source(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)


def copy(source_path, target):
    check(not target.exists(), "Destination exists")
    with closing(source(source_path)) as old, closing(sqlite3.connect(target)) as new:
        old.backup(new)
        check(
            new.execute("PRAGMA integrity_check").fetchall() == [("ok",)],
            "Invalid store",
        )


def cursor(db):
    rows = db.execute(
        "SELECT installation,seq,tip,origin FROM recovery_cursor CROSS JOIN config"
    ).fetchall()
    check(len(rows) == 1, "Invalid installation")
    return dict(zip(("installation", "seq", "tip", "origin"), rows[0], strict=True))


def schema(db):
    rows = db.execute(
        "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type,name"
    ).fetchall()
    return hashlib.sha256(json.dumps(rows).encode()).hexdigest()


def checkpoint(db):
    return dict(cursor(db), schema=schema(db), format=1)


def backup(home, out):
    out.mkdir(mode=0o700)
    data = {}
    for name in ("app.sqlite", "temporal.db"):
        path = out / (name + ".snapshot")
        copy(home / name, path)
        data[name] = {"captured": time.time_ns(), "sha256": digest(path)}
    with closing(source(out / "app.sqlite.snapshot")) as db:
        data.update(checkpoint(db))
    write(out / "manifest.json", data)


@contextmanager
def offline(home):
    with (
        (home / "launcher.lock").open("a") as lock,
        closing(sqlite3.connect(home / "host.lock.sqlite", timeout=0)) as lease,
    ):
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        lease.execute("BEGIN EXCLUSIVE")
        yield


def seal(home, journal, path):
    # The independently retained checkpoint is the trust anchor. A snapshot
    # alone is insufficient, even if its own hash and schema still match.
    with offline(home), closing(source(home / "app.sqlite")) as db:
        expected = checkpoint(db)
        with closing(source(journal)) as log:
            verify(log, expected, expected)
        write(path, expected)


def verify(log, base, head, apply=None):
    check(
        base["format"] == head["format"] == 1 and base["schema"] == head["schema"],
        "Schema mismatch",
    )
    check(
        base["origin"] == head["origin"]
        and base["installation"] == head["installation"],
        "Different home",
    )
    identity = log.execute(
        "SELECT installation,origin,format FROM recovery_identity"
    ).fetchall()
    check(identity == [(head["installation"], head["origin"], 1)], "Different journal")
    tip = head["installation"]
    seq = 0
    check(0 <= base["seq"] <= head["seq"], "Invalid cursor range")
    if not base["seq"]:
        check(base["tip"] == tip, "Wrong starting point")
    for n, kind, payload, stored in log.execute(
        "SELECT seq,kind,payload,tip FROM recovery_events ORDER BY seq"
    ):
        seq += 1
        tip = hashlib.sha256(f"{tip}:{seq}:{kind}:{payload}".encode()).hexdigest()
        check(n == seq and stored == tip, "Broken journal chain")
        if seq == base["seq"]:
            check(tip == base["tip"], "Snapshot is not on this journal")
        if seq > base["seq"] and apply:
            apply(kind, json.loads(payload))
    check(
        seq == head["seq"] and tip == head["tip"],
        "Journal is stale or the seal is out of date",
    )


def replay(db, kind, row):
    table, op = kind.split(".")
    sql = db.execute
    if table == "commands":
        sql("INSERT OR IGNORE INTO fenced_commands VALUES(:actor,:id)", row)
    elif table == "erasures":
        check(op == "insert", "Unexpected erasure mutation")
        check(sql("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='erase_content'").fetchone(),
              "Snapshot predates safe erasure replay. Reconcile offline before opening.")
        if row["kind"] == "notebook_revision":
            check(sql("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='erase_notebook_revision'").fetchone(),
                  "Snapshot predates safe Notebook erasure replay. Reconcile offline before opening.")
        sql("INSERT OR IGNORE INTO erasures VALUES(:kind,:ref,:version,:operation)", row)
    elif table == "judgments":
        # Missing critiques or withdrawals must never resurrect stale acceptance.
        sql("DELETE FROM judgments WHERE job=:job AND version=:version", row)
    elif table == "members":
        # Never recreate grants from the journal. Removal and rejoin require
        # fresh enrollment. An ownership change may quarantine the home.
        if op == "delete":
            sql("DELETE FROM members WHERE space=:space AND person=:person", row)
        elif op == "update" and row["role"] == "viewer":
            sql(
                "UPDATE members SET role='viewer' WHERE space=:space AND person=:person",
                row,
            )
        elif op == "update" and row["role"] == "editor":
            sql(
                "UPDATE members SET role='editor' WHERE space=:space AND person=:person AND role='owner'",
                row,
            )
    elif table == "credentials":
        if op == "delete":
            sql("DELETE FROM credentials WHERE id=:id", row)
        elif op == "update":
            sql(
                "UPDATE credentials SET counter=max(counter,:counter) WHERE id=:id", row
            )
    elif table == "people" and (op == "delete" or not row["active"]):
        sql("UPDATE people SET active=0 WHERE id=:id", row)
    elif table == "spaces":
        sql(
            "UPDATE spaces SET epoch=max(epoch,:epoch),archived=max(archived,:archived) WHERE id=:id",
            row,
        )
    elif table == "notes" and op != "insert":
        # Even a correction invalidates the old value. Do not copy newer text
        # from a different backup into this one.
        sql("UPDATE notes SET body=NULL,version=:version WHERE id=:id", row)
    elif table == "suppressed":
        sql("INSERT OR IGNORE INTO suppressed VALUES(:job)", row)
    elif table == "jobs" and row["receipt"]:
        check(
            sql(
                "SELECT 1 FROM checklist_checks WHERE job=:id AND result=:receipt", row
            ).fetchone(),
            "Later effect receipt needs operator reconciliation",
        )
    elif table == "calls":
        columns = ["attempt", "job", "generation", "actor", "payer", "model", "kind",
                   "started", "period", "ceiling", "actual", "finished", "slot", "cleared"]
        present = {column[1] for column in sql("PRAGMA table_info(calls)")}
        columns += [name for name in ("remote", "credential_owner") if name in present]
        sql(f"INSERT OR REPLACE INTO calls({','.join(columns)}) VALUES({','.join('?' for _ in columns)})",
            [row.get(name, 0 if name == "remote" else None) for name in columns])
    elif table == "provider_shares":
        # A later revocation cannot be undone by an older backup. No provider
        # grant is recreated: restored remote credentials must be entered again.
        if op == "delete" and sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_shares'").fetchone():
            sql("DELETE FROM provider_shares WHERE space=:space", row)
    elif table == "provider_activity":
        # The journal omits the provider host; retain the fact of a later
        # change without copying a destination from another backup.
        if op == "insert" and sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_activity'").fetchone():
            sql("INSERT OR IGNORE INTO provider_activity(id,space,actor,action,host,at) VALUES(:id,:space,:actor,:action,'',:at)", row)
    elif table == "tariffs":
        sql("INSERT OR REPLACE INTO tariffs VALUES(:scope,:version,:model,:owner,:inputRate,:outputRate,:fixed,:cap)", row)
    elif table == "charges":
        sql("INSERT OR REPLACE INTO charges VALUES(:attempt,:scope,:period,:version,:maximum)", row)
    elif table == "settlements":
        # The journal retains the accounting facts without private free text.
        sql("INSERT OR REPLACE INTO settlements VALUES(:attempt,:version,:kind,:amount,:delta,:at,:actor,NULL,NULL)", row)
    elif table == "viewer_reads":
        sql("INSERT OR IGNORE INTO viewer_reads VALUES(:attempt,:scope,:person,:period)", row)
    elif table == "viewer_limits":
        sql("INSERT OR REPLACE INTO viewer_limits VALUES(:scope,:ceiling)", row)
    elif table == "allowances":
        sql("INSERT OR REPLACE INTO allowances VALUES(:scope,:ceiling)", row)
    elif table not in {"jobs", "notes", "people", "messages", "revisions"}:
        raise ValueError("Unknown journal event")


def plan_resume(db, enabled):
    db.execute("CREATE TEMP TABLE resume(id TEXT PRIMARY KEY,source TEXT)")
    if not enabled:
        return []
    # No pending disclosure or external effect can cross the restore boundary.
    # The dispatcher checks access, inputs and the budget again before inference.
    db.execute("""
        INSERT INTO resume
        SELECT j.id,j.source FROM jobs j JOIN people p ON p.id=j.actor AND p.active=1
        LEFT JOIN spaces s ON s.id=j.source
        LEFT JOIN members m ON m.space=s.id AND m.person=j.actor
        WHERE j.state IN ('queued','running') AND j.kind IN ('answer','review')
        AND j.target IS NULL AND j.selected IS NULL AND j.receipt IS NULL
        AND (j.scope=j.actor OR (j.scope=s.id AND m.role IN ('owner','editor')))
        AND ((j.source=j.actor AND j.epoch=1 AND p.model=j.model)
           OR (s.archived=0 AND s.epoch=j.epoch AND m.role IS NOT NULL AND s.model=j.model))
        AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.job=j.id AND c.generation=j.generation)
        AND NOT EXISTS (SELECT 1 FROM suppressed h WHERE h.job=j.id)
        AND NOT EXISTS (SELECT 1 FROM checklist_checks k WHERE k.job=j.id)
    """)
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_connections'").fetchone():
        db.execute("DELETE FROM resume WHERE source IN (SELECT scope FROM provider_connections)")
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_shares'").fetchone():
        db.execute("DELETE FROM resume WHERE source IN (SELECT space FROM provider_shares)")
    return [row[0] for row in db.execute("SELECT id FROM resume ORDER BY id")]


def clear_succession(db):
    sql = db.execute
    # Never revive a revoked nomination or a past consent window from backup.
    if sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='successors'").fetchone():
        sql("DELETE FROM successors")
        sql("UPDATE loss_cases SET editor=NULL WHERE status='open'")


def settle_interrupted_slots(db, now):
    columns = {row[1] for row in db.execute("PRAGMA table_info(calls)")}
    if "remote" not in columns:
        # A backup from before provider classification remains conservative.
        db.execute(
            "UPDATE calls SET slot='unknown',finished=COALESCE(finished,?) WHERE slot='busy'",
            (now,),
        )
        return
    db.execute(
        """UPDATE calls SET slot=CASE WHEN remote=1 THEN NULL ELSE 'unknown' END,
           finished=COALESCE(finished,?),
           cleared=CASE WHEN remote=1 THEN COALESCE(cleared,?) ELSE cleared END
           WHERE slot='busy'""",
        (now, now),
    )


def reconcile(db, resume_local=False):
    sql = db.execute
    for table in (
        "sessions",
        "clients",
        "draft_keys",
        "invitations",
        "offers",
        "approval_checks",
    ):
        sql(f"DELETE FROM {table}")
    clear_succession(db)
    resumed = plan_resume(db, resume_local)
    # A restored secret or endpoint must never silently resume paid inference.
    for table in ("provider_shares", "provider_connections", "provider_receipts"):
        if sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            sql(f"DELETE FROM {table}")
    sql(
        "UPDATE spaces SET epoch=epoch+1, model=CASE WHEN id IN (SELECT source FROM resume) THEN model END"
    )
    sql("UPDATE people SET model=NULL WHERE id NOT IN (SELECT source FROM resume)")
    sql(
        """UPDATE jobs SET state='queued',generation=generation+1,attempt=NULL,detail='Queued',
        epoch=CASE WHEN actor=source THEN 1 ELSE epoch+1 END,updated=?
        WHERE id IN (SELECT id FROM resume)""",
        (time.time_ns() // 1000000,),
    )
    settle_interrupted_slots(db, time.time_ns() // 1000000)
    paused = sql("""UPDATE jobs SET state='cancelled',generation=generation+1,selected=NULL,attempt=NULL,
              detail='Interrupted by restore. Check the result before requesting new work.'
              WHERE state IN ('waiting','queued','running','conflict','disclosed','blocked') AND id NOT IN (SELECT id FROM resume)""").rowcount
    check(
        not sql("""SELECT 1 FROM spaces s WHERE
           (SELECT count(*) FROM members m JOIN people p ON p.id=m.person
            WHERE m.space=s.id AND m.role='owner' AND p.active=1)<>1""").fetchone(),
        "Owner reconciliation required",
    )
    check(not sql("PRAGMA foreign_key_check").fetchone(), "Broken references")
    receipts = 0
    for (
        job,
        receipt,
        body,
        operation,
        result,
    ) in sql("""SELECT j.id,j.receipt,r.body,r.operation,c.result FROM jobs j
       LEFT JOIN checklist_checks c ON c.job=j.id LEFT JOIN revisions r ON r.doc=json_extract(j.receipt,'$.doc')
       AND r.version=json_extract(j.receipt,'$.version') WHERE j.state='verified'"""):
        check(
            receipt
            and body
            and job == operation
            and result == receipt
            and hashlib.sha256(body.encode()).hexdigest()
            == json.loads(receipt)["digest"],
            "Receipt mismatch",
        )
        receipts += 1
    return {
        "cancelled": paused,
        "resumed": resumed,
        "verified": receipts,
        "held_calls": sql("SELECT count(*) FROM calls WHERE slot='unknown'").fetchone()[
            0
        ],
        "spaces": sql("""SELECT s.id,s.archived,(SELECT count(*) FROM members m WHERE m.space=s.id),
            (SELECT count(*) FROM documents d WHERE d.space=s.id) FROM spaces s ORDER BY s.id""").fetchall(),
    }


def stage(snapshot, workflow, journal, seal_file, out, resume_local=False):
    base, flows, head = (
        read(snapshot / "manifest.json"),
        read(workflow / "manifest.json"),
        read(seal_file),
    )
    check(
        all(
            base[k] == flows[k] for k in ("installation", "origin", "schema", "format")
        ),
        "Different workflow home",
    )
    out.mkdir(mode=0o700)
    write(out / "recovery.pending", head)
    for name, folder, manifest in (
        ("app.sqlite", snapshot, base),
        ("temporal.db", workflow, flows),
    ):
        path = folder / (name + ".snapshot")
        check(digest(path) == manifest[name]["sha256"], "Snapshot checksum mismatch")
        copy(path, out / name)
    copy(journal, out / "authority.sqlite")
    counts = {}
    with (
        closing(sqlite3.connect(out / "app.sqlite")) as db,
        closing(source(out / "authority.sqlite")) as log,
    ):
        db.execute("PRAGMA foreign_keys=ON")
        check(
            all(base[k] == v for k, v in checkpoint(db).items()),
            "Wrong application manifest",
        )

        def apply(kind, row):
            counts[kind] = counts.get(kind, 0) + 1
            replay(db, kind, row)

        with db:
            verify(log, flows, head)
            verify(log, base, head, apply)
            report = reconcile(
                db,
                resume_local
                and base["seq"] == head["seq"]
                and base["tip"] == head["tip"],
            )
            db.execute("UPDATE recovery_cursor SET seq=:seq,tip=:tip", head)
    report.update(
        post_snapshot_events=counts,
        app_time=base["app.sqlite"]["captured"],
        workflow_time=flows["temporal.db"]["captured"],
        files={
            k: digest(out / k)
            for k in ("app.sqlite", "temporal.db", "authority.sqlite")
        },
    )
    report["missing_from_snapshot"] = {
        k: counts.get(k + ".insert", 0)
        for k in (
            "messages",
            "judgments",
            "notes",
            "jobs",
            "revisions",
            "spaces",
            "people",
            "credentials",
        )
    }
    report["invalidated_notes"] = counts.get("notes.update", 0)
    write(out / "review.json", report)
    return report


def activate(out, journal, seal_file, origin):
    head = read(seal_file)
    check(
        head == read(out / "recovery.pending") and head["origin"] == origin,
        "Check installation and origin",
    )
    with closing(source(journal)) as log:
        verify(log, head, head)
    with offline(out):
        check(not (out / "worker.json").exists(), "Old service credentials present")
        files = read(out / "review.json")["files"]
        check(
            set(files) == {"app.sqlite", "temporal.db", "authority.sqlite"},
            "Missing staged file",
        )
        for name, expected in files.items():
            check(
                digest(out / name) == expected
                and all(
                    not side.exists() or side.stat().st_size == 0
                    for side in (out / (name + "-wal"), out / (name + "-journal"))
                ),
                "Staged file changed",
            )
        (out / "recovery.pending").unlink()


def main():
    os.umask(0o077)
    cli = argparse.ArgumentParser()
    commands = cli.add_subparsers(dest="operation", required=True)
    for func, fields in [
        (backup, "home out"),
        (seal, "home journal path"),
        (stage, "snapshot workflow journal seal_file out"),
        (activate, "out journal seal_file origin"),
    ]:
        sub = commands.add_parser(func.__name__)
        sub.set_defaults(handler=func)
        if func is stage:
            sub.add_argument("--resume-local", action="store_true")
        for name in fields.split():
            sub.add_argument(name, type=str if name == "origin" else Path)
    args = vars(cli.parse_args())
    handler = args.pop("handler")
    args.pop("operation")
    report = handler(**args)
    if report:
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
