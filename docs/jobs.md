# Multiplayer jobs

This is a loopback engineering preview. Only use disposable data. The real two-person pilot has not happened.

## What to try

1. Start a disposable home. Create an owner passkey, then verify it. Make two Spaces and bind the local model to the source in Models.
2. In Maple, save requirements as a Markdown document. In Notebooks, create a document titled “Acceptance checklist”. Share an Editor link from People. Use a separate browser profile on the same host to claim it. Compare the displayed account ID out of band before confirming the claimant.
3. From the private home, ask “How many documents are in Maple? Review the Maple requirements and put the missing tests in Notebooks.” Ask “Where are we?” before the review finishes.
4. Have the Editor change the checklist. Select only some findings and inspect the audience before sharing. Resolve the conflict in Notebooks. Confirm that the two edits coexist and only the selected text crossed the boundary.
5. Reload each browser, inspect the latest revision, then remove the Editor. Their open document must close. A removed person cannot read the document through the API.

## Repeatable trial

Run tools/trial.sh with the development Temporal service running on port 17233 and local Ollama serving a model. The default model is muse-glimmer-1.5:30b-nvfp4. Set JM_MODEL for another installed model that supports JSON output. Set CHROME_BIN to a Chromium executable if Chrome is unavailable. The trial creates an isolated test database, temporary worker and virtual passkeys in two Chromium contexts. It deliberately kills only its own disposable Bun process. There is no backup or reset of a real account.

The test records screenshots under .local/evidence and exits nonzero if an assertion fails. The test input uses synthetic records. Do not commit screenshots from real user accounts.

| Job | Evidence expected |
|---|---|
| Join | Independent passkey assertions, role-bound claim and owner confirmation |
| Continue talking | Count appears while the request is open and status resolves from records |
| Select findings | A real model returns distinct items citing exact text. No forced success on malformed data |
| Collaborate | Conflict surfaces. A separate Editor preserves revision 2 and appends one approved item to revision 3 |
| Recover | The API process dies after the save. The same browser session can reopen revision 3 after restart |
| Remove | Editor loses the Space in both UI and state response |

## Conversation continuity

A private follow-up has a separate composer draft from a public message in the same Space. The tab stores an unacknowledged chat send in session storage with its actor, client key and audience version. After a dropped response or reload the tab retries the same key. Replies from another account cannot drain that queue. Closing the tab before delivery may lose the pending send. An explicit “Remember that …” stores a personal note and a source ID. Forget removes the active note and excludes that source from routine inference history. This does not erase the original message or already delivered downstream answers.

## Decisions from earlier harnesses

Paper Aero’s quick-answer path could consume a longer request. The count fast path here requires full input coverage. The review path retains the count as a separate observation. Its verifier reads the persisted revision and checks the base, unchanged text and chosen findings. Source quotes attest to presence only. They cannot establish that the recommendation is correct.

The Pi Roam review highlighted replaceable execution, replay safety and attention at the point of decision. Temporal receives opaque IDs, SQLite owns the facts and the worker does not own a user session. A duplicate activity cannot claim a running job. Unknown model dispatches block rather than spending again automatically. In this slice a local write and its receipt share a transaction. A new integration would need an explicit recovery contract. There is no second workflow runtime.

## Remaining gates

The current local client refreshes scoped snapshots. It lacks cursor-based event delivery, cross-device or tab-close draft recovery, general multi-step planning, a complete memory graph, passkey management and native system-browser handoff. Only the local Ollama adapter is connected. Do not assume fair scheduling, production quotas, encrypted operator storage, failover, restore, push delivery, ownership succession or full history deletion. The Apple container is a build target. Browser sign-in is the tested path. Never expose this development server or Temporal to the internet.
