---
id: "D-058"
title: "Lens tells people how to connect organizations it can't see"
status: "Decided"
status_note: null
date: "2026-12-24"
stage: null
supersedes: []
superseded_by: []
tags: ["ui", "github-app", "onboarding"]
---

# D-058 — Lens tells people how to connect organizations it can't see · Decided

With sign-in on, a person's organizations are the ones where the Lens GitHub App is installed ([D-044](D-044-the-hosted-lens-requires-github-sign-in-before-it-serves-api.md)). An organization without it had no card and no message, so its people never learned they could onboard it. Noam asked for a way to show them, chose this over a small "missing repos" link, and approved it: "1 go".

- **A "Connect your organizations" step** (`/connect`) shows once after the first sign-in, per person and browser. It lists what is connected and leads to GitHub's install page. That page lists all of a person's organizations. A member who isn't an owner can choose one there too, and GitHub asks the owner to approve.
- **An "Add an organization" card** ends the repositories grid on every page, whatever the filters.
- **GitHub returns to `/connect`** after an install or a request: it is the App's **Setup URL**, a setting each installer makes. The `setup_action` it adds only picks the words on the page. Lens ignores `installation_id`, which anyone can write into a link.
- **New repositories show right away.** `/connect` and **Refresh list** ask for `GET /api/repos?fresh=1`, which skips the per-person caches (organizations 5 minutes, App repositories 30 seconds). Before refusing an unknown owner or repository, the API asks GitHub again, because another Lambda instance may hold an older list. A fresh read reuses an answer up to 5 seconds old.

**Not chosen:**
- **Naming the missing organizations.** GitHub doesn't give an App's user token the organizations that haven't installed it. Public memberships could be looked up, but memberships are private by default, so the list would mislead.
- **A second, classic OAuth authorization with `read:org`.** It means a second consent screen, another secret and a broader permission.
