# Durable Code loop · local Mac trial

Run on 2 January 2027 against a disposable Just Maple home at `http://localhost:4581`.
The server and Temporal development service ran on the Mac; the coding device
used a separate test app identity and a disposable Git repository. The Space
shared the account owner's local Muse connection with an explicit token limit.

The browser created the Space, authorized coding, registered the Mac, selected
`muse-glimmer-1.5:30b-nvfp4`, requested a README edit, and authorized the Mac.
No browser or test code queued a file operation. The Temporal coordinator asked
Muse for each next action and persisted the intent before the Mac received it.

The Mac returned signed receipts for tracked-file discovery, two reads, the
replacement, `bun test`, and the Git diff check. Tests and diff verification
matched the same SHA-256 fingerprint. The coordinator reported
`ready_for_review` only after both checks passed. The original source checkout
remained clean. Revoking the repository offer and Mac device denied later use.
The final run's synthetic job was `eb2aba9e-238d-42fe-bba8-f9ac753f2a41`;
its verified diff fingerprint was
`e296d942938f83de46940cae40e5c47ee833a4c5b5eb063928dba06738748915`.

The two phone-sized screenshots show the review state and test evidence:
[Code request](hosted-coding-phone.png) · [Bun test](hosted-coding-test-phone.png).

Local checks: `bun test tests/app` (218 passed), `npm run build`,
`npm run test:replay`, Swift type check of the Mac device and coding sandbox,
and the native Mac journey with `JM_TEST_AUTOCODE=1` (passed). The unit suite
also covers a saved action after interruption, an uncertain model call,
stop, revocation, a busy local model, a model switch, and malformed responses.

This proves the isolated edit and verification loop. It stops for human review;
this change does not create a commit, open a PR, monitor CI, or deploy code.
