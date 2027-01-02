# Notebook page · Transit visual check

The Japanese Maple full-screen editor is the visual reference. Its page rules come from `src/web/projects/maple-server/src/lib/notes/cards/_page-surface.scss` in the Japanese Maple source, and its floating controls from `memo-editor-chrome.scss`. The local reference renders at `_Airport/boarding/build/{phone,desktop}/memo-fullscreen.png` were inspected at the same phone and desktop sizes. Japanese Maple already uses Transit; this change uses Just Maple's Transit token palette and keeps the multiplayer page behavior.

The editor now lays the ruled paper across the whole window, with an 800 px text column, 20 px phone gutter, title at the first rule, body on the 26 px rhythm, circular top controls, a floating footer toolbar, and a separate page-question action when the page is saved. The saved/unsaved label and explicit Save remain because this multiplayer editor has versioned revisions. The title remains announced as “Write: …” to assistive technology, while its visible text follows the Japanese Maple page.

Rendered browser evidence, viewed at full size:

| Theme | Phone, 393 × 852 | Desktop, 1280 × 800 |
| --- | --- | --- |
| Dark | [phone](notebook-transit-dark-phone.png) | [desktop](notebook-transit-dark-desktop.png) |
| Light | [phone](notebook-transit-light-phone.png) | [desktop](notebook-transit-light-desktop.png) |

`npm run build` passed. The two-member Notebook journey passed in both themes and still exercises writing, ink, saved revisions, legacy document transfer, and membership changes. It now also checks that a short page keeps its title in view while editing on a phone. `bun test tests/app` passed 218 tests. The screenshots establish the layout in Chromium; they do not establish pixel parity for every Japanese Maple editor feature or physical iPhone WebView acceptance.
