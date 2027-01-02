# Mac local-model transport trial

Run `bun tests/macos/local-model-trial.mjs` from the repository root while Ollama is serving at `127.0.0.1:11434` with at least one installed model.

The trial compiles the production `MacAgentDevice` and `NativeExchange` Swift sources into a disposable command-line process. It creates a temporary device identity in Keychain for a random local home, verifies signed pulses, claims and receipts against a mock server, and sends a real completion to Ollama through the Mac device code. It removes its Keychain item and temporary model setting on exit.

This checks the native request loop and local model call. It does not prove enrollment in the signed app, the production Bun route, a phone using the hosted pilot, or recovery after a Mac sleeps. Those require separate release evidence.
