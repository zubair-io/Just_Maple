# Isolated new-file trial

Issue #202 extends the typed coding worker with `create`. The Mac writes only in
the isolated worktree. A new file is limited to 16 KiB, cannot replace a tracked
file, cannot use protected or ignored paths, and cannot traverse a symlinked
parent. Repeating the same operation with identical bytes succeeds; different
bytes fail. New files enter the Git diff as intent-to-add, so the fixed Bun test
and diff verifier can compare the same base and diff hash.

## Checks on the Mac

- `xcrun swiftc src/apple/JustMaple/MacCodeSource.swift src/apple/JustMaple/MacCodeSandbox.swift tests/macos/code-sandbox-trial.swift -o /tmp/jm-code-create-trial && /tmp/jm-code-create-trial` — passed. The fixture created `plugins/demo/manifest.json`, repeated the create, rejected a changed duplicate, a protected name, a tracked file and a symlinked parent. The Bun fixture read the new manifest. Test and verification receipts matched; the source checkout was unchanged.
- `bun test tests/app` — 222 passed, 0 failed. Includes an already-claimed create fenced by source revocation and invalidation of earlier test/diff receipts after a create.
- `npx tsc -p tsconfig.server.json` — passed.
- `npm run build` — passed.
- `git diff --check` — passed.

This trial uses a synthetic repository and model responses. It establishes the
new-file boundary and evidence path; it does not demonstrate an autonomous
plugin build or PR publication.
