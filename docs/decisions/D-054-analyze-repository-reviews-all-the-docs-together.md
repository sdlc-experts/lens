---
id: "D-054"
title: "Analyze repository reviews all the docs together: clarity, structure, AI-agent practice and context engineering"
status: "Decided"
status_note: null
date: "2026-12-13"
stage: null
supersedes: []
superseded_by: []
tags: ["analysis", "ui"]
---

# D-054 — Analyze repository · Decided

Analyze (D-047) judges one document. Noam asked for the same at repository level: one button that reviews all the docs together for clarity, structure, best practice for running AI coding agents, and context engineering.

## What it does
- **Where:** an **Analyze repository** button in the repository page's header, next to Refresh from GitHub. The result shows in the Overview pane. On a narrow screen it shows above the tree, since that pane is otherwise hidden until a file is picked.
- **API:** `POST /api/repos/:o/:r/repo-analysis`. Same access check as Analyze.
- **Result:** a score, a summary, "What these docs cover" (AI only), and findings grouped in four areas that are Lens's own: Clarity, Structure, Running AI coding agents, Context engineering.
- **Built-in checks (always):**
  - *Clarity:* docs have titles; long docs have sections; no TODO or placeholder left; nothing shaped like a credential.
  - *Structure:* a root README; LENS.md declares the docs (none is a warning, a broken one a failure); links resolve; every doc is linked from another (items are skipped: their collection reaches them; the README, agent docs and LENS.md are entry points).
  - *Running AI coding agents:* agent docs exist (D-048); when several root agent docs exist, they point to one another; they name commands that test, lint or build; they say what agents must not do or must ask first.
  - *Context engineering:* always-loaded agent docs are lean (60–3000 words); they link to deeper docs; no doc is over 4000 words.
- **AI review (when a key is set):** the same model and settings as Analyze (D-028). It reads an index of every Markdown file (path, title, word count, declared or not), the full text of the agent docs, the README and LENS.md, plus the built-in findings as facts. Everything from the repository is fenced and redacted (D-017); findings must name one of the four areas, and are cleaned like Analyze's. One call per unchanged input. When it fails, the built-in checks stand.

## Why this stays within D-033
The checks read only the text, LENS.md, and file names Lens already recognises (agent docs, D-048; LENS.md). The one addition is a root `README.md`, which every Git host treats as a repository's entry page. Nothing knows a heading, a status or an ID format. The four areas name what Lens judges, not how anyone writes docs.

## Updates
- **2026-12-13:** Noam asked for it.
