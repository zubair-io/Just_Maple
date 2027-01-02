# Recover a local engineering preview

Use this procedure only with a trusted, disposable installation of the current schema. It exercises both directions of SQLite backup skew with development Temporal. It does not cover production Temporal, host destruction without a current checkpoint, or live failover.

## Before using real data

A fresh server starts an authority journal next to the application database. A separate protected local volume can be selected before first start using an absolute `JM_RECOVERY_JOURNAL` path with a private, existing parent directory. Store only one installation per journal. The journal holds identifiers, grants, credential counters, note invalidations, suppression records, usage and effect receipts. It excludes private keys, message text and document bodies. The application, Temporal snapshots, journal, manifests and checkpoint are all sensitive. Keep them outside the repository on protected storage. The default location shares the same disk failure risk as the application.

The server checks the installation, origin and journal cursor before listening. Cross-file SQLite commits can be interrupted by host failure. A cursor mismatch refuses startup. Never delete the journal to resolve an error. The hash chain detects inconsistency against a separately trusted checkpoint. It cannot establish freshness if the operator supplies stale copies of both or an attacker can rewrite the checkpoint. The code does not implement off-host replication.

A populated preview from before journal support requires a one-time baseline. Keep a separate offline copy first. Confirm this is the latest authoritative original with the correct grants and deletions. Never baseline an old backup. Stop the launcher, use its original JM_DATA and JM_ORIGIN, then run `bun src/server/main.ts --initialize-reviewed-original`. This exits without listening. Make a new backup. Earlier snapshots cannot be safely upgraded by this procedure.

## Rehearse with synthetic data

Run `python3 tools/recovery-trial.py` from the repository root with the web dependencies, Temporal CLI, local Ollama and Chromium available. TEMPORAL_BIN and CHROME_BIN can point to the executables. This uses new ports, temporary folders and virtual passkeys. It captures revision 3 with a shared document and an active note, then forgets the note, creates revision 4 and removes the second member. It also saves a review from chat while Temporal is offline. With the latest application snapshot the same request must produce verified quotations and exactly one measured call. With the older snapshot it must remain absent. The trial restores both combinations and asserts the old sessions fail, fresh sign-ins work, search and document access respect revocation, neither note version returns and the verified receipt remains. The temporary folders are removed on exit.

## Snapshot and restore

Use Python 3.10+ and local SQLite. Substitute private paths for the shell variables. The output folder and checkpoint file must be new.

1. Capture the two stores using the SQLite backup API. The manifest records separate capture times in nanoseconds and file digests. Keep it with both snapshot files.

   ```sh
   python3 tools/recovery.py backup "$HOME_DIR" "$SNAPSHOT"
   ```

2. Before a planned recovery, stop the original launcher and all external workers. Freeze the original installation until cutover is complete. Make a fresh checkpoint against the current journal. Retain this independently. If the original store is gone, recovery requires an already retained, trusted checkpoint covering the last change. If you cannot establish coverage, leave the installation offline.

   ```sh
   python3 tools/recovery.py seal "$HOME_DIR" "$JOURNAL" "$CHECKPOINT"
   ```

3. Pick two snapshots from that installation. Use the same folder for both unless rehearsing skew. Stage into a new folder. The recovery.pending marker refuses normal startup. Leave incomplete or mismatched folders quarantined.

   ```sh
   python3 tools/recovery.py stage "$APP_SNAPSHOT" "$WORKFLOW_SNAPSHOT" "$JOURNAL" "$CHECKPOINT" "$STAGED"
   ```

   The default cancels unfinished work. To recover local answers and reviews that never reached Ollama, append `--resume-local` to the stage command. Use it only with the same trusted local endpoint. A gap between the application and the sealed journal disables resumption for the entire snapshot. A request with a destination, approval, receipt, removed access, changed binding or any call reservation for its current generation cannot resume. The server checks permissions, inputs and spending limits again before dispatch.

4. Review review.json and inspect the staged application database read-only. Check the Space IDs, archive flags, membership and document counts, actual roles, missing inserts, discarded decisions, usage holds and cancelled work. Check each request ID listed under `resumed` and its retained source model. Activation followed by startup allows these requests to run without waiting for sign-in. If any look wrong, stage again in a fresh directory without the option. The insertion counts describe post-snapshot events. They cannot reconstruct missing content. A later verified effect without a matching receipt, a broken chain or loss of the owner prevents activation. Reconcile against a newer backup. Never infer a grant or reconstruct document text from Temporal.

   ```sh
   sqlite3 -readonly "$STAGED/app.sqlite" 'SELECT space,person,role FROM members ORDER BY space,person'
   ```

5. After checking the original is still stopped and the checkpoint is current, activate with the exact saved origin. Use the staged copy of the journal. Do not resume the original installation or share its live journal with this replacement.

   ```sh
   python3 tools/recovery.py activate "$STAGED" "$JOURNAL" "$CHECKPOINT" "$JM_ORIGIN"
   unset JM_RECOVERY_JOURNAL
   JM_DATA="$STAGED" PORT="$ORIGINAL_LOCAL_PORT" tools/dev.sh
   ```

   A new worker secret and queue isolate earlier workflows. Sessions, invitation links, pending approvals, remote provider connections and their Space shares are cleared. Only eligible local bindings required by resumed requests are retained. Remote connections must be added again by their current owner using a new key entry after restoration; owners must explicitly share them again. Keep the installation provider.key separately for normal backups, but do not let a restored database silently reuse a remote credential. Sign in again using an enrolled passkey, check membership, re-establish the model and review interrupted jobs individually. Each resumed request keeps its identity and starts a new generation on the replacement queue. Historical Temporal executions stay isolated. An unknown model call keeps the slot on hold. Counters and charged usage are preserved. Make a fresh backup after cutover.

The journal records only the job and version for a judgment. If the backup lacks a later judgment, staging removes older decisions for that version to prevent stale acceptance after a withdrawal. Review the missing judgment count and use a newer backup to recover the original feedback.
