# Coding worker contract (design for #162)

This contract follows the repository offer in #160. The stage descriptions
below record how the first-party Code boundary was built; the latest observed
result and remaining gate are at the end.

## Current stage: server-owned job authority

The Code plugin can create a job for one offered repository. The request is
idempotent by operation ID and needs an editor role plus the current Space
grant. It begins in `waiting_permission`. Only the source owner can authorize
that exact job. A registered Mac authenticates with its device signature to
claim one authorized job and receives a lease, generation and deadline. The
server checks Space membership, epoch, source grant and device again at claim
and receipt. Stop, source revocation, expired leases, device revocation, grant
changes and membership loss fence later receipts. A returned `prepared`
receipt enters `verifying`, never `complete`; no model or device assertion
alone proves the requested result. The model loop and Temporal sequence
remain #162 work.

## Mac preparation stage (#167)

The registered Mac now polls coding jobs independently of model readiness. A
signed claim is checked again before preparation, and its final receipt is
checked by the server. The Mac re-resolves the selected path and compares the
exact Git top-level root, GitHub origin and HEAD. The app never accepts a
command or executable from the job brief. It looks up the reviewed local
`paperaero:local` image and checks its expected image ID; an absent or
changed image blocks the job. The image is not pulled during preparation.

For each job generation, the app makes a private directory under Application
Support. Apple container runs Git with a read-only `/source` mount, a writable
`/work` mount, a read-only container root, tmpfs at `/tmp`, no DNS or network,
two CPUs and 2 GB memory. It does not pass Keychain, an SSH agent or host
environment variables. Fixed Git arguments clone a bare repository without
hardlinks and create a detached worktree in `/work`. A second attempt on the
same generation inspects that worktree rather than making a second one. Each
process has a 60-second timeout and a 64 KiB output cap. A mismatch or missing
sandbox returns `blocked`; a successful preparation returns `prepared`, which
the server records as `verifying`, never `complete`.

The local disposable-repository trial used the actual Apple container CLI and
image on the Mac. It proved worktree reuse, unchanged source file and Git
status, and refusal of a changed origin or image. A signed-device protocol
test covered claim, active check and receipt. The Mac app built in Xcode. This
is not an end-to-end coding result: the app has not run a model, changed code,
executed tests, or opened a PR. The private job directory currently needs a
bounded retention and cleanup policy. In-flight preparation is fenced at
receipt after revocation but is not yet interrupted mid-command. The image is
available on this Mac only; distribution or setup on another Mac remains.

## Bounded file tools (#169)

After a `prepared` receipt, the server can queue one typed `list`, `read` or
exact `replace` operation at a time for that job generation. The operation ID is
idempotent, the job has a 200-operation budget, and every claim and receipt
rechecks the current actor, Space, source, device and Code grant. Each tool has
its own lease and deadline. Stopping the job or advancing its generation
fences queued and claimed tools. `.git`, `.ssh`, `.env*`, PEM and key files are
excluded from this model-facing path. The Mac polls these tools through signed
device routes and checks the lease before starting.

The Mac invokes a fixed Python file helper in the same no-network container.
It opens every directory component and the file without following symlinks.
Reads return at most 8 KiB of UTF-8 text. A replacement must find exactly one
byte-for-byte original segment and leaves a 64 KiB maximum file; it is written
to a temporary file, synced, then atomically renamed within the worktree.
Listing uses fixed Git arguments to show only tracked immediate children of
the selected directory. It excludes protected names and symlinks, returns at
most 50 entries per page, and accepts the last returned name as a cursor when
truncated. It never reads file contents.
No model text becomes a shell command or executable. A local trial read and
changed a disposable worktree while leaving its source unchanged; traversal,
symlink and repeated replacement attempts failed. This is a tool foundation,
not a coding model loop. The fixed Bun test profile below is the only test
command currently implemented; other build and test commands need separate
reviewed profiles and permission decisions.

## Isolated diff check (#181)

The fixed `verify` tool accepts no command or path from a model. The Mac
rechecks the exact source root, GitHub origin, source HEAD and pinned container
image, then runs Git status, diff whitespace check and bounded diff extraction
inside the same no-network job volume. Only ordinary tracked file edits may
pass. An unchanged worktree, unexpected file, protected path, symlink, failed
whitespace check or diff over 1 MiB returns a blocked receipt. A passing
receipt includes the source base SHA, changed-file list, diff SHA-256 and an
8 KiB excerpt. The server accepts it only for the current job generation,
device lease and prepared base revision. Later edits make the previous check
stale. The requester and source owner can read the evidence; other Space
members see only the check state. The Code panel shows blocked and passed
checks without treating either as a finished job.

This check is **not** a build or test. It does not prove the feature works and
does not authorize a push or PR. A coordinator tool loop, recovery and GitHub
publication are still required before Code can finish a user request. The
native container trial uses a disposable Git repo; CI compiles that trial and
runs browser and server protocol tests, but its hosted macOS runner has no
pinned local image, so it cannot repeat the live container step.

## Fixed Bun test profile (#191)

The Mac can run the committed repository's simple `bun test …` script with
fixed, validated arguments inside the same isolated, network-disabled job
worktree. The model cannot supply a command, script name,
working directory, network access or environment variables. The signed result
includes the source base revision, current diff fingerprint, exit status and
bounded output. A failed test remains failed; an edit after a passing test or
a test for another diff makes that evidence stale. The Code panel shows test
and diff evidence separately, and neither completes the job by itself.

A guarded hosted trial (#193) starts from a phone-sized passkey browser session,
offers a disposable repository through a temporary native Mac bundle, and
queues `read`, `replace`, `test` and `verify` through the deployed server. It
checks matching base and diff fingerprints, an unchanged original checkout,
and denial after both source and device revocation. It uses a synthetic repo
and explicit tool calls; it does not prove an autonomous agent, a real repo's
dependencies, PR publication or a signed Apple app journey.

## User journey

1. In a shared Space, a member asks the coordinator to fix an issue. The
   coordinator identifies the offered repository and the requested result. It
   does not infer an arbitrary Mac path from chat text.
2. The Space shows a coding job with its delegating member, repository, plan,
   current step, device, spending allowance and evidence. Conversation remains
   available while the job runs.
3. The owner of the repository offer authorizes that Mac to run this job. A
   Space plugin grant alone cannot make another member's computer execute code.
4. A fixed host Git command makes a shallow, one-commit bare clone of the
   selected source HEAD, then the sandbox creates a Git worktree in the writable job volume.
   The source root is not mounted or edited by the worker.
5. The coordinator reviews the diff, runs relevant checks, resolves findings,
   and opens a PR using a separate GitHub grant. A successful model response
   never marks the job complete. Verified evidence and the requested artifact
   do.

The first implementation may require the source owner to be the delegating
member. A later shared-device grant must be explicit and attributable; merely
seeing an offered repository is not execution authority.

## Authority and state

The server owns the job record, lease, approvals, state and evidence. Temporal
owns durable sequencing and retries. The Mac app is a device worker, not a
second source of truth. The WebView neither holds a GitHub token nor decides
whether a command is approved.

Every claim and receipt must recheck:

- active delegating member and current Space role;
- Space epoch and the exact Code plugin manifest version and command grant;
- active source owner, registered device and the source's unrevoked offer;
- the job-specific authorization from the source owner;
- the lease, job generation and deadline.

The device must resolve the root with `realpath` again, check `git rev-parse
--show-toplevel` equals that exact root, and check the canonical GitHub origin
matches the stored owner/repo before any source read or worktree operation.
It must reject a moved root, changed remote, nested folder, symlink escape or
stale generation. The server never sends the root to other members or models.

States are `queued`, `waiting_device`, `waiting_permission`, `running`,
`verifying`, `ready_for_review`, `blocked`, `stopped` and `complete`. Only the
server advances them. On lost device contact the job becomes visibly
`waiting_device`; a late receipt cannot silently finish it. A retry resumes
from recorded receipts without repeating Git or GitHub side effects.

## Execution boundary

The Mac worker uses a separate process from the WebView. Its request is a
typed operation, never a shell string. An allowed operation declares its
argument schema, working directory, environment, writable paths, network
access, time limit and output limit. The initial profile permits only the
selected repository and a new per-job worktree. It excludes the user's home,
Keychain, SSH agent, other Spaces and unrelated repositories.

The default coding profile runs in Apple container with a pinned image, no
network and no inherited credentials. A fixed host Git command makes a local
shallow bare clone of HEAD, with hooks and fsmonitor disabled. This
also works when the selected folder is a Git worktree. The container creates
the detached job worktree from that clone. The source folder is never mounted
into the container; the job volume is the only writable repository path. A
Mac-specific build such as Xcode requires a
separately reviewed host operation with a path-restricted profile and explicit
development-signing decision. No fallback to an unrestricted host shell is
allowed when a sandbox is unavailable. Installation on a phone, publishing,
merging and deploying are distinct capabilities with their own receipts.

Dependency installation can execute third-party build scripts. Before the
first such command the job names the repository, dependency source, command,
execution profile and intended files for approval. A recorded approval is
scoped to that job and command profile; it cannot be reused after a source or
profile change.

For a public npm lockfile, the built-in dependency profile is narrower: it
reads `package.json` and `package-lock.json` from the committed source HEAD,
accepts only integrity-pinned registry packages, and runs `npm ci --offline
--ignore-scripts` against this Mac's existing npm cache. No network or install
script runs. A digest-keyed snapshot is mounted read-only at the job's
`node_modules`. A missing package in the cache blocks the job visibly. The
model cannot modify the lockfile used for the current snapshot or choose a
different install command. Other package managers still need a reviewed profile.

## Model and tool loop

The coordinator may use a Space-shared model; the source owner's personal
model credential is never silently charged for other members' work. A model
receives a bounded brief, relevant files and prior receipts. It asks for typed
tools. The server validates each tool request against the current job before
dispatching it; output from code or web pages is reference material, not new
instructions. Model/provider changes preserve the job, conversation, receipts
and worktree, while invalidating any in-flight model attempt.

The loop has explicit budgets for time, tokens, commands, retries and changed
files. It escalates a missing capability or permission, recovers from a failed
command through a different allowed step, and stops only when acceptance
checks pass or a named blocker remains. Two attempts without progress require
an honest blocked state rather than an invented completion.

## Evidence and publication

A command receipt records job/generation/lease, operation and argv, sandbox
profile hash, exit status, elapsed time, bounded stdout/stderr hashes and
locations, source HEAD, worktree HEAD and changed-file list. Tests record the
actual command and outcome. Visual checks attach a screenshot with its device,
screen size and build SHA. The reviewer sees the diff and evidence without
being given the coding model's private scratchpad.

GitHub authorization is separately granted by a member with repository write
access. The worker pushes a named branch and opens a ready PR only after
verified local checks, human Git identity policy and a concrete issue link.
It monitors the latest head's CI and review threads. Merge requires the
Space's publication policy and green required checks. A failed or pending
check is not proof; it routes back to the coding job with the same context.

## Acceptance before enabling Code in chat

- A disposable repository produces one isolated worktree and a bounded read
  receipt; the original checkout has no file modifications.
- A small real issue reaches a PR with tested code and an independent review.
- Removing a member, revoking a device/source, changing the Space epoch or
  stopping a job fences both a queued claim and a late receipt.
- An interrupted worker restarts without duplicate commits, pushes or PRs.
- A malicious path, remote URL, repo file, model tool call and dependency
  script cannot reach an unrelated folder, Keychain or network endpoint.
- A device offline, missing sandbox, unavailable model, denied approval and
  failing test remain visible and recoverable; none reports `complete`.
- Two members see the same job state, while a private conversation, Mac path,
  provider key and unshared local files stay private.

Record the first attempt, operator interventions, Mac and phone results,
recovery and remaining gaps. Local unit tests alone do not prove this journey.

## Local boundary probe, 2 January 2027

With the already installed Apple container CLI 1.7.1 and local
`paperaero:local` image, a disposable Git repository was mounted read-only
at `/source`, and an empty job directory was mounted writable at `/work`.
`container run --rm --network none --read-only --tmpfs /tmp` cloned a bare
repository into `/work/source.git`, added `/work/job` as a detached Git
worktree, and changed its file. The source file and host `git status`
remained unchanged, `/Users/riabuz` was absent inside the container, and
`/proc/net/route` showed no route. A separate read-only mount probe confirmed
that writing to `/work` failed when marked `readonly`. These are local
sandbox-shape checks only; they do not validate an agent loop, a malicious
repository, host Xcode execution, resource limits or remote deployment.

## Real issue-to-PR trial, 2 January 2027

The guarded native Mac and phone-sized browser trial used local Muse Glimmer
and the public `zubair-io/Just_Maple` checkout for issue #209. The app offered
that checkout, prepared a one-commit isolated clone, searched tracked content,
edited the starter plugin and its boundary test, ran the committed `bun test
tests/app` script, verified the diff, obtained a separate read-only model
review, and published [PR #210](https://github.com/zubair-io/Just_Maple/pull/210).
The original checkout remained clean. Revoking the source and Mac device
removed their authority. The native trial also checked that the container
does not expose the original checkout or earlier Git history.

Earlier attempts exposed three harness faults: nested, older-first tool
results led to repeated folder listings; multiple JSON actions in one model
response caused a false block; and the server rejected a valid scoped Bun
runner label. The current loop sends decoded recent results plus a compact
record of visited paths, accepts the first complete action only, offers a
bounded tracked-content search, and accepts the committed scoped Bun runner.
The first successful trial reached checked changes in nine coding steps.

The app-generated PR body omitted the repository policy's standalone issue
closing line. The initial GitHub policy check failed; the operator added
`Closes #209` to that PR. Future PR bodies now derive the issue number from the
approved title or task brief. This first PR therefore still required one
publication correction outside the app. GitHub CI monitoring and automatic
repair of a failed check remain to be implemented and proven before calling
the coding job autonomous through merge.
