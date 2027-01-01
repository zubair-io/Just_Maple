import sqlite3
import unittest

from tools.recovery import plan_resume


class Resume(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE people(id,active,model);
            INSERT INTO people VALUES ('a',1,'local');
            CREATE TABLE spaces(id,archived,epoch,model);
            INSERT INTO spaces VALUES ('s',0,3,'local');
            CREATE TABLE members(space,person,role);
            INSERT INTO members VALUES ('s','a','editor');
            CREATE TABLE jobs(id,actor,scope,source,target,state,kind,generation,epoch,model,selected,receipt);
            INSERT INTO jobs VALUES ('task','a','s','s',NULL,'queued','review',2,3,'local',NULL,NULL);
            CREATE TABLE calls(job,generation);
            INSERT INTO calls VALUES ('task',1);
            CREATE TABLE suppressed(job);
            CREATE TABLE checklist_checks(job);
        """)

    def test_remote_provider_never_resumes_after_restore(self):
        self.db.execute("CREATE TABLE provider_connections(scope TEXT)")
        self.db.execute("INSERT INTO provider_connections VALUES ('s')")
        self.assertEqual(plan_resume(self.db, True), [])

    def test_opt_in_required(self):
        self.assertEqual(plan_resume(self.db, False), [])

    def test_only_current_generation_counts(self):
        self.assertEqual(plan_resume(self.db, True), ["task"])

    def test_personal(self):
        self.db.execute(
            "UPDATE jobs SET scope=actor,source=actor,epoch=1,kind='answer'"
        )
        self.assertEqual(plan_resume(self.db, True), ["task"])

    def test_never_resume_ineligible_work(self):
        for change in (
            "UPDATE people SET active=0",
            "DELETE FROM members",
            "UPDATE members SET role='viewer'",
            "UPDATE spaces SET archived=1",
            "UPDATE spaces SET epoch=4",
            "UPDATE spaces SET model='other'",
            "UPDATE jobs SET target='other'",
            "UPDATE jobs SET state='waiting'",
            "UPDATE jobs SET state='cancelled'",
            "UPDATE jobs SET receipt='{}'",
            "INSERT INTO calls VALUES('task',2)",
            "INSERT INTO suppressed VALUES('task')",
            "INSERT INTO checklist_checks VALUES('task')",
        ):
            with self.subTest(change=change):
                self.db.execute("SAVEPOINT original")
                self.db.execute(change)
                self.assertEqual(plan_resume(self.db, True), [])
                self.db.execute("ROLLBACK TO original")
                self.db.execute("RELEASE original")
