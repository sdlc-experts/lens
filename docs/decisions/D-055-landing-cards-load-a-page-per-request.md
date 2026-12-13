---
id: "D-055"
title: "The landing page asks for a page of cards in one request"
status: "Decided"
status_note: null
date: "2026-12-13"
stage: null
supersedes: []
superseded_by: []
tags: ["api", "ui", "aws"]
---

# D-055 — The landing page asks for a page of cards in one request · Decided

Noam asked why the landing page calls the card API once per repository instead of getting them all at once. On localhost it barely matters: one process, one cache. On AWS (M8, [D-052](D-052-how-m8-ships-lens-on-aws.md)) it does. A Lambda instance serves one request at a time, so 4 card requests in flight ran on up to 4 instances. Each new instance starts cold. Each also has its own in-memory snapshot and blob caches, so the work one instance did was lost to the next. Noam: "yes, go ahead".

This changes one line of [D-037](D-037-landing-cards-and-project-tree-are-painted-from-lens-md.md), "One API call per repo returns the card". What a card holds, and what the UI may read, stay as D-037 says.

- **One request for the page on screen.** `POST /api/repos/cards {repos: [...]}` takes 1 to 24 repositories, the landing's page size, and returns `{cards: [{repo, card?, error?}]}` in the same order.
- **Each card keeps its own result.** The access check runs for every repository, as for `GET …/card`. A card that fails carries the status and message its own request would have had, so "Couldn't read" stays on that card.
- **A slow repository can't hold up the page.** The API builds 6 cards at a time. One card may take 8 s and the whole batch 20 s, under API Gateway's 29 s cut-off. A card that runs out of time comes back with neither a card nor an error, and the UI asks for it alone with `GET …/card`, which stays.
- **The UI barely changes.** `RepoStore.card(repo)` still gives each card its own state, cached for the session. Cards asked for in the same render go out together, up to 24 per request, at most 2 requests at once. The repo page reads its card the same way.
- **What it costs:** the cards on a page arrive together instead of one by one. Streaming them would need a Lambda function URL, since API Gateway's HTTP API doesn't stream. That isn't worth it while the batch takes about as long as the slowest card did before.
- **Not done yet:** a cache shared across Lambda instances, for example snapshots in DynamoDB. Revisit if repeat visits stay slow.
