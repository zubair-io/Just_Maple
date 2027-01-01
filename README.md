# Just Maple

One personal conversation across private and shared Spaces. Each Space has its own coordinator, members and permissions.

This repository starts with contribution rules and verification tooling. There is no application build yet. The planned stack is Bun, SQLite, Temporal, Angular with Transit, and native WebView shells.

## Getting started

Use Git and Python 3.10 or later. From the repository root, enable the local commit checks and run the tests.

```sh
git config --local core.hooksPath .githooks
python3 -m unittest discover -s tests -v
```

Read [the contributor guide](CLAUDE.md) before opening a pull request. [AGENTS.md](AGENTS.md) points to that same guide.

## Pull requests

Open a ready PR from a focused branch with a standalone issue link such as `Closes #1`. Main requires resolved review conversations, a rebase merge and three GitHub Actions checks.

- **Repository policy** checks the linked issue and every proposed commit for attribution, subject, linear history and source file size.
- **Tooling tests** exercise those rules in disposable Git repositories.
- **Secret scan** runs Gitleaks against the proposed history.
