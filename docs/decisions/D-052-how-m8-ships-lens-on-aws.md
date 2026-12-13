---
id: "D-052"
title: "How M8 ships Lens on AWS: one CDK stack, a one-time admin layer, secrets from SSM, and Pages kept until the switch"
status: "Decided"
status_note: null
date: "2026-12-09"
stage: null
supersedes: []
superseded_by: []
tags: ["hosting", "aws", "setup", "security"]
---

# D-052 — How M8 ships Lens on AWS · Decided

Noam: "Start M8". The architecture is decided ([D-039](D-039-architecture-nestjs-on-aws-lambda-behind-api-gateway.md), [D-042](D-042-dynamodb-is-the-database-from-the-first-hosted-version.md), [D-043](D-043-one-domain-cloudfront-serves-the-ui-and-api.md)), and so are the account rules ([D-032](D-032-aws-deployment-target-is-the-sdlc-experts-project.md)) and the setup principle ([D-041](D-041-easy-setup-and-a-low-aws-footprint.md)). These are the choices made while building it.

- **One stack, `infra/`** (CDK, TypeScript, run by Node with no build step). It creates:
  - the Lambda function with the Web Adapter layer, and its log group (30 days);
  - the HTTP API (throttled at 20 requests a second, bursts of 50, a ceiling on what anyone can make Lens spend);
  - the private UI bucket, the CloudFront distribution with its SPA-routes function and origin access control;
  - CDK's UI-copy function, which runs only during a deploy.
  - It adopts the existing `sdlc-lens` table (D-051) with `cdk deploy --import-existing-resources`, CloudFormation's import in the same deploy that creates the rest, so the first deploy and every later one are the same command. The table is retained on delete.
- **Settings:** the installer's git-ignored `infra/.env` (`infra/.env.example` names each one, with no values). From GitHub Actions, the same text is the repo variable `LENS_SETTINGS`. Nothing there is secret.
- **Secrets:** SecureStrings under `LENS_SSM_PREFIX`. The API reads them once at cold start (`GetParametersByPath`), signed with the SigV4 code the session store already uses: no SDK and no extension layer. The function's role may read that path only. The App's private key is the PEM itself (`GITHUB_PRIVATE_KEY`), since Lambda has no key file.
- **The certificate is a setting, not a second stack.** CloudFront needs it in us-east-1, while the stack is in the table's region. A us-east-1 stack would need its own CDK bootstrap there and cross-region references (two more helper functions). Instead, the admin layer requests the certificate once and prints the DNS record that validates it; its ARN is `LENS_CERTIFICATE_ARN`.
- **The admin layer, `infra/admin/admin-layer.sh`**, run once from an admin session, never from a pipeline (D-032; the same shape as Ricky's). It creates:
  - the GitHub OIDC provider;
  - the permissions boundary;
  - a scoped CloudFormation execution policy, never AdministratorAccess;
  - the deploy role, which trusts only this repo's `main` (GitHub's immutable subject) and may only assume this installation's CDK roles;
  - the CDK bootstrap with the installation's own qualifier.
  - Names come from the settings. Noam's installation: name `sdlc-lens`, boundary `sdlc-app-boundary`.
- **The Lambda package** is the Nest build plus production `node_modules` and a `run.sh`, with no bundler. Lambda runs `run.sh` directly, and a zip made on Windows loses its executable bit, so packaging refuses to run on Windows: deploys run on GitHub Actions, Linux, macOS or WSL. Runtime: Node 26, arm64.
- **Behind CloudFront**, API Gateway addresses requests to its `execute-api` host. In Lambda the API also accepts that host, in its own region only. The Host check is there against DNS rebinding of the localhost API (D-018); the Origin check and sign-in still apply.
- **The UI** gets a hosted build (`--configuration production,hosted`): `/api` on its own origin, and an offline message that doesn't tell readers to start a local API.
- **The switch, in order:**
  1. Merge, run the admin layer, put the secrets in SSM, add the callback URL to the GitHub App, set the repo variables. Then deploy.
  2. Check the site on the CloudFront address with the certificate's domain, then point `lens.` at CloudFront at GoDaddy.
  3. In a second PR, remove the Pages workflow and the repo's Pages domain, and make the default build the hosted one. D-020's Pages hosting ends there.
  - Until then, Pages and the local API keep working as in M1.

## Updates
- 2026-12-09: **Decided.** Noam accepted these choices by merging PR #44 ("Yes" to "Merge PR #44, accepting D-052's choices?").
- 2026-12-09: Ran the admin layer on the sdlc-experts account. The CDK bootstrap step now runs from `infra/admin/`: from `infra/`, the CLI loaded the Lens app, which needs the certificate ARN that the script's last step creates.
- 2026-12-09: Secrets go into SSM with `npm run secrets` (in `infra/`), at Noam's request: it reads `apps/api/.env.local` and `.env`, passes each value to the AWS CLI in a private temporary file, and prints only names. Production gets its own `SESSION_SECRET`, made by the script and kept on re-runs, never a developer's.
- 2026-12-09: **Deployed.** The certificate request first failed with a CAA error: `lens` was still a CNAME to `sdlc-experts.github.io`, whose CAA records allow only Let's Encrypt, DigiCert and Sectigo. So the switch happened before the deploy rather than after it: Noam deleted the Pages CNAME, a new certificate was issued, #45 deployed, and `lens` now points at CloudFront. Pages was down for about an hour. The first deploy found a cold-start bug, fixed in #46 (`config.ts` imports the SSM loader itself). The Pages workflow is removed and the default UI build is the hosted one; the repo's Pages custom domain goes once that merges.
- 2026-12-13: The repo's Pages custom domain is removed (`cname` is now empty; Pages itself still serves the old build at `sdlc-experts.github.io/lens/`). **Self-onboarding through the hosted site, accepted as verified by Noam.** Lens was already onboarded in M7, so the hosted site offers no Onboard or "Review the update": signed in on https://lens.sdlc-experts.com, Lens's card shows "In Lens" (48 Decided, 4 Superseded) and its repo page serves the tree from a valid, current LENS.md. Noam chose to count that as the item, instead of removing LENS.md and onboarding again.
