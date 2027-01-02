# Mac local-model transport trial

Run `bun tests/macos/local-model-trial.mjs` from the repository root while Ollama is serving at `127.0.0.1:11434` with at least one installed model.

Run `bun tests/macos/local-model-trial.mjs --cancel` without Ollama to check that the Mac cancels an in-flight local request when the signed work-status check reports revoked work.

Run `bun tests/macos/server-model-trial.mjs` with Ollama to check a complete local chat call through the production Bun device routes and native Mac proxy. It uses a disposable server home, a temporary device identity and the first installed local model. The server must save an answer and attribute measured token use to the connection owner. No pilot data or API key is used.

CI runs the scripted `--stream` and `--cancel` cases on macOS. The real Ollama call remains a separate Mac acceptance trial because CI has no installed local model.

The trial compiles the production `MacAgentDevice` and `NativeExchange` Swift sources into a disposable command-line process. It creates a temporary device identity in Keychain for a random local home, verifies signed pulses, claims and receipts against a mock server, and sends a real completion to Ollama through the Mac device code. It removes its Keychain item and temporary model setting on exit.

The local-model trial checks the native request loop, a real local model call and mid-call cancellation. The server-model trial also checks the production Bun device routes, model discovery, personal connection, chat execution and metering. Neither proves passkey enrollment in the signed app, a phone using the hosted pilot, or recovery after a Mac sleeps. Those require separate release evidence.

The Bun device tests also simulate a Mac that stops advertising its model during a claimed call. The server fails that work promptly and shows the chat as blocked with an explicit offline reason. A real sleep and reconnect still needs a hosted pilot trial.

`node tests/agent-device-ui.mjs` uses a disposable Bun home and virtual passkey to exercise the enrollment screen, signed device request, replay rejection and revocation in a phone-size browser. CI runs it after the web build. Set `JM_AGENT_DEVICE_SCREENSHOT` to capture the enrollment view.

For the guarded real PR journey, use a clean current `zubair-io/Just_Maple`
checkout after the pilot has the coding publication routes. Set
`JM_TEST_ORIGIN` to the pilot HTTPS origin, `JM_TEST_REAL_SOURCE` to that
checkout, `JM_TEST_REAL_REPOSITORY=zubair-io/Just_Maple`,
`JM_TEST_AUTOCODE=1`, and `JM_TEST_WRITE=create-public-pr`, then run
`node tests/macos/hosted-coding-job.mjs`. This creates a synthetic passkey
account and Space, offers the real checkout, asks the Mac model to fix issue
#209, waits for independent review, approves the exact checked diff, and
lets the registered Mac publish one GitHub PR. It does not merge the PR or
register the inert plugin. It requires this Mac's Ollama model and GitHub
credentials. The write guard deliberately keeps it out of CI.

The synthetic hosted coding journey uses the same script with
`JM_TEST_WRITE=create-coding-job` and `JM_TEST_AUTOCODE=1`, without
`JM_TEST_REAL_SOURCE`. Coding requests now start automatically, so a trial
without a selected Space model is invalid and blocks visibly.
