---
id: "D-037"
title: "The landing page shows a card per repository and the repo page a project tree, both painted from LENS.md"
status: "Decided"
status_note: null
date: "2026-12-08"
stage: null
supersedes: []
superseded_by: []
tags: ["ui", "lens-md", "api"]
---

# D-037 — Landing cards and the project tree · Decided

Noam: the landing table "is now obsolete because every project contains different docs" → cards, "beautiful and not sloppy"; the landing page reads only LENS.md; the second page fetches document content; the left panel becomes the project tree with breadcrumbs and declared badges.

- **Landing:** one card per repository. The always-available facts (name, owner, visibility, last push, Markdown count, onboarded or not), then the **widgets LENS.md declares**: today a `distribution` (the segmented status bar with its hover breakdown), a `latest` line and key documents. A repo without LENS.md shows an **Onboard** action instead of widgets. Cards follow the anti-slop rules: no gradients, glass or decorative icons; the design system's outlines and offset shadow; numbers in tabular figures.
- **What the landing reads:** the UI never reads or parses docs. One API call per repo returns the card: the API reads LENS.md and evaluates the declared widgets (reading only the front matter they need, cached by blob SHA).
- **Repo page:** the left panel is the project tree of Markdown files, folders as directories, built by the API from the git tree and classified by LENS.md (item, document, undeclared), with each item's declared badges and title. Breadcrumbs follow the path. Selecting a file fetches its content (a second call), shown per its declaration.
- **Kept, as Lens's own:** search, keyboard navigation, Analyze, Open on GitHub, waiting PRs.

## Updates

- **2026-12-13:** the landing now asks for a page of cards in one request, not one per repository ([D-055](D-055-landing-cards-load-a-page-per-request.md)). What a card holds is unchanged.
