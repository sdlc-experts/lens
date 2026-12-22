---
id: "D-057"
title: "Markdown renders what GitHub renders: diagrams, math, code colours, alerts, footnotes"
status: "Decided"
status_note: null
date: "2026-12-22"
stage: null
supersedes: []
superseded_by: []
tags: ["ui", "security", "markdown"]
---

# D-057 — Markdown renders what GitHub renders · Decided

Noam asked for Mermaid charts "and other common md stuff". A Mermaid block showed as code, so a doc read in Lens looked worse than on GitHub. Asked which features to support, Noam chose all of them: "All of it".

- **Rendered while parsing** (`apps/web/src/app/core/markdown.ts`, plain HTML that Angular's sanitizer keeps):
  - **Alerts.** `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` and `[!CAUTION]` become the design system's `.callout`.
  - **Footnotes**, with `marked-footnote`.
  - **Task lists.** A tick or an empty box. Angular's sanitizer drops `<input>`, so these never showed before.
  - **Heading links.** Each heading gets a `#` link. Angular's sanitizer drops `id`, so a jump target carries a `to-<slug>` class instead, and the click handler scrolls to it. Footnotes use the same targets.
  - **`<details>` and `<summary>`.** These are the only raw HTML tags let through, with no attributes except `open`. All other raw HTML is still shown as text ([D-017](D-017-decision-text-is-untrusted-prompt-injection-defences.md)).
- **Drawn after the HTML is on the page** (`markdown-enhance.ts`, through the `appMarkdown` directive, which still runs Angular's sanitizer first). Each library loads only when a document needs it, so the first page load stays the same size:
  - **Mermaid** (`mermaid` fences) with `securityLevel: 'strict'`, which cleans the SVG with DOMPurify and turns off click handlers. Its colours and font are read from the design tokens at run time, so nothing is hardcoded. A diagram Mermaid can't parse stays as code, with a note.
  - **Math** with KaTeX: `$…$`, `$$…$$` and `math` fences. `trust` is off, so `\href` and similar commands can't make links. KaTeX's own stylesheet and math fonts load only with it.
  - **Code colours** with highlight.js, using its common languages.
- **Without JavaScript, or if a library fails to load**, diagrams, math and code still show as plain code.
- **New dependencies** (D-004): `mermaid`, `katex`, `highlight.js` and `marked-footnote`. Each covers a format people already write in their docs. Writing our own would be larger and less safe.
- **Design** (D-025): code colours, task boxes, `<details>`, footnotes, diagram frames, heading links and a `sun` callout for warnings were added to `sdlc-experts/design` (`v1/components.css`). They show in Lens once that change is merged.
- **Images stay off** (D-017). Mermaid diagrams are drawn in the browser and never load anything from outside.

## Updates
- 2026-12-22: **No flash of source while drawing.** Noam saw a diagram's Mermaid source for a moment before the picture. Diagrams and blocks of math now get a `.skeleton` placeholder in the same step that puts the HTML on the page, and their source comes back only if drawing fails. KaTeX draws once its stylesheet has loaded, or gives up after 8 seconds and shows the TeX. Test: `markdown-enhance.spec.ts`.
