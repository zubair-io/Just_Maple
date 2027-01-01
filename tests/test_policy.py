import unittest
from tools.policy import check_message, check_size, linked_issue


class PolicyTests(unittest.TestCase):
    def test_human_credit(self):
        check_message("feat(ui)!: update\n\nCo-authored-by: Claude Martin <claude.martin@example.org>",
                      ["Sam Lee <sam@example.org>", "GitHub <noreply@github.com>"])

    def test_agent_credit(self):
        for name in ("Bot", "Agent", "Claude Code", "OpenAI Codex", "Copilot", "Muse", "cursor[bot]", "Gemini CLI"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                check_message(f"docs: update\n\nCo-Authored-By: {name} <dev@example.org>", [])

    def test_issue(self):
        self.assertEqual(linked_issue("Summary\r\nFixes #42\r\n"), "42")
        with self.assertRaises(ValueError):
            linked_issue("Related to #1")

    def test_lines(self):
        check_size("file.ts", 0, 570)
        check_size("file.ts", 600, 590)
        with self.assertRaises(ValueError):
            check_size("file.ts", 570, 571)
