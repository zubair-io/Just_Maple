"""Exercise Git's actual commit hooks and the independent CI history check."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class GitPolicyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        self.env = {"PATH": os.environ["PATH"], "HOME": temp.name, "GIT_CONFIG_NOSYSTEM": "1"}
        self.git("init", "-q")
        self.git("config", "user.name", "Example Developer")
        self.git("config", "user.email", "developer@example.org")
        (self.repo / "tools").symlink_to(ROOT / "tools")
        self.git("config", "core.hooksPath", str(ROOT / ".githooks"))

    def git(self, *args, success=True, **env):
        result = subprocess.run(["git", *args], cwd=self.repo, env=self.env | env,
                                text=True, capture_output=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stdout.strip() if success else result.stderr

    def test_hooks(self):
        def rejected(message, **env):
            return self.git("commit", "--allow-empty", "-m", message, success=False, **env)

        self.assertIn("Conventional", rejected("update"))
        self.assertIn("human", rejected("docs: update", GIT_AUTHOR_NAME="Codex"))
        self.assertIn("human", rejected("docs: update", GIT_COMMITTER_NAME="Muse"))
        self.assertIn("human", rejected("docs: update\n\nCo-AUTHORED-by: Agent <noreply@anthropic.com>"))
        self.git("commit", "--allow-empty", "-m", "docs: update\n\nCo-authored-by: Ada Smith <ada@example.org>")
        (self.repo / "file.ts").write_text("line\n" * 571)
        self.git("add", "file.ts")
        self.assertIn("571 lines", rejected("feat: addition"))

    def test_ci_rejects_earlier_bad_commit(self):
        self.git("commit", "--allow-empty", "-m", "docs: start")
        base = self.git("rev-parse", "HEAD")
        tree = self.git("rev-parse", "HEAD^{tree}")
        bad = self.git("commit-tree", tree, "-p", base, "-m",
                       "docs: edit\n\nCo-authored-by: Copilot <bot@example.org>")
        head = self.git("commit-tree", tree, "-p", bad, "-m", "docs: finish")
        event = self.repo / "event.json"
        event.write_text(json.dumps({"before": base, "after": head}))
        result = subprocess.run([sys.executable, str(ROOT / "tools/policy.py"), "ci"],
                                cwd=self.repo, text=True, capture_output=True,
                                env=self.env | {"GITHUB_EVENT_PATH": str(event)})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(bad, result.stdout)
        self.assertIn("human", result.stderr)
