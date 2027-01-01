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
| `JM_SETUP` | Long random first-enrollment secret, kept out of logs and provided to the first Owner out of band |

Start the app from the repository root with `python3 tools/supervise.py temporal`. The `temporal` argument names the CLI used for the health check; this mode does **not** start or stop the Temporal server. The supervisor refuses to start Bun if the external service is unhealthy. It supervises Bun and the Node worker, with bounded process restarts. The public app binds to loopback; the reverse proxy owns HTTPS. A process manager should restart the supervisor after a failed external health check. Do not put `JM_SETUP` in a world-readable unit or command line. The external mode does not print the secret.

Before enrolling real people, prove the fixed origin and passkey relying-party ID on the actual host. Then run the prescribed two-person and fault trials from the Draft 3 acceptance specification against a disposable home and a real phone. That specification is kept outside this repository in `PaperAero-Research/multiplayer-mvp/draft-3/Acceptance.md`. A successful health check or local browser trial is not pilot acceptance.
