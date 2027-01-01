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

## Proxmox restore drill

Restore a full backup into a **new** CT ID with `onboot=0`. Do not start it or attach it to the production tunnel. After `pct restore`, read `pct config NEW_ID`: the restored network can retain the original DHCP setting even when a disconnected network was requested on the restore command. Set a unique hostname, `ip=manual` and `link_down=1`, then read the config again before starting the clone.

The January 1 pilot drill restored the app and journal volume **contents**, but both mounted directory roots became `root:root` mode `755`. The live roots were owned by the app service account and mode `700`. In the disconnected clone, inspect `stat -c '%U:%G %a %n' /var/lib/justmaple /var/lib/justmaple-journal`. If they do not match the service account, repair **only those mount roots** with `chown justmaple:justmaple` and `chmod 700`. Do not recursively rewrite restored file ownership. The supervisor now refuses to launch Bun if either volume is not writable.

Only then boot the clone, confirm it has no external address, check Temporal and app health locally, and run SQLite integrity checks on both the app database and recovery journal. Keep the clone offline; its copied origin and tunnel credentials must never serve real traffic. Destroy the clone after recording results. Follow [recovery](recovery.md) for the separate application-level authority and snapshot-skew checks before any actual cutover.
