# Coding source enrollment

This is the first boundary for the coding plugin tracked in #151. It does not run commands, edit files, open pull requests or install generated plugins.

The Space owner must explicitly enable the `coding` plugin's `list` and `offer` commands. That advances the Space epoch. A member with Editor or Owner access may then use the registered Mac app to select the **root** of one GitHub repository. The native picker resolves the path with `realpath`, checks that Git reports that exact root, accepts only a credential-free GitHub `origin` URL, and sends only the canonical `owner/repo` name plus the root path to Bun. Bun accepts the offer only with that Mac's signed device request and current Space/plugin permission. Other Space members see the repository name and device label, never the Mac path.

The server stores the person, Space, epoch, device, exact root and repository. `codeSource` rechecks membership, active account, current epoch, device revocation and plugin grant before future execution. A stored source ID is not authority by itself. Turning coding off, changing Space access, revoking the device or removing the member fences the source. The person can remove their own offer even after losing membership; a positive grant is never required to revoke one.

**Next boundary:** a separate device worker must re-resolve the root and verify its Git remote on every claim, create an isolated worktree, and use a reviewed sandbox for every command. It must return bounded command receipts, diffs and test evidence to a durable job. It must never treat a model's final text as proof of completion. GitHub authentication and PR creation need a separate member-owned grant. This enrollment endpoint deliberately cannot execute code.

**Checks:** `bun test tests/app/coding-grants.test.ts`, `node tests/coding-offer-journey.mjs`, and `xcrun swiftc src/apple/JustMaple/MacCodeSource.swift tests/MacCodeSourceTrial.swift -o /tmp/code-source-trial && /tmp/code-source-trial`. The browser journey uses a virtual passkey and signed Mac key on a disposable Bun home. The Mac trial uses a disposable Git repository. Neither test grants a shell command.
