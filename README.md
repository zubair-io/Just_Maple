# Just Maple

One personal conversation across private and shared Spaces. Each Space has its own coordinator, members and permissions.

## Run the local engineering preview

Use Python 3.10 or later, Node 26, npm, Bun 1.4, the Temporal CLI and Ollama. This is a disposable localhost environment. Use a browser for passkeys. Keep development databases private.

```sh
git submodule update --init --recursive
npm ci
tools/dev.sh
```

Keep the launcher running. See [local service recovery](docs/jobs.md#recover-local-services) for restart behavior and the forced-crash test. Open the localhost URL printed by the launcher. Create a passkey account to get your private Space. You can then create Spaces or join an invited Space after its owner approves. Configure the local model in each Space that needs it. If you lose all your passkeys there is no account reset. The [Apple sign-in trial](docs/jobs.md#apple-sign-in-and-lost-sessions) uses a disposable Mac WebView. The system callback on a signed device and real home deployment remain unverified.

[Jobs, limitations and recovery tests](docs/jobs.md) · [Pilot host launch contract](docs/pilot-host.md) · [Transit Angular](https://github.com/zubair-io/transit-angular)

The [Notebook ink engine](plugins/notebooks/README.md) is imported with its Rust and WebAssembly parity checks. The multiplayer page editor and document migration are still in progress.

![Desktop home with two synthetic Spaces](docs/evidence/home.png)

See [backup, restore and the one-time baseline for older previews](docs/recovery.md) before starting an existing populated home.

## Contributing

Use Git and Python 3.10 or later. From the repository root, enable the local commit checks and run the tests.

```sh
git config --local core.hooksPath .githooks
python3 -m unittest discover -s tests -v
```

Read [the contributor guide](CLAUDE.md) before opening a pull request. [AGENTS.md](AGENTS.md) points to that same guide.

## Pull requests

Open a ready PR from a focused branch with a standalone issue link such as `Closes #1`. Main requires resolved review conversations, a rebase merge and three required GitHub Actions checks plus an app build.

- **Repository policy** checks the linked issue and every proposed commit for attribution, subject, linear history and source file size.
- **Tooling tests** exercise those rules in disposable Git repositories.
- **Angular and Bun** compiles the application and runs the server tests.
- **Apple sign-in** checks the Release home policy, builds the Mac preview and compiles both WebView trial variants.
- **Secret scan** runs Gitleaks against the proposed history.
