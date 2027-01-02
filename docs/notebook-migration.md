# Document to Notebook migration

The current Just Maple Document editor is a plain-text textarea. Its lines,
including Markdown-looking characters, are copied literally into a ProseMirror
paragraph with hard breaks. No HTML is interpreted. Each original revision
becomes an attributed notebook revision with the same version and timestamp.
The source document, revision bodies and IDs remain in the original tables.

A Space owner sees how many Documents are ready on the Notebooks screen and
chooses **Import documents**. The operation is idempotent. It records a source
fingerprint and a link for each copied revision. Documents with missing or
purged revisions, oversized content, or a source changed after an earlier
import are reported for review; they are never silently replaced. The
original Documents screen remains the rollback view.

Imported pages are read-only during this stage. This prevents a new edit from
creating an untracked derivative of source content. Purging an original
revision erases the matching notebook tree and search entry. The server also
upgrades local notebook databases created before that erasure link existed.

The cutover gate remains open. Before removing the Documents screen, the
product must support page edit provenance through purge, reconcile Documents
changed after import, verify attachments and old ink when present, and pass
backup recovery and a two-person Mac/phone journey on notebook pages. The
current migration copies text histories; it does not claim those later checks.

The multiplayer editor now offers Japanese Maple's Transit pen, highlighter
and eraser controls. A highlighter is saved as a translucent canvas stroke;
eraser hits use the shared Rust ink rules and save tombstones, so a second
member's merge cannot restore erased ink. The two-member browser journey
checks save, merge, phone visibility and historical read-only mode in both
themes. The highlighter's path is still fixed to canvas coordinates. Japanese
Maple also anchors marks to words as text wraps, so that behavior, recording,
attachments and the hosted device journey remain before the cutover.

A member can ask or review one saved Notebook page from chat. A review pins the
page revision, checks the current read grant before and after inference, and
accepts findings only when their quoted text occurs in that revision. Invalid
quotes retry once and then leave the job blocked. General Space reviews still
use Documents until the full resource cutover passes the gates above.

On a Mac with Ollama, `bun tests/macos/notebook-review-trial.mjs` exercises that
page review with the first installed model and a disposable, synthetic Space.
Set `JM_TEST_MODEL` to choose another installed model. This is a local model
trial, not evidence for the hosted two-person release gate.
