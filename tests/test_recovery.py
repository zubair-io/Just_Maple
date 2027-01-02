import hashlib
import json
import re
import sqlite3
import unittest
from pathlib import Path

from tools.recovery import clear_succession, replay, settle_interrupted_slots, verify


class Recovery(unittest.TestCase):
    def test_restore_cannot_revive_successor_or_authorize_open_case(self):
        clear_succession(self.db)  # Older installation.
        self.db.executescript("""
            CREATE TABLE successors(editor);
            INSERT INTO successors VALUES('prior');
            CREATE TABLE loss_cases(editor,status);
            INSERT INTO loss_cases VALUES('prior','open'),('past','completed');
        """)
        clear_succession(self.db)
        self.assertFalse(self.db.execute("SELECT * FROM successors").fetchall())
        self.assertEqual(self.db.execute("SELECT editor FROM loss_cases ORDER BY rowid").fetchall(),
                         [(None,), ("past",)])

    def setUp(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        self.db = db
        db.executescript("""
            CREATE TABLE recovery_identity(installation,origin,format);
            INSERT INTO recovery_identity VALUES('home','http://localhost',1);
            CREATE TABLE recovery_events(seq,kind,payload,tip);
            CREATE TABLE members(space,person,role);
            INSERT INTO members VALUES('s','a','editor');
            CREATE TABLE credentials(id,person,counter);
            INSERT INTO credentials VALUES('k','a',3);
            CREATE TABLE checklist_checks(job,result);
            CREATE TABLE fenced_commands(actor,id,PRIMARY KEY(actor,id));
        """)
        self.start = {
            "installation": "home",
            "origin": "http://localhost",
            "schema": "v1",
            "format": 1,
            "seq": 0,
            "tip": "home",
        }
        self.head = self.start.copy()
        for kind, payload in [
            ("members.delete", '{"person":"a","space":"s"}'),
            ("credentials.delete", '{"id":"k"}'),
        ]:
            n = self.head["seq"] + 1
            digest = hashlib.sha256(
                f"{self.head['tip']}:{n}:{kind}:{payload}".encode()
            ).hexdigest()
            db.execute(
                "INSERT INTO recovery_events VALUES(?,?,?,?)",
                (n, kind, payload, digest),
            )
            self.head.update(seq=n, tip=digest)

    def test_missing_withdrawal_suppresses_old_acceptance(self):
        self.db.executescript("""
            CREATE TABLE judgments(job,version);
            INSERT INTO judgments VALUES('j','answer'),('j','save');
        """)
        replay(self.db, "judgments.insert", {"job": "j", "version": "answer"})
        self.assertEqual(
            self.db.execute("SELECT * FROM judgments").fetchall(), [("j", "save")]
        )

    def test_every_record_must_match_the_retained_checkpoint(self):
        verify(self.db, self.start, self.head)
        for query in [
            "DELETE FROM recovery_events WHERE seq=1",
            "DELETE FROM recovery_events WHERE seq=2",
            "UPDATE recovery_events SET payload='{}' WHERE seq=1",
        ]:
            self.db.execute("SAVEPOINT original")
            self.db.execute(query)
            with self.assertRaises(ValueError):
                verify(self.db, self.start, self.head)
            self.db.execute("ROLLBACK TO original")
            self.db.execute("RELEASE original")
        for key in ["installation", "origin", "schema", "tip", "format"]:
            with self.assertRaises(ValueError):
                verify(self.db, {**self.start, key: "wrong"}, self.head)

    def test_erasure_requires_a_snapshot_capable_of_replaying_it(self):
        marker = {"kind": "message", "ref": "m", "version": 1, "operation": "op"}
        with self.assertRaisesRegex(ValueError, "predates safe erasure"):
            replay(self.db, "erasures.insert", marker)
        with self.assertRaisesRegex(ValueError, "Unexpected erasure"):
            replay(self.db, "erasures.delete", marker)

    def test_notebook_erasure_refuses_an_older_snapshot_without_its_cleanup_trigger(self):
        self.db.executescript("""
            CREATE TABLE erasures(kind,ref,version,operation);
            CREATE TRIGGER erase_content AFTER INSERT ON erasures BEGIN SELECT 1; END;
        """)
        marker = {"kind": "notebook_revision", "ref": "p", "version": 1, "operation": "op"}
        with self.assertRaisesRegex(ValueError, "predates safe Notebook erasure"):
            replay(self.db, "erasures.insert", marker)
        self.assertEqual(self.db.execute("SELECT count(*) FROM erasures").fetchone(), (0,))

    def test_notebook_erasure_replays_the_current_cleanup_on_a_restored_snapshot(self):
        self.db.executescript("""
            CREATE TABLE erasures(kind TEXT,ref TEXT,version INTEGER,operation TEXT,
              PRIMARY KEY(kind,ref,version));
            CREATE TRIGGER erase_content AFTER INSERT ON erasures BEGIN SELECT 1; END;
            CREATE TABLE notebook_pages(id TEXT,head INTEGER,title TEXT);
            CREATE TABLE notebook_revisions(page TEXT,version INTEGER,title TEXT,tree TEXT);
            CREATE TABLE notebook_fts(page TEXT,version INTEGER,text TEXT);
            CREATE TABLE notebook_assets(id TEXT,page TEXT,bytes BLOB);
        """)
        source = (Path(__file__).parents[1] / "src/server/erasure.ts").read_text()
        trigger = re.search(r"db\.exec\(`(CREATE TRIGGER IF NOT EXISTS erase_notebook_revision.*?)`\)",
                            source, re.S)
        self.assertIsNotNone(trigger)
        self.db.executescript(trigger.group(1))
        tree = json.dumps({"schema": 1, "doc": {"type": "doc", "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "Private text"}]},
            {"type": "image", "attrs": {"asset": "image"}},
        ]}})
        self.db.execute("INSERT INTO notebook_pages VALUES('page',1,'Private title')")
        self.db.execute("INSERT INTO notebook_revisions VALUES('page',1,'Private title',?)", (tree,))
        self.db.execute("INSERT INTO notebook_fts VALUES('page',1,'Private text')")
        self.db.execute("INSERT INTO notebook_assets VALUES('image','page',x'89')")
        marker = {"kind": "notebook_revision", "ref": "page", "version": 1, "operation": "op"}
        replay(self.db, "erasures.insert", marker)
        replay(self.db, "erasures.insert", marker)
        self.assertEqual(self.db.execute("SELECT title,tree FROM notebook_revisions").fetchone(),
                         ("Content removed", None))
        self.assertEqual(self.db.execute("SELECT title FROM notebook_pages").fetchone(),
                         ("Content removed",))
        self.assertEqual(self.db.execute("SELECT count(*) FROM notebook_fts").fetchone(), (0,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM notebook_assets").fetchone(), (0,))

    def test_private_reads_survive_replay_once(self):
        self.db.executescript("""
            CREATE TABLE viewer_reads(attempt PRIMARY KEY,scope,person,period);
            CREATE TABLE viewer_limits(scope PRIMARY KEY,ceiling);
        """)
        for _ in range(2):
            replay(self.db, "viewer_limits.update", {"scope": "s", "ceiling": 0})
            replay(self.db, "viewer_reads.insert", {
                "attempt": "r", "scope": "s", "person": "a", "period": "2027-01-01"
            })
        self.assertEqual(self.db.execute("SELECT * FROM viewer_limits").fetchall(), [("s", 0)])
        self.assertEqual(self.db.execute("SELECT count(*) FROM viewer_reads").fetchone(), (1,))

    def test_no_regrant_or_key_resurrection(self):
        verify(
            self.db, self.start, self.head, lambda kind, row: replay(self.db, kind, row)
        )
        replay(
            self.db, "members.insert", {"space": "s", "person": "a", "role": "editor"}
        )
        replay(self.db, "credentials.insert", {"id": "k", "person": "a", "counter": 7})
        for table in ["members", "credentials"]:
            self.assertEqual(
                self.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0
            )

    def test_later_verified_effect_requires_matching_receipt(self):
        with self.assertRaisesRegex(ValueError, "operator reconciliation"):
            replay(self.db, "jobs.update", {"id": "j", "receipt": "receipt"})

    def test_revoked_provider_share_is_not_recreated_from_an_old_backup(self):
        self.db.executescript("""
            CREATE TABLE provider_shares(space PRIMARY KEY,connection);
            INSERT INTO provider_shares VALUES('s','a');
        """)
        replay(self.db, "provider_shares.delete", {"space": "s", "connection": "a"})
        replay(self.db, "provider_shares.insert", {"space": "s", "connection": "a"})
        self.assertEqual(self.db.execute("SELECT count(*) FROM provider_shares").fetchone(), (0,))

    def test_call_replay_keeps_the_credential_owner(self):
        self.db.executescript("""
            CREATE TABLE calls(attempt PRIMARY KEY,job,generation,actor,payer,model,kind,
              started,period,ceiling,actual,finished,slot,cleared,remote,credential_owner);
        """)
        replay(self.db, "calls.insert", {
            "attempt": "call", "job": "j", "generation": 1, "actor": "a", "payer": "s",
            "model": "m", "kind": "answer", "started": 1, "period": "2027-01-01",
            "ceiling": 100, "actual": 20, "finished": 2, "slot": None,
            "cleared": None, "remote": 1, "credential_owner": "a",
        })
        self.assertEqual(self.db.execute("SELECT remote,credential_owner FROM calls").fetchone(), (1, "a"))

    def test_commands_missing_from_snapshot_remain_fenced(self):
        for _ in range(2):
            replay(self.db, "commands.insert", {"actor": "a", "id": "seen"})
        self.assertEqual(
            self.db.execute("SELECT * FROM fenced_commands").fetchall(), [("a", "seen")]
        )

    def test_restored_remote_call_releases_capacity_but_keeps_unknown_usage(self):
        self.db.executescript("""
            CREATE TABLE calls(attempt,slot,finished,cleared,remote);
            INSERT INTO calls VALUES('hosted','busy',NULL,NULL,1),('local','busy',NULL,NULL,0);
        """)
        settle_interrupted_slots(self.db, 1000)
        settle_interrupted_slots(self.db, 2000)
        self.assertEqual(
            self.db.execute("SELECT attempt,slot,finished,cleared FROM calls ORDER BY attempt").fetchall(),
            [('hosted', None, 1000, 1000), ('local', 'unknown', 1000, None)],
        )

    def test_backup_without_provider_classification_retains_local_hold(self):
        self.db.executescript("""
            CREATE TABLE calls(attempt,slot,finished,cleared);
            INSERT INTO calls VALUES('prior','busy',NULL,NULL);
        """)
        settle_interrupted_slots(self.db, 1000)
        self.assertEqual(
            self.db.execute("SELECT slot,finished,cleared FROM calls").fetchone(),
            ('unknown', 1000, None),
        )
