---
id: "D-056"
title: "The design system is served from sdlc-experts.com/design, on AWS"
status: "Decided"
status_note: null
date: "2026-12-10"
stage: null
supersedes: []
superseded_by: []
tags: ["design", "hosting", "aws"]
---

# D-056 — The design system is served from sdlc-experts.com/design · Decided

Noam: "host the site on s3 … do the same to design. reference design from here and from lens, make sure that the design css are reachable through sdlc-experts.com." This replaces D-043's update of 2026-12-08, which kept the design system on GitHub Pages.

- **Where:** `https://sdlc-experts.com/design/v1/…`, the same paths as before on a new host. The design system has its own private S3 bucket and CloudFront distribution (stack `sdlc-design`, in sdlc-experts/design). The site's distribution (stack `sdlc-site`, in sdlc-experts/site) forwards `/design/*` to it. GitHub Pages is turned off for both repos.
- **What changes here:** `apps/web/src/index.html` (the stylesheets, favicon, font preloads and preconnect) and the logo in `apps/web/src/app/shared/logo.ts` point at `sdlc-experts.com`. Nothing else: Lens's stack, DNS record and certificate are untouched.
- **Cross-origin:** the design distribution answers `Access-Control-Allow-Origin: *`, as Pages did, so the font preloads keep working from `lens.sdlc-experts.com`. Lens still has no Content Security Policy, so none had to change.
- **DNS:** sdlc-experts.com moved from GoDaddy's DNS to a Route 53 zone (stack `sdlc-dns`, in sdlc-experts/site). Lens's two records (`lens` and its certificate's validation record) were copied there unchanged.

## Rejected
- **Leaving the design system on Pages:** Noam asked for one host for the company's sites, with Pages off.
- **A `design.` subdomain:** another certificate and DNS record for no gain; the design system is part of sdlc-experts.com.

## Consequences
- D-025's consequence still holds with the new host: if `sdlc-experts.com` is down, the app is unstyled.
