# Mac local-model transport trial

Run `bun tests/macos/local-model-trial.mjs` from the repository root while Ollama is serving at `127.0.0.1:11434` with at least one installed model.

Run `bun tests/macos/local-model-trial.mjs --cancel` without Ollama to check that the Mac cancels an in-flight local request when the signed work-status check reports revoked work.

CI runs the scripted `--stream` and `--cancel` cases on macOS. The real Ollama call remains a separate Mac acceptance trial because CI has no installed local model.

The trial compiles the production `MacAgentDevice` and `NativeExchange` Swift sources into a disposable command-line process. It creates a temporary device identity in Keychain for a random local home, verifies signed pulses, claims and receipts against a mock server, and sends a real completion to Ollama through the Mac device code. It removes its Keychain item and temporary model setting on exit.

These check the native request loop, a real local model call and mid-call cancellation. They do not prove enrollment in the signed app, the production Bun route, a phone using the hosted pilot, or recovery after a Mac sleeps. Those require separate release evidence.
