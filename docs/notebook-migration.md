# Document to Notebook migration

The current Just Maple Document editor is a plain-text textarea. Its lines,
including Markdown-looking characters, are copied literally into a ProseMirror
paragraph with hard breaks. No HTML is interpreted. Each original revision
becomes an attributed notebook revision with the same version and timestamp.
The source document, revision bodies and IDs remain in the original tables.

A Space owner sees how many Documents are ready on the Notebooks screen and
chooses **Import documents**. The operation is idempotent. It records a source
fingerprint and a link for each copied revision. If a source later gains only
new revisions, the owner can explicitly update its Notebook copy. Before
that update, every earlier source revision is compared with its recorded hash,
actor and saved copy. An erased revision stays erased. Missing or altered
earlier revisions and oversized new content are reported for review; they are
never silently replaced. The original Documents screen remains the rollback
view.

Imported pages are read-only during this stage. This prevents a new edit from
creating an untracked derivative of source content. Purging an original
revision erases the matching notebook tree and search entry. The server also
upgrades local notebook databases created before that erasure link existed.

The cutover gate remains open. Before removing the Documents screen, the
product must support page edit provenance through purge, resolve non-append
source changes, verify attachments and old ink when present, and pass
backup recovery and a two-person Mac/phone journey on notebook pages. The
current migration copies text histories; it does not claim those later checks.

The multiplayer editor uses Japanese Maple's Transit pen, highlighter and
eraser controls. A highlighter stroke crossing words creates a text ink mark;
the translucent mark follows those words as lines reflow and survives a saved
revision and reload. Erasing a text mark is undoable, redoable and saved.
Strokes away from text stay on the canvas. Canvas eraser hits use the shared
Rust ink rules and save tombstones, so a second member's merge cannot restore
erased ink. The most recent eraser stroke undoes and redoes text and canvas
changes together; another edit clears that transient shortcut history. The
browser journey checks text reflow, text mark persistence, eraser undo and
redo, save, merge, phone visibility and historical read-only mode. This does
not yet provide Japanese Maple's recording, attachments, or a
hosted two-person Mac and phone journey. Those remain cutover gates.

A member can ask or review one saved Notebook page from chat. A review pins the
page revision, checks the current read grant before and after inference, and
accepts findings only when their quoted text occurs in that revision. Invalid
quotes retry once and then leave the job blocked. An explicit **Review Notebook
pages** request reviews the Space's saved pages together, up to 16. It pins
their revisions and stops if a page changes, access is revoked, or the set of
pages changes. It does not include legacy Documents. General Space reviews
still use Documents until the full resource cutover passes the gates above.

An explicit request to put findings into a **Notebook page** in another Space
uses the same owner approval as Document transfers. The destination receives
only selected items after approval. They are appended to an Acceptance
checklist page in a Review findings notebook, creating that notebook and page
only when needed. A concurrent page edit remains intact. The saved JSON,
author, operation and selected item digests are checked before a verified
receipt appears. Recipients can inspect that receipt on the page and in chat.
Revoked grants, changed audiences and altered saved content block or invalidate
the transfer. Existing Document transfers remain available during cutover.

On a Mac with Ollama, `bun tests/macos/notebook-review-trial.mjs` exercises that
page review with the first installed model and a disposable, synthetic Space.
Set `JM_TEST_MODEL` to choose another installed model. This is a local model
trial, not evidence for the hosted two-person release gate.
