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
