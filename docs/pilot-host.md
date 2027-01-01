# Separately managed Temporal for the two-person pilot

This is the application-side launch contract. It does not install the host, TLS proxy, PostgreSQL or Temporal. Keep the existing Japanese Maple service and data separate. The current local launcher in `tools/dev.sh` still starts Temporal's development server and must not be used as the pilot.

The pilot host needs an HTTPS origin fixed before the first passkey enrollment, a private local SQLite volume for this app, a protected recovery journal outside that volume, a separately supervised Temporal service with PostgreSQL persistence, and a TLS proxy forwarding only the public app origin to Bun's loopback port. Do not expose Temporal, PostgreSQL or the internal Bun port publicly. Back up application data, recovery journal and Temporal persistence separately. Follow [recovery](recovery.md) before restoring any populated home.

Build the Angular assets with `npm ci && npm run build`. Set these values in the host's protected service configuration:

| Variable | Pilot value |
|---|---|
| `JM_DATA` | Private absolute directory on a local volume, writable only by the app service account |
| `JM_RECOVERY_JOURNAL` | Protected absolute path outside `JM_DATA` |
| `JM_ORIGIN` | Canonical public HTTPS origin, with no path or trailing slash |
| `PORT` | Private loopback port forwarded by the TLS proxy |
| `JM_TEMPORAL` | Private address of the independently managed Temporal frontend, e.g. `127.0.0.1:7233` |
| `JM_TEMPORAL_EXTERNAL` | `1` |

Start the app from the repository root with `python3 tools/supervise.py temporal`. The `temporal` argument names the CLI used for the health check; this mode does **not** start or stop the Temporal server. The supervisor refuses to start Bun if the external service is unhealthy. It supervises Bun and the Node worker, with bounded process restarts. The public app binds to loopback; the reverse proxy owns HTTPS. A process manager should restart the supervisor after a failed external health check. Each person creates a passkey account and owns their private Space; the host has no special account.

On a public HTTPS origin, an account cannot use the server's loopback Ollama service. Each owner connects their own OpenAI-compatible HTTPS provider and sets that Space's budget. The app service account must also have a network egress rule that denies private, loopback and link-local destinations except the app and Temporal ports it needs and DNS resolution. The URL check alone does not protect against DNS rebinding. Test that the app account can reach a public HTTPS provider but cannot reach a private address or an unapproved loopback port. Public registration still needs host-level signup and storage abuse controls before broad availability; the two-person pilot does not establish those limits.

Before enrolling real people, prove the fixed origin and passkey relying-party ID on the actual host. Then run the prescribed two-person and fault trials from the Draft 3 acceptance specification against a disposable home and a real phone. That specification is kept outside this repository in `PaperAero-Research/multiplayer-mvp/draft-3/Acceptance.md`. A successful health check or local browser trial is not pilot acceptance.
