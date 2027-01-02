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

For the Proxmox pilot, install this systemd drop-in before a populated restore. The `!` prefix runs only this preflight with root credentials while retaining the unit's other restrictions; the app itself still runs as `justmaple`. The script accepts no path arguments, verifies that both expected ZFS subvolumes are mounted for the same container, and repairs only their directory roots. A missing or unexpected mount fails the service rather than starting on an empty root filesystem directory.

```ini
# /etc/systemd/system/justmaple-pilot.service.d/mount-roots.conf
[Service]
ExecStartPre=!/usr/bin/python3 /srv/justmaple/source/tools/pilot_mounts.py
```

Run `systemctl daemon-reload` after installing the drop-in. Keep this helper pilot-specific: a storage migration needs a reviewed update to the source checks before service restart. The unprivileged supervisor also checks writability and remains a second fail-closed guard.

On a public HTTPS origin, an account cannot use the server's loopback Ollama service. Each person connects their own OpenAI-compatible HTTPS provider once, then may share it with Spaces they belong to. The connection owner sets a token allowance for each Space using that credential. The app service account must also have a network egress rule that denies private, loopback and link-local destinations except the app and Temporal ports it needs and DNS resolution. The URL check alone does not protect against DNS rebinding. Test that the app account can reach a public HTTPS provider but cannot reach a private address or an unapproved loopback port. Public registration still needs host-level signup and storage abuse controls before broad availability; the two-person pilot does not establish those limits.

Before enrolling real people, prove the fixed origin and passkey relying-party ID on the actual host. Then run the prescribed two-person and fault trials from the Draft 3 acceptance specification against a disposable home and a real phone. That specification is kept outside this repository in `PaperAero-Research/multiplayer-mvp/draft-3/Acceptance.md`. A successful health check or local browser trial is not pilot acceptance.

## Proxmox restore drill

Restore a full backup into a **new** CT ID with `onboot=0`. Do not attach it to the production tunnel. A restored `net0` can retain the original DHCP setting even when a disconnected network was requested on `pct restore`. Before boot, remove the clone's interface with `pct set NEW_ID -delete net0`, then read `pct config NEW_ID` and confirm both that `net0` is absent and `onboot` is `0`. If the drill requires a network interface, use a separate isolated bridge instead and verify that no route to the pilot or public network exists.

Boot the offline clone and confirm that it has no outward-facing interface. The first two January 1 restores preserved the app and journal volume **contents** but changed both mounted directory roots to `root:root` mode `755`. With the drop-in above, the service should repair only those roots before Bun starts. Inspect `stat -c '%U:%G %a %n' /var/lib/justmaple /var/lib/justmaple-journal` and the service status. If the preflight fails, keep the clone offline and inspect both mount sources; do not recursively rewrite ownership or bypass the mount check.

Check Temporal and PostgreSQL health, the app service and worker, loopback HTTP, and SQLite `PRAGMA integrity_check` on both the app database and recovery journal. Read only aggregate counts to confirm that the expected account and work records were restored; do not print credentials or private content. Keep the clone offline; its copied origin and tunnel credentials must never serve real traffic. Shut down and destroy the clone after recording results. Follow [recovery](recovery.md) for the separate application-level authority and snapshot-skew checks before any actual cutover.

Three populated January 1 drills restored a snapshot containing one passkey account, credential, session, job, message and provider connection. All offline clones had no `net0`. The first two needed manual mount-root repair. In the third, the new preflight repaired `root:root 755` to `justmaple:justmaple 700` on a service restart and again after a reboot from the deliberately reset state. Temporal and PostgreSQL were healthy, the app service was active, loopback HTTP returned 200 with the expected Host header, and both SQLite integrity checks returned `ok`. The clones were destroyed and the live pilot remained active. Passkey login after recovery, snapshot-skew cutover and the prescribed repeated release trials remain open.
