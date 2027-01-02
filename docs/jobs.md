# Multiplayer jobs

This is a loopback engineering preview. Only use disposable data. The real two-person pilot has not happened.

## What to try

1. Start a disposable home. Create a passkey account, then verify it. Your private Space appears. Make two shared Spaces and bind the local model to the source in Models.
2. In Maple, save requirements as a Markdown document. In Notebooks, create a document titled “Acceptance checklist”. Share an Editor link from People. Use a separate browser profile on the same host to claim it. Compare the displayed account ID out of band before confirming the claimant.
3. From the private home, ask “How many documents are in Maple? Review the Maple requirements and put the missing tests in Notebooks.” Ask “Where are we?” before the review finishes.
4. Have the Editor change the checklist. Select only some findings and inspect the audience before sharing. Resolve the conflict in Notebooks. Confirm that the two edits coexist and only the selected text crossed the boundary.
5. Reload each browser, inspect the latest revision, then remove the Editor. Their open document must close. A removed person cannot read the document through the API.

## Interrupted enrollment

Each registration challenge lasts five minutes and is bound to the browser that started it. If the passkey prompt closes, begin again. Other people can register independently. An API restart drops incomplete attempts. A passkey saved by the OS before cancellation may need to be removed from the password manager.

The server commits the new account, credential and browser session together after a successful assertion. An invited person can use their private Space immediately but still needs the shared Space owner's confirmation to join it. If two people claim one link, the first successful assertion reserves it. The other receives an error and no shared Space access. Ask the owner to revoke an unexpected claim and issue a fresh link.

Run `JM_ENROLL=1 JM_WORDS=1 tools/trial.sh` for the disposable browser test. It checks SQLite between prompts, starts two independent signups, tests cross-browser submission and replay, then holds one invite assertion until the other person claims the link. The isolated Bun test advances time to cover expiry.

## Repeatable trial

Run tools/trial.sh with the development Temporal service running on port 17233 and local Ollama serving a model. The default model is muse-glimmer-1.5:30b-nvfp4. Set JM_MODEL for another installed model that supports JSON output. Set CHROME_BIN to a Chromium executable if Chrome is unavailable. The trial creates an isolated test database, temporary worker and virtual passkeys in two Chromium contexts. It deliberately kills only its own disposable Bun process. There is no backup or reset of a real account.

The test records screenshots under .local/evidence and exits nonzero if an assertion fails. The test input uses synthetic records. Do not commit screenshots from real user accounts.

| Job | Evidence expected |
|---|---|
| Join | Independent passkey assertions, role-bound claim and owner confirmation |
| Continue talking | Count appears while the request is open and status resolves from records |
| Select findings | A real model returns distinct items citing exact text. No forced success on malformed data |
| Collaborate | Conflict surfaces. A separate Editor preserves revision 2 and appends exactly three approved items in order to revision 3 |
| Recover | The API process dies after the save. The same browser session can reopen revision 3 after restart |
| Restore | An Editor compares revision 2 with 3 and restores 2 as revision 4. Revision 3 is still readable |
| Decline | A second review stays private, the requester can reuse its findings and the destination remains at revision 4 |
| Remove | Editor loses the Space in both UI and state response |

## Transfer a Space while both people have access

In People, expand Transfer ownership under the intended Editor and check the account ID. The Owner verifies a passkey to make a five-minute offer. The Editor opens the offer in People or Work and verifies a separate passkey to accept. Either person can withdraw before acceptance. A role change, archive, provider change, or revocation of the signing session cancels the offer.

A successful transfer changes both roles together, invalidates outstanding invitations and blocks pending jobs. The former Owner stays as an Editor. The new Owner chooses a model again in Models. The Space keeps its token limit and usage. Each personal conversation stays with its original account. This requires a present Owner. Recovery after losing all passkeys remains separate.

Run `JM_TRANSFER=1 tools/trial.sh` with the browser trial environment. It checks denial, demotion, decline, both directions of transfer, a replayed acceptance, invitation removal, the budget and model rebinding before the regular sharing journey.

![An Editor reviewing an ownership offer](evidence/ownership.png)

## Revision and sharing checks

Earlier revisions open read-only. Restore compares the selected revision to the latest one. Confirmation copies the server's stored text into a new revision, including leading spaces and trailing newlines. If another edit lands during confirmation the requester must compare again. Restoring never changes prior history. The app cannot reconstruct whitespace trimmed by earlier versions.

Keep private declines the proposed transfer while preserving the review. Approval records the ordered item digests, new destination anchors, membership, generation, model and permission versions before applying changes. The verifier reads the resulting revision independently, checks the preserved prefix and each checklist line and records a receipt in the write transaction. Failure rolls the write back. A conflict created before these approval records existed needs a fresh review. Matching a source quote checks its presence, not the quality of the recommendation.

## Conversation continuity

A private follow-up has a separate composer draft from a public message in the same Space. The tab stores an unacknowledged chat send in session storage with its actor, client key and audience version. After a dropped response or reload the tab retries the same key. Replies from another account cannot drain that queue. Closing the tab before delivery may lose the pending send. An explicit “Remember that …” stores a personal note and a source ID. Forget removes the active note and excludes that source from routine inference history. This does not erase the original message or already delivered downstream answers.

### Disconnect and return

The personal composer saves an encrypted local draft for this signed-in device. Open a fresh tab in the same browser session or reload to resume it. With multiple tabs, the latest saved version wins. Keep the tab open while editing offline. Restoring a saved draft requires a connection to the same home and the original active session. The server holds the session key and receives the message when you send. Loss of the session ends draft recovery. This does not protect against a compromised server or a script running in the signed-in page.

Space drafts, including questions asked privately about a Space, stay in memory and are cleared on a grant change. While disconnected you can edit the main private draft. Shared views and actions return only after the server confirms access. Messages awaiting acknowledgment use ordinary tab session storage and keep their original command ID. Before retrying, the client checks the account, device, audience and current permissions. A changed audience discards that pending send. Check the conversation to see whether it had already arrived.

Run `JM_OFFLINE=1 tools/trial.sh` with the browser trial environment. It checks recovery after reload, personal and shared draft separation, one interrupted send per removal, and four fresh invitations across five removals. A fresh membership cannot recover the previous pending send.

![A private draft while disconnected](evidence/disconnected.png)

## Decisions from earlier harnesses

Paper Aero’s quick-answer path could consume a longer request. The count fast path here requires full input coverage. The review path retains the count as a separate observation. Its verifier reads the persisted revision and checks the base, unchanged text and chosen findings. Source quotes attest to presence only. They cannot establish that the recommendation is correct.

The Pi Roam review highlighted replaceable execution, replay safety and attention at the point of decision. Temporal receives opaque IDs, SQLite owns the facts and the worker does not own a user session. A duplicate activity cannot claim a running job. Unknown model dispatches block rather than spending again automatically. In this slice a local write and its receipt share a transaction. A new integration would need an explicit recovery contract. There is no second workflow runtime.

## Remaining gates

The current local client refreshes scoped snapshots. It lacks cursor-based event delivery, cross-device draft sync, general multi-step planning, a complete memory graph and signed device verification. Only the local Ollama adapter is connected. Do not assume fair scheduling, production quotas, encrypted operator storage, failover, restore, push delivery, ownership succession or full history deletion. The Apple container still requires a live system-browser test. Never expose this development server or Temporal to the internet.

## Find a decision and follow up

Open Memory in the personal Space or a shared Space. Search looks for words in that Space's current decisions, document heads and eligible authored messages. Use History to see prior wording, contributor and date. Correct checks the version you started editing. Forget removes the version records and suppresses the original memory command and dependent answers from future retrieval. The original command remains in its conversation. Separately entered copies, backups, exports and previously disclosed text are outside this operation.

Open Why on a result to check its inputs. Follow up on a review and ask about the second finding. The request uses the original numbered finding, with an older-revision indicator if necessary. It runs on the current Space model without resending the thread or entire document. An ambiguous former Space name requires selection. Removing a reader prevents reuse of their private results even if they rejoin.

The disposable test uses synthetic decisions, two virtual passkeys, an API restart and local inference. The policy suite inspects model payloads with a stand-in and 10,000 unrelated messages. It checks model replacement, rename collisions, document reorder, correction, removal and rejoin. These tests do not measure real-world recall. Search builds a temporary per-request FTS index, so work grows with Space history. Oversized chat contexts still block. Document reviews can run in sections. Automatic extraction, historical questions in chat and complete purge are pending.

## Share one local endpoint

Models shows each owner's token allowance and usage for the UTC day. The default has no cap. Set zero to prevent new dispatches. The reservation uses serialized request bytes plus 512 tokens of margin and 4,096 possible output tokens. This is an application estimate for local Ollama. Tokenization and template overhead vary. A real provider receipt supersedes the reservation even if the answer failed verification or arrived after Stop. Missing usage stays reserved for 15 minutes after interruption or completion, then counts as estimated against the original day. No monetary billing or paid provider is enabled.

A single host process arbitrates one endpoint for this home. Run one home per endpoint for these tests. Exact reads bypass the model. The next interactive grant favors the least recently served person and then Space. After four interactive grants the oldest ready review gets a turn. Temporal defers a stale selection, and an exhausted workflow blocks only the matching undelivered generation.

With the local Temporal development service running, run `bun tests/contention.ts` separately from the browser trial. This creates a fresh directory and synthetic accounts and uses port 4397. It sends a review, two reads, a mixed request and three questions through the command boundary, cancels the queued mixed review and verifies the returned answers and non-overlapping dispatches. The clock measures server acceptance to local model dispatch and recorded result. This is a small warm fixture. It does not measure screen latency or real-person usability.

### Measure contention between two signed-in people

Run `JM_LOAD=17 tools/trial.sh` after building, with the local development Temporal instance and Muse available. Use a dedicated endpoint. This runs 102 interactive questions plus review calls and can take several minutes. Use `JM_LOAD=1` for a smoke test. The trial signs in an Owner and Editor using virtual passkeys and switches to the authenticated command API in their browser contexts. Each burst sends three exact counts, a mixed count and review, three unrelated questions and a targeted stop per person while a long shared review occupies the endpoint.

The acknowledgment clock runs from browser fetch to decoded response. Read and answer clocks start before invoking the browser command. A read must return the correct count in the durable message. A question starts when its model slot is reserved and finishes when the test can read the correct committed answer. Polling adds up to one polling interval plus scheduler delay. These measurements exclude rendering. Checkpoint gaps are between adjacent successful calls for one review. The trial verifies all source ranges, quotation offsets, active model, payer for each answer and non-overlapping calls. Stopping a queued job must leave no call record, so zero bytes went to the model for it. The separate stop trial covers calls already running.

Only metrics with at least 100 observations include p95. Smaller smoke samples check the worst time. Warmup is excluded from timing and included separately in the token breakdown. Local price is unknown. A single Mac with two browser contexts cannot establish LAN latency or real-device usability.

### Recover an interrupted generation

An interrupted call to a public HTTPS provider on a public-origin home releases this app's execution slot after the request fails or the API restarts. The interrupted job blocks for review; it never replays automatically. Its original payer and unknown usage remain reserved, then become an estimate after 15 minutes. Slot release does not prove the provider stopped processing or that it will not bill for the call. New work still needs its own allowance reservation.

A possibly local endpoint, or a call recorded before provider classification, keeps its slot on hold after an uncertain result. Deterministic reads remain available. Set `JM_DATA` to the running home's absolute data directory. From the repository root run `bun tools/model-slot.ts`. If it reports a held attempt, check the backend directly for outstanding requests. A reachable model catalog alone is insufficient. Only after confirming the backend is idle, run `bun tools/model-slot.ts --confirmed-idle ATTEMPT_ID` with that exact ID. This releases capacity only. A retry is a separate decision in chat. Prior usage stays on the original payer's ledger.


### Review a large requirements document while someone else asks questions

Run `JM_LONG_REVIEW=1 bun tests/contention.ts` with the warm endpoint, then `JM_LONG_REVIEW=1 tools/trial.sh` with the usual browser environment. Both tests use synthetic data. The first interrupts Bun between sections while three questions are queued. The second checks progress in chat and the final review after the two-account journey.

Each Temporal activity requests a bounded section from one document. Bun chooses Markdown boundaries where possible, then whitespace or complete Unicode characters. The 1,200-byte ceiling counts the escaped body for new reviews. A review with an earlier 5,000-byte checkpoint resumes on its original boundaries, checked against the full input fingerprint. Multi-section reviews ask for the highest-risk missing test in each section. Shorter sections can increase the total calls and tokens for a long review. It can miss relationships across sections or repeat a recommendation. Coverage proves all source ranges were supplied and quotations matched. It cannot prove that every gap was found.

The recovery contract follows the Paper Aero and Pi Roam findings. Each dispatch checks the acting member, Space, model, budget and document revisions. SQLite commits the checked quotes, the next generation and the endpoint receipt together. Another person can get the next slot. A restart rechecks stored quotes against the original revision. Stop drops partial quotes and preserves the usage ledger. A changed document requires a new review. An unknown call holds the endpoint. Only the completed review can reach the existing disclosure step, where the owner chooses the findings to share.

![Private chat showing review progress and Stop](evidence/sections.png)

## Apple sign-in and lost sessions

Build a separate preview with a distinct application identifier and callback. Run these commands from the repository root with Xcode installed.

- `tools/apple-preview.sh mac-local` builds a Debug app for the local development server. Set `JM_MAC_SIGN_IDENTITY="Apple Development"` to use an existing signing identity. The default signature is ad hoc.
- `tools/apple-preview.sh mac https://your-host.example` builds a Release preview pinned to your HTTPS server. Substitute your own origin. The script prints the verified bundle path. This is a local build without notarization.
- After building the web app, run `tools/apple-preview.sh simulator https://localhost:4498` then `tools/simulator-preview.sh`. It creates a disposable iPhone, trusts a temporary test CA only there, checks the Release WebView reaches the setup API despite an environment override, and saves a screenshot under `.local/evidence`. Set JM_SIM_RUNTIME and JM_SIM_TYPE for another installed runtime and compatible phone. The test removes its Simulator on exit.
- To check the preview callback, compile the trial below with an extra `-D JM_PREVIEW`, output `.local/native-preview`, and set `JM_PREVIEW=1` alongside JM_NATIVE. Chromium observes the requested callback and passes it to the Swift test. This leaves OS callback delivery and a physical passkey for the device trial.

Open the same home in a browser and enroll a passkey before using the Apple app. Debug builds default to localhost on port 4381. Release reads only the JMHome bundle entry set through JM_HOME_ORIGIN at build time and ignores JM_ORIGIN. Use a fixed HTTPS origin without a trailing slash. Do not point a real device at a temporary test database.

The Apple shell opens the system browser for a fresh assertion using [ASWebAuthenticationSession](https://developer.apple.com/documentation/authenticationservices/aswebauthenticationsession). The first-party exchange uses the external browser pattern from [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) and the S256 method from [RFC 7636](https://www.rfc-editor.org/rfc/rfc7636). The app retains the verifier and ephemeral signing key in native memory for one attempt. The callback carries a code and state. A server nonce requires a signature from the bound key. The code expires in 60 seconds and cannot survive server restart. The resulting HttpOnly cookie lives in a nonpersistent WebView store.

In the browser open Options → Signed-in devices. Choose another session and confirm with a passkey. The next request from that session loses access. This does not erase a passkey or wipe a disconnected device. A new sign-in is still possible with an enrolled passkey.

Run the local preview and build the trial from the repository root on a Mac with Xcode. The trial uses synthetic accounts and a separate disposable home.

```sh
xcrun swiftc -D DEBUG src/apple/JustMaple/NativeExchange.swift src/apple/JustMaple/MacReviewAlerts.swift tests/NativeTrial.swift -o .local/native-trial
JM_NATIVE=1 tools/trial.sh
```

The test browser uses a virtual passkey. A pipe stands in for OS callback delivery. Swift redeems the code, rejects replay, loads the personal Space in macOS WebKit and checks that page JavaScript cannot read the cookie. After browser revocation the WebView reloads signed out. Test the actual system sheet, cancellation, HTTPS origin and callback on each signed platform before a pilot.

Run `JM_NATIVE=1 JM_NATIVE_PROVIDER=1 tools/trial.sh` to also check the model form in the same WebView. A disposable local provider stalls its catalog, rejects a key, then returns one model for a valid retry. The trial requires the timeout and rejection to become visible and the button to recover before it accepts the model list. It uses synthetic credentials and does not verify a real provider or physical iPhone Safari.

### Add or remove a passkey

In a browser, open Options → Signed-in devices. Give the spare a name you will recognize, choose Add passkey and verify the passkey for the current session. Within two minutes choose Create backup passkey and use a separate authenticator. Registering two credentials alone cannot prove that the authenticators are independently held. Test the spare in a separate session before relying on it.

To retire a lost key, sign in using the working passkey. Select Remove passkey beside the lost one and verify the current key again. The server removes the selected credential and its sessions together. A pending native exchange bound to the removed key can no longer finish. This does not delete the local copy in the device's password manager. The current session's key cannot be removed. No administrator or invitation link can recover a private account after all authenticators are lost.

The browser journey switches virtual authenticators, signs in using the spare and checks the old session from an isolated context. A separate policy test checks the outstanding native code case. Physical security keys and synchronization between devices require a pilot.

### Edit the same document from two accounts

Open a saved document in both accounts. Reading it stays private. Change a line in one window and check the other for the editor's name. The visible tab sends a signal every 15 seconds while it has unsaved changes. It sends no draft text. Saving, reverting or leaving clears the signal. If a tab disappears, its last signal expires after 45 seconds. Access changes take precedence over that timer.

Save in one window while the other still has a draft. In the other window, choose Compare. Keep my draft leaves the local text untouched. Use latest replaces it with the displayed revision. To combine edits, copy the changes you want into your draft, select the displayed revision as the base, then save separately. The server checks the base again. Unsaved document edits live in that tab and are lost if you close it.

Run `JM_EDITING=1 tools/trial.sh` to check reading, the heartbeat, two simultaneous edits, comparison and a manually combined revision. The test reopens the resulting document from the other account and checks its exact text. The server tests cover expiry, delayed signals, multiple tabs and access changes.

As with disconnected workers, presence only indicates recent contact. A saved revision is evidence of a change. Transient editor signals stay out of the durable activity log, agent context and Temporal history.

### Share a long Markdown document

In the intended Space, open Documents and choose New document. Check the Space under the title before saving. Fold document shows a short excerpt. Expand document brings back the whole source for editing. Only Save document writes a revision.

Run `JM_MARKDOWN=1 tools/trial.sh` to insert a long multiline string into the phone-sized editor and compare the text on desktop under a different account. The test covers headings, indented lists, trailing spaces, fenced code, Unicode and literal HTML containing an instruction. It checks document and job counts in every accessible Space. This exercises browser text insertion, not a physical phone's clipboard or rich-text conversion.

### Choose between two Spaces with the same name

Ask in personal chat for a document count or a review. If a name matches multiple accessible Spaces, choose the intended one by its icon, members, first document and short identifier. A matching old name can refer to a renamed Space. Choosing a destination for findings still requires separate approval to share them.

The choice belongs to this tab and session. After reloading, open Choose a Space on your personal stop. The request stays in the tab's pending queue until you choose or cancel it. If a candidate disappears, changes its name or loses access, check the audience before sending again. The server verifies the selection against the current matching Spaces and membership. An unresolved choice makes no command receipt, job or shared write.

Run `JM_CHOICE=1 tools/trial.sh` for a duplicate destination with real local inference, then a duplicate source with reload, keyboard selection and cancellation at phone width. The browser uses two independent virtual passkeys. This does not test continuing a pending choice on a different device.

### Replace a crashed local host

Run `bun test tests/app/host.test.ts`. The trial starts real Bun API processes in temporary directories. It opens one folder through two paths, checks that the second server cannot replace the live worker endpoint, then starts a separate home. It kills the first API, tests an occupied port and starts a replacement. The original queue survives.

One Bun API owns a data folder on a local disk. Leave host.lock.sqlite in place. The system releases the lock on process death. If another API holds the folder, stop that host cleanly before starting a replacement. This check does not supervise Temporal or the Node worker and does not make network filesystems safe for shared hosting.

### Recover local services

On macOS or Linux, run `tools/dev.sh` from the repository root. A local Python supervisor starts development Temporal, Bun and the Node worker. Wait for the launcher to report all three ready. Closing the browser does not shut down the host. Quit the launcher with Ctrl-C. Startup and crash details are in the data folder's temporal.log, api.log and worker.log. Keep those files private.

Each service has its own budget of three restarts in a minute. Exhausting it stops the local preview and names the failing service. The launcher never decides whether to retry a model request. An interrupted API can leave an uncertain provider call on hold for manual reconciliation. A worker replacement can reconnect to Temporal while the original API continues inference. Clean shutdown stops incoming HTTP requests, aborts active model streams and gives each child up to seven seconds to exit. A pipe per service lets its guard detect a killed launcher. This is development tooling for a single computer. It does not provide failover, detection of every live but hung service, or a production process manager.

Run `python3 tools/supervision-trial.py` with the preview dependencies, Chromium, local Ollama and the model described above. Set TEMPORAL_BIN if needed. The trial runs its own loopback ports and temporary data folder, starts two virtual passkey sessions, kills the worker during a model call, replaces Temporal and Bun before a follow-up, and checks the measured call count and saved work. It kills only its own launcher and verifies cleanup before reopening the same data folder. The local model is shared, so leave it available. Never point this drill at a real installation.

### Review an answer and decide whether to accept it

Open **Conclusions** or **Answer** beneath a result. Add a reason and choose **Needs changes** or **Looks right**. Notes in a personal conversation stay private. A shared conversation shows reviews to everyone with access, including future members. Editors and Owners may review. Only the requester with write access can accept or withdraw acceptance. Each action records the actor and time. A later decision preserves the previous entries.

Check a saved checklist separately. A successful write confirms the approved text reached that revision. A later edit leaves the earlier judgment attached to its original revision. A new generation starts with no judgments. Reviews alone never authorize sharing, trigger a correction or change the verification result.

With the local Temporal service running, build the client and run `JM_JUDGMENTS=1 tools/trial.sh`. The two-browser trial records a negative private review, accepts a different artifact, restarts Bun, changes the document and checks that the acceptance stays historical. It also exercises shared review, withdrawal and revocation. The deterministic case in `tests/app/judgments.test.ts` pairs a correct quotation with the opposite conclusion.

### Return after a shared edit

Run `JM_RETURN=1 tools/trial.sh` after building the web client with the local Temporal service and Ollama running. This is a separate ending to the two-browser journey. The owner prepares revision 2 and approves three items. Alex saves revision 3, sees the requester and the approved additions, and applies them while the owner's browser is closed. The test checks the entire revision 4, makes one later edit, kills the disposable API and opens a new owner page in the same signed-in browser context.

Ask “Where are we?” for the five most recently updated requests you made in this conversation. No provider call is required. Each response records the request IDs, generations and execution states at that time. The app resolves the visible requests again within the current conversation window and checks access to both Spaces. A request that leaves that window or loses authorization can disappear from the reply. An older response retains its execution state. Names, review decisions and the latest document head reflect current records.

The link to a verified checklist opens the exact revision, even after later edits. The server checks the operation, generation, author, requester, original verification record and stored content digest before offering the link. Use **Latest** to compare a historical copy with the current revision. Source quotes and other private context stay out of the editor's conflict panel.

### Ask privately about recent document changes

In a shared Space choose **Ask privately**. A Viewer already has a private composer. Ask “What changed?” The list uses the five latest saved document revisions in that Space, newest first, without calling a model. This covers document revisions only. Expand an entry to inspect the changed range, or open its exact revision. Each side of the preview is limited to 1,600 UTF-8 bytes. An ellipsis indicates truncation. If there were several edits, the range includes text between the first and last difference.

Choose **Follow up** below the list, check the Space allowance label, and ask “Expand the second result.” This uses that Space's configured model. It receives your question and the selected revision excerpt with attribution. It does not receive the other results, personal history or unrelated documents. The list preserves its original numbering after later edits. A missing revision cannot be replaced by a different item. Membership removal withdraws the Space results from personal chat.

Build the web client, then run `JM_CHANGES=1 tools/trial.sh` against disposable local data. The phone-sized guest has no personal provider. Check the four revisions, a private explanation of revision 3, the measured change in Space usage, and the absence of both answers after removal. The separate Viewer test in `tests/app/policy.test.ts` inspects the model input directly.

### Stop one request while others are running

In chat or Work, choose **Stop** beside your own request. The server checks the requester, conversation and attempt generation. Refresh before trying again if another device already changed the request. A queued request stops without dispatch. Stopping a pending conflict prevents the checklist save and reports that the approved text was already shared. A saved revision remains in history.

For an active local call, **Stop requested** means the app has fenced the result and will discard the answer. The current Ollama request can still consume tokens. The worker waits for its final receipt before releasing the slot because closing the HTTP connection alone gives no proof that generation ended. The normal 120-second call deadline still applies. A lost receipt or timeout keeps the endpoint on hold until the host operator checks it. No subsequent section can start for the stopped request.

Build the client and run `JM_STOP=1 tools/trial.sh` with local Temporal and Ollama. This separate ending uses the Editor's phone-sized browser to stop a queued question in chat and a running request from Work. It checks the other person's controls, the surviving answer, call order, measured usage, and the result after reload. Run `JM_LONG_REVIEW=1 bun tests/contention.ts` separately for the longer restart and fairness trial. Both need their own disposable stores.

### Continue a shared review after a model change (J17)

An editor asks for a review. The owner changes the local model during the second call. Both people should still see one request and one answer. The owner can distinguish total measured tokens under Models from the checked sections under Why. The earlier call can finish and charge usage without contributing a stale result.

This applies the Paper Aero lesson of keeping context across model changes and the Pi Roam lesson of replaceable execution. SQLite retains verified ranges and source revisions. Temporal carries the job ID and generation. Before resuming, the server checks access, source versions, previous quotations and allowance again. Another member’s private request requires their own retry. A pending transfer requires fresh approval. Changing a model cannot replay an approved save.

After building the app, run `JM_SWITCH=1 tools/trial.sh` with the local Temporal service, Chromium and Ollama available. The disposable host preloads a scripted first model to hold a reply until after the switch. Muse handles the remaining section. This exercises a single local endpoint with two bindings. It does not test migration to another host or paid provider.

### Keep working when a Space runs out of allowance (J18, F09, F10)

Owners can set a USD limit in Models alongside the token limit. Local processing stays unpriced until the owner enters rates. These are user-provided estimates for local usage. No payment account is connected. The supported rate card covers whole USD per million input and output tokens and a fixed amount per request, with costs stored in millionths of a dollar. Other billing categories and external statement import remain unsupported.

Each dispatch reserves both limits in one SQLite transaction, using the serialized payload size plus a framing allowance and the configured output ceiling. The job stops before dispatch if either limit fails. A different model needs its own confirmed rates. A missing receipt holds the reservation until the worker posts an estimate after 15 minutes. Late receipts use the original rates and UTC day. A correction appends the difference, preserving prior entries. The owner can inspect up to 20 calls and enter evidence for an adjustment. The separate recovery journal excludes the free-text reason and evidence.

Run `JM_SPENDING=1 tools/trial.sh` after building, with Ollama, Chromium and Temporal available. Two virtual passkeys exercise the owner and editor experiences. Two live local answers use a simulated tariff. A third scripted answer omits usage, and the disposable host advances its clock to exercise the Temporal settlement and correction. The app tests also drop a response across UTC midnight, replay the receipt and race independent SQLite writers.

### Count words without sending a document to a model

From your own conversation, ask “How many words are in Acceptance checklist in Notebooks?” From Notebooks, ask “Count the words in Acceptance checklist.” With only one document, “How many words in Notebooks?” works too. The answer identifies the Space, title, revision and count. A private read stays private. A question posted to the shared conversation has a shared answer. Viewers can use the private path.

The count covers stored source text, including text in Markdown. A word is a run of Unicode letters or numbers, including attached marks and internal straight or curly apostrophes. Hyphens split words. This is a reproducible source metric with no dictionary segmentation for languages written without spaces. Use a unique title. Ambiguous or unrecognized targets need clarification. Quotation marks delimit reference text in the chat parser, so omit them around titles.

The server registers built-in reads in `src/server/reads/index.ts`. A read receives the authorized Space, name, alias and clause. It returns a numeric result with optional document and revision. A verifier reads the current records again and renders the answer only on agreement. Word count uses a regular expression and a separate character scanner. The receipt shares the message transaction. Removing membership invalidates the personal answer and its receipt even after a fresh invitation. The time budget rejects late results at the verification boundary. It cannot preempt synchronous code. Only trusted built-ins may register.

Run `JM_WORDS=1 tools/trial.sh` after building with local Chromium, Ollama and Temporal available. Add `JM_READ_TIMING=1` to sample 100 warm shared sends. This measures click to command acknowledgment and DOM observation in two browser contexts. It is a localhost rehearsal on a small fixture, separate from the pilot LAN, assistive technology and physical device checks.

### See another person's work without refreshing

The foreground client opens same-origin `GET /events` after a signed-in snapshot. The stream carries opaque cursor IDs and four signals only. A change asks the client to refresh, a reset requires a full snapshot, a heartbeat confirms connectivity and revocation closes the stream. An event contains no names, message bodies, sequence numbers or document IDs. The server checks session validity and current membership before emitting an update. Presence changes are transient.

`POST /state` accepts the cursor from the client's last applied snapshot. Cursors are server-side handles bound to the person, session, event high-water mark and grants. They last up to five minutes in a bounded process-local cache. A missing, expired or mismatched handle returns a complete authorized replacement. A partial response includes affected Spaces and personal status. Private changes also refresh owned Spaces for claims and usage. The client merges only against the corresponding base. It replaces everything on reconnect and discards late replies. A stream interruption falls back to a fresh snapshot. An idle client refreshes after 20 seconds as a safeguard. Deploy proxies with response buffering disabled for this route.

Run `JM_POPULATED=1 JM_WORDS=1 JM_READ_TIMING=1 tools/trial.sh` with the local test prerequisites. The disposable home contains 20 Spaces, 10,000 synthetic messages, 1,000 document revisions and an extra Viewer grant. The owner belongs to 20 Spaces and the editor to 19. Two browser profiles measure idle snapshot traffic, then 100 consecutive shared answers. The four-second idle observation excludes stream framing and periodic safety refreshes. Timings measure localhost HTTP completion and DOM observation, not a physical LAN or actual display paint. Run `JM_EDITING=1 JM_OFFLINE=1 tools/trial.sh` separately for live model work, restart, presence and removal during reconnect.

## Archive during approval

In People, Archive keeps history readable and invalidates pending work and invitation links. Restore is a separate Owner decision. A second Archive request cannot restore a Space. A delayed Restore from another archive cycle cannot reopen it either. Both commands need the current Space version. After an archive, clients missing the version must refresh before writing. Even an unchanged document can no longer accept a delayed save from before the archive.

Run `JM_TRANSFER=1 JM_ARCHIVE=1 tools/trial.sh` against disposable data with local Muse. The two browsers transfer ownership in both directions with fresh passkeys, then archive Notebooks while a review is waiting for permission to share. Check that the Editor can still read the document and cannot write or restore. The Owner restores, the trial kills and restarts the API, and both the old approval and pre-archive save must fail. Only a fresh save may change the preserved edit. This exercises the server and browser paths with virtual authenticators. It does not certify physical-device recovery.

## Lost Owner drill

Ownership recovery is opt-in per shared Space. An Owner with two registered passkeys can open People → Owner recovery and nominate one current Editor. Keep the second passkey on a separate authenticator. The app counts credentials and cannot prove physical separation. The Editor must accept. Both steps, withdrawal, veto and the final takeover require a fresh passkey. Record the Space ID offline before losing access.

Only drill on disposable homes. Stop the supervisor and API first. Use the installation’s exact JM_DATA and JM_ORIGIN and its JM_RECOVERY_JOURNAL if configured. Run `bun tools/declare-loss.ts SPACE_ID` and provide the member-visible reason on standard input followed by EOF. Never include credentials or private details. The command checks the host lock and authority journal. It takes no recipient argument and displays only the case ID. Restart the same home. Members see the case in the Spaces graph and People.

Declaring loss freezes the Space, disconnects its model, invalidates links and stops pending work. Without prior consent there is no takeover. With consent, the named Editor waits 72 hours, opens People, checks the window and verifies a passkey within the next 24 hours. This claim window is a pilot default. An expired or invalidated case stays read-only. A returning Owner can veto and explicitly restore. A successful claim removes the lost Owner from that Space and records both IDs and the case in the transfer ledger. Personal accounts remain separate. The successor must reconnect a model. Restoring a database clears nominations and disables any open claim. The host and its clock must be trusted.

`JM_LOSS=1 tools/trial.sh` runs the two-browser drill against disposable data. It stops the API, declares loss with and without a successor, verifies notice and veto, shifts only the fixture timestamps by 73 hours and checks takeover, preserved shared content, former Owner removal, private isolation and replay refusal. Virtual passkeys and simulated time do not establish real device behavior or real elapsed notification delivery.

## Explain a shared checklist

Open **Why?** on the saved review in the requester's private conversation, on the receiving Space's new checklist message, or in the saved document revision. The private view identifies the source and destination and shows recorded model usage. The receiving view shows who approved the shared items, who saved them, the approved count and the revision that was preserved. The check verifies the saved text. Assessing the recommendations is a separate decision.

The server compares the stored receipt to the independent checklist check and hashes the historical revision again. A changed body fails verification. The receiving browser gets an independent edit reference during a conflict. Refresh any open conflict after updating from an older build. Older messages have no reliable revision link, so use document history for those transfers.

For verified checklist transfers, `GET /work/{id}/why` requires the requester and current membership of both Spaces. `GET /messages/{id}/why` uses the audience of the message. The receiving Space gets only the destination explanation, even for a person who can see both sides. No model call is needed. A removed member cannot retrieve the explanation.

Run `JM_OFFLINE=1 tools/trial.sh` on a disposable home with local Muse. The trial checks both screens, the destination response fields, rejection of a request for the private job, and loss of access after removal.

## Viewer access during active work

In Models, the Owner can set 0–20 private model reads per Viewer per UTC day. The default is 20. A read also needs enough Space budget. A follow-up that calls the model spends a read. Search and opening a document stay available. Leaving and rejoining cannot reset the counter.

This applies two earlier lessons. Paper Aero showed why a model answer alone cannot establish success. A late Editor answer must still match the active generation before it can enter shared history. Pi Roam informed the separation between execution and durable state. SQLite records one debit per accepted provider attempt alongside the Space reservation. Retrying a rejected reservation consumes no read. Temporal can redeliver work without issuing a fresh grant.

Run `JM_VIEWER=1 tools/trial.sh` against local Muse. The disposable host delays delivery of the first real response while the Owner changes the other member’s role. The phone-sized browser then asks privately, reaches the limit, searches, opens the read-only document, leaves and rejoins with the same passkey. The trial checks shared history, private results, the old write and the remaining quota. This is automated coverage with two browser contexts. It does not measure two people using physical devices.

## A month of private recall

Run `JM_MONTH=1 tools/trial.sh` on a disposable host with local Muse. The fixture spreads 10,000 messages over 30 dates across 20 Spaces with 1,000 revisions. An invitee has one membership. A second browser signs the same person in with a simulated synced passkey. The fixture records synthetic provider requests under the private trial directory. Keep that directory out of source control.

The first review uses fixed findings so “second” has an independent expected answer. The owner changes the document, renames the Space and switches to Muse. The other session asks for the second quote. Check its revision label and Why record as well as the actual provider input. The remaining questions use live local inference. A personal question before model setup must never borrow the Space provider.

Search uses complete current or former Space names as alternatives inside the authorized Space. A matched message can explain a rename to the model using only former names already present in the request or that excerpt. A direct follow-up uses the anchored result alone. Dates in Memory refer to the indexed message, decision version or revision. Search is private. Saving a Space decision is shared.

Correcting or forgetting a decision clears stale search results. Check that the other browser stays in Memory, a derived answer disappears after forgetting, new requests exclude the erased value, and both sessions lose the result after removal. A subsequent personal call must contain no protected excerpt. The trial checks synthetic browser profiles and one live model with a scripted first binding. Physical device sync, two live models, backup restoration and the human pilot require separate evidence.

## Permanent removal in the browser

Use **Message options → Remove message** on a message you wrote. Space Owners also have this action on shared messages and **Remove revision** on the open document version. Use a browser for the fresh passkey prompt. These controls are hidden in the native shell. Check the impact before verifying, especially when removing an old version.

The preview counts affected messages, decision versions and revisions. Only an Owner can include independent identical copies in that Space. If any are present you must explicitly include them or cancel. Longer independent passages containing the same text stay intact and the preview warns about them. Review them separately. There is no automatic redaction of paraphrases, exports or transfers into other Spaces.

The server binds the passkey challenge to the actor, session, target, Space epoch and planned impact for two minutes. It checks them again during the write. A deleted head stays empty until someone saves a new revision. The journal retains IDs and versions to reapply removals before a restored home opens. Old snapshots lacking the removal trigger cannot be activated through replay of a later erasure. Keep the current authority journal and seal separately from backups. This is application-level removal. Older backup files, SQLite storage pages, prior audit records and providers can retain data.

Run the disposable drill with `JM_PURGE=1 python3 tools/recovery-trial.py`. It uses a separate Temporal instance, Bun, local Ollama and two virtual passkeys. It backs up a home containing both test markers, verifies two permanent removals and a rejected replay, stops the host, and stages that old backup with the later authority journal. It checks both SQL dumps before activation, requires new sign-ins and verifies search, chat, the new answer’s sources and a fresh revision. An independent Bun test releases a delayed answer after removal and inspects the next outgoing request.

## Find the decision that needs me

Run `npm run build` and then `JM_GRAPH=1 tools/trial.sh` with the same
Chromium and Temporal setup. The disposable fixture creates 0, 4, 20 and
100 neighbouring Spaces in sequence. Check the personal composer, keyboard
return path, announcement order and overflow at five widths, both themes and
two text sizes. The last Space has twelve invitations. The earliest expiry
must open the same person from Work and from a filtered list. Revoking one
request must remove exactly one decision.

The client derives attention from authorized records. The model cannot
light a branch by saying an action is pending. The server keeps unresolved
requests alongside the recent history window. A resolved request ages out
normally. This carries forward Paper Aero's verified status and the Pi Roam
separation between the durable record and the client showing it.

The browser checks use a virtual passkey and an accessibility snapshot.
Physical VoiceOver, real collaborators and latency on a remote host need
separate checks.

## Return after a missed review deadline

After the web build, run `JM_RENEW=1 tools/trial.sh` with local Muse.
Select an item and let the disposable fixture advance only the deadline.
The original job timestamp stays unchanged. The worker closes the decision
and the approval controls disappear. The trial restarts Bun and edits the
source before choosing Review again from the personal Space.

Check that every new citation names revision 2, all boxes start empty, and
the previous generation gets HTTP 409. Keep private must leave the Editor's
revision intact. Source access, model and audience changes require a new
request. A notification is never an authorization. This trial covers
the no-notification path and does not measure external delivery.

## Receive a review alert while away

On an HTTPS home, open Options → Signed-in devices → Review alerts. Turn on
alerts and accept the browser prompt. Each session opts in independently.
Local HTTP development has push disabled unless the operator supplies
`JM_PUSH_CONTACT`, a public HTTPS URL or mailto contact for the push service.
HTTPS defaults to the home origin. Relays can see the contact and timing.
The VAPID key pair stays in the private data directory in web-push.json.
Keep it with the home and out of logs and version control. The database
contains private browser subscriptions and belongs in protected storage.

The server accepts the configured Google, Mozilla and Apple endpoint forms
only. It sends an encrypted random receipt on creation and once in the final
hour. The receipt cannot authorize a command. A service worker checks the
signed-in device and current permissions before asking the browser to display
“Just Maple needs your attention”. Clicking opens Work from a fresh server
read. Review details stay inside the app. A delivery with an uncertain
outcome is not automatically repeated. Work remains authoritative.

Run `npm run build` then `JM_PUSH=1 tools/trial.sh` with full Chrome installed
and CHROME_BIN unset. The test uses local Muse, two disposable browser
contexts, a simulated permission denial and a test subscription. A temporary
transport checks encrypted request construction without contacting a relay.
Chrome receives the test receipt through its debugging protocol. The test
checks the service worker's notification API call, a simulated click, current
access, stale receipt rejection and opt-out. It cannot establish lock-screen
presentation, delivery through a live push service or native Mac delivery.

## Return from a Mac review notification

In the signed Mac preview, use Options → Signed-in devices → Mac review
alerts. Confirm for this window and allow macOS notifications. Use the same
control to turn them off. The nonpersistent WebView owns the session. While
the window remains signed in and the Mac is awake, it checks every 15
seconds, including in the background. Quitting or closing the window ends
delivery. This channel does not use APNs or store a login outside WebKit.

A notice reads “Just Maple needs your attention”. Only a random receipt
identifies the notice to macOS. Opening it rechecks both Spaces and the
current session, then refreshes Work. An open document stays in place to
protect unsaved edits. The server reserves one alert per review and one
during its final hour. Missing an alert never approves anything.

Build the Angular app and compile the native trial above. Run
`JM_MAC_ALERTS=1 tools/trial.sh` with local Muse. The trial starts a real
review, signs in an isolated WKWebView via the virtual passkey handoff,
captures its settings screen and exercises denial, opt-in, duplicate polls,
return to Work, remote sign-out and a stale click. The Swift test constructs
the actual notification request but substitutes the OS permission and
delivery calls. Check the banner and a physical click separately on a signed
Mac. The release iPhone Simulator smoke test checks only the pinned home.

## Correct a review before sharing

In your own conversation, choose **Correct review** on a queued, running or waiting review. Keep the documents you need and choose a destination or keep the result private. The source Owner can propose a destination where they can edit. Rechecking discards the previous preview and its selections. Sharing always needs a fresh decision. To add documents, change the source or revisit accepted work, start a new review.

The server advances the generation inside the same transaction as the scope change. A call already sent to Ollama can finish and still counts toward usage. Its answer cannot publish. Renewing an expired preview keeps the narrowed document list.

Run `JM_CORRECT=1 tools/trial.sh` after building. The disposable host holds a real Muse response across the correction. Two browser accounts check that nothing changes before approval and that the Editor can read the newly approved finding. This covers the explicit control.

### Narrow a review from personal chat

Try “Actually only review the first document” or “Just check the last file”. Document positions follow the review’s original input order. The server offers up to six eligible personal reviews with at least two documents. Check the source, document revision, audience and original instruction before choosing a row. Nothing runs until you choose. With more matches, use **Correct review** on the specific result. Other kinds of changes, including a new destination, still use that control.

An outstanding choice appears on the Spaces graph. Its links are checked against current access and the original generation each time the conversation loads. A stale choice cannot dispatch a replacement. Choosing a row returns focus to the original review. Dismissing leaves the reviews alone.

Run `JM_CORRECT=1 JM_NARROW=1 tools/trial.sh` with local Muse. The trial holds a response, queues another review, asks in chat, reloads, reopens the graph decision and chooses by keyboard at phone width. It checks the two generations before explicitly stopping the other review, then verifies the fresh share as the Editor.

## Upgrade with a review still running

Before polling or dispatching, the worker asks Temporal for running executions on this home’s queue. It replays each exact workflow and run ID with the candidate code and no registered activities. An incompatible command, visibility failure or unreadable history prevents startup. The user’s work stays on the existing queue. Allow visibility to settle after stopping the old worker. The list is a snapshot, so run only one version at a time. Startup time grows with the number and length of active histories.

For an upgrade, stop new requests and stop the old worker before cutover. Keep the previous release available. If the check fails, inspect Temporal availability first. For incompatible history, restore the compatible worker with the same home and queue, let the active runs finish and verify their results before retrying the upgrade. Never clear the queue or rewrite stored history to get past the check. Separately check database compatibility before rolling back any server migration.

Run `npm run test:replay` offline. CI replays four synthetic histories. A warning for the deliberately incompatible pre-timer workflow is expected. The live drill uses `node tests/temporal/upgrade.mjs` with the development Temporal instance on loopback port 17233. It creates an isolated queue and uses recording activities in place of inference and billing.

The drill starts a request with the single-call implementation from 05f814a, then runs the deferred implementation from 6619df3 until a retry timer is recorded. It shuts down the old worker, demonstrates rejection of the single-call rollback, checks the candidate and resumes the same run. It checks the exact activity arguments and counts, including a separate usage settlement. Generated histories stay in `.local/upgrade`. Keep historical samples in `tests/temporal/histories` when adding new workflow versions. Review every payload and worker identity before committing new synthetic samples. Never copy production histories into the repository.

## Check refused actions on the host

Use `JM_DENIAL=1 tools/trial.sh` after building. Two isolated browsers enroll with virtual passkeys. An Editor saves a document, tries to grant themselves ownership and becomes a Viewer. The trial sends direct mutation requests, including an attempt to set the already selected model. It then repeats a write with stale and removed access. It compares application records before and after the denials and checks redaction independently in SQLite.

Only authenticated application requests that reach the access checks and return 403, 404 or 409 enter the local `denial_audit` table. A 409 can mean a stale revision or a reused command. A 404 can mean absent or hidden work. Space-choice prompts, authentication ceremonies, unauthenticated failures and internal worker calls are excluded. Use the following on the host with `JM_DATA` pointing to the active home to see counts.

```sh
sqlite3 -readonly "$JM_DATA/app.sqlite" \
  'SELECT operation,status,count(*) FROM denial_audit GROUP BY operation,status ORDER BY operation,status'
```

The host stores a time, sequence, HTTP status, allowlisted operation and installation-specific tags for actor, supplied scope and command ID when present. The scope describes the request and may differ from the affected resource. Tags allow correlation within the home. Anyone holding the database could match known IDs using the local key, so protect it and its backups. No request bodies, arbitrary labels, session keys or error text are copied. Retries receive distinct rows with the same command tag.

These diagnostics live outside the client event stream and recovery journal. They are recorded after the rejected transaction rolls back. If recording fails the request remains denied and a generic host error is emitted. Retention is capped at 10,000 entries. The host prunes entries aged 90 days at startup and hourly. Offline copies and backups have separate lifetimes.

### Recover a shared answer when delivery breaks

Run the disposable browser trial with a local model and Temporal as above.
Choose one JM_CRASH value per run. The launcher only kills its own child
processes. The fault hook runs in the trial worker only.

| JM_CRASH | Interruption |
|---|---|
| api-queued | Kill Bun after reading the committed queue entry and discard the dispatch before starting a workflow. |
| api-started | Drop the successful Temporal start acknowledgment and kill Bun. Hold execution until the API returns. |
| worker-before | Kill Node before sending the activity to Bun. |
| worker-after | Kill Node after Bun responds and before the activity reports completion. |

For the four chat cases, an Editor asks in the shared Space. After recovery the Owner and Editor
each reload, reopen that Space and see the answer exactly once. The test
also requires a single request record, a single completed Temporal workflow
across generations and one metered model call. Allow time for a missed
heartbeat and redelivery.

For document saves use JM_CRASH=save-before or JM_CRASH=save-after.
Bun commits the revision synchronously, so the trial kills Bun before the
Editor command arrives or after it commits, withholding the response.
The browser test resends the same command twice after restart. Both users
must see revision 2 and SQLite must contain just one new revision and one
command receipt. These tests do not simulate disk failure during a write
or interrupt a model request whose outcome is unknown.

### Lose access during a private follow-up

Run JM_REFERENCE=1 tools/trial.sh with local Muse and Temporal. An Editor
opens a private change list, asks about a specific revision and starts
another draft. The Owner removes the Editor while the result is visible.

The trial checks live sync, reload and readmission with the same passkey.
The personal conversation must lose the preview and follow-up controls.
Both the original commands and newly keyed follow-ups must be refused,
including a request carrying only the old result ID. The authorized retry
before removal must still return the same job. Expect two jobs total
(the change list and the explanation) and exactly one metered model call.

## Owned model connections

Each person can connect an OpenAI-compatible provider from Models in their private Space. Enter its
base URL and an API key. The server tests `/models` before saving the binding.
Only HTTPS and loopback HTTP are accepted. The key is encrypted in SQLite with
an installation key in `JM_DATA/provider.key` (mode 0600). Back up this key
separately from the database and restore it with the same home before opening
provider-backed work. Losing it makes those connections unavailable. Do not
copy it into browser storage, logs, screenshots or a model prompt.

A connection belongs to the person who entered it. They may share it with any Space where they are a member without entering the key again. Sharing never exposes the key to another member. The Space shows who supplies the connection. The connection owner can stop sharing, and losing membership revokes the share. Replacing or removing a connection clears the affected selected model and blocks affected work. The connection owner sets a daily token limit and selects a model explicitly for each Space using it. A model outage does not prevent reading or editing documents. Token usage is recorded for the Space and the credential owner. Remote provider prices remain unknown until the credential owner configures the rate card and allowance. A paid request may incur a charge at the provider even if the response is interrupted.

Run `JM_PROVIDER=1 tools/trial.sh` with a disposable local home. The two-person
browser trial uses an isolated OpenAI-compatible fixture, verifies the bearer
header, model response, sealed key, absence from both snapshots and disconnection. `node tests/provider-share-journey.mjs` uses a disposable account and model fixture to connect once, share into two Spaces and select each model without another key entry.
