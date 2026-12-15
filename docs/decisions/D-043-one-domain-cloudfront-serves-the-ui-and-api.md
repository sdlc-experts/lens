---
id: "D-043"
title: "One domain: CloudFront serves the UI at / and the API at /api"
status: "Decided"
status_note: null
date: "2026-12-08"
stage: null
supersedes: ["D-020"]
superseded_by: []
tags: ["architecture", "aws", "domain"]
---

# D-043 — One domain for the UI and the API · Decided

Noam: "why are we doing api.lens.*** instead of lens.sdlc-experts.com/api?"

**Why it was a subdomain:** the UI is on GitHub Pages ([D-020](D-020-ui-served-on-decisions-sdlc-experts-com.md)), and Pages can only serve static files. It can't send `/api` anywhere else, so the API needed a host of its own.

- **Decided:** the shipped installation serves everything from one domain. A **CloudFront** distribution sends `/api/*` to the API Gateway HTTP API ([D-039](D-039-architecture-nestjs-on-aws-lambda-behind-api-gateway.md)) and everything else to the built UI in a private **S3** bucket. A small CloudFront Function serves `index.html` for the UI's routes. All of it is in the same CDK stack.
- **Why, for shipment ([D-041](D-041-easy-setup-and-a-low-aws-footprint.md)):**
  - **One deploy:** the installer runs one deploy, with no GitHub Pages to set up.
  - **Less DNS:** one record for the site, plus one to validate the certificate, instead of a record for each of two hosts.
  - **No CORS:** same-origin requests need no allowed-origins setting and no preflight requests.
  - **Simpler sign-in (M2):** the session is a first-party cookie (`Secure`, `HttpOnly`, `SameSite=Strict`) on the same origin.
- **Cost:** about $0 while idle. CloudFront's always-free allowance is 1 TB out and 10 million requests a month, and the UI's files cost cents a month in S3. API Gateway's own custom domain is no longer needed.
- **Consequences:**
  - D-020 changes: the UI moves from Pages to the AWS stack.
  - The certificate must be in us-east-1, as CloudFront requires.
  - The local setup is unchanged: `ng serve` proxies `/api` to the local API.

## Rejected
- **Keep Pages and add `api.` (as before):** two hosts, CORS, two DNS records, and the UI's hosting outside the installer's deploy.
- **CloudFront in front of Pages:** Pages checks the domain and certificate itself, so this gets fragile, and it still leaves a second hosting service to set up.
- **CloudFront straight to a Lambda Function URL (no API Gateway):** with origin access control, every POST must carry a SHA-256 hash of its body computed by the browser. That's more code in the UI to save one resource that costs nothing while idle.

## Updates
- 2026-12-08: **Decided.** Noam: "lens frontend should move. deployed to s3 + cloudfront."
- 2026-12-08: **The design system stays on GitHub Pages.** Noam would move it to S3 if Lens couldn't read it from Pages. It can: `sdlc-experts.github.io/design/v1` answers with `Access-Control-Allow-Origin: *`, checked on `tokens.css` and a font file. The stylesheets and the cross-origin font preloads work from any domain, so nothing moves (D-025).
- 2026-12-10: **The design system moved after all** ([D-056](D-056-the-design-system-is-served-from-sdlc-experts-com-design.md)): it is served from `sdlc-experts.com/design`, on AWS, and Pages is off.
- 2026-12-08: **www.sdlc-experts.com stays on GitHub Pages.** It doesn't affect `/api`: that path lives on the `lens.` host, which has its own GoDaddy record pointing to CloudFront. The two hosts are independent. At the switch, the custom domain is removed from this repo's Pages settings, and the Pages workflow goes, so no Pages site still claims `lens.`.
