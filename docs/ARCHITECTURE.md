# Architecture

> How and why. Every choice cites its decision (D-xxx). The hosted part is [D-039](decisions/D-039-architecture-nestjs-on-aws-lambda-behind-api-gateway.md) and [D-042](decisions/D-042-dynamodb-is-the-database-from-the-first-hosted-version.md).

## 1. The picture

```mermaid
flowchart LR
  subgraph Browser["Browser · lens.sdlc-experts.com"]
    UI["Angular 22 UI<br/>landing cards · project tree<br/>document view · Propose changes · Analyze"]
  end

  subgraph AWS["AWS · the installer's account (Noam's: sdlc-experts, D-032)"]
    CF["CloudFront · one domain (D-043)<br/>/ → UI · /api/* → API"]
    S3[("S3 · built UI<br/>private, CloudFront only")]
    APIGW["API Gateway HTTP API"]
    subgraph Lambda["Lambda + Lambda Web Adapter"]
      direction TB
      Nest["NestJS API (unchanged app)"]
      Lens["LensService<br/>parse · validate · evaluate LENS.md"]
      Tree["TreeService<br/>git tree → project tree + badges"]
      Content["ContentService<br/>file content + fields"]
      Cache["in-memory cache<br/>parsed files by blob SHA · trees by ETag"]
      Proposals["ProposalService<br/>Propose changes → PR (.md only)"]
      Onboard["OnboardingService<br/>infer LENS.md · agent-docs section → PR"]
      Analysis["AnalysisService<br/>rules + Claude"]
      Git["GitProvider interface<br/>(GitHub today, D-039)"]
    end
    SSM[("SSM Parameter Store<br/>secrets under the installer's prefix")]
    DDB[("DynamoDB · one table<br/>sessions · parsed files · analyses · PR records")]
    VEC[("S3 Vectors<br/>later")]
  end

  GH["GitHub<br/>repos · trees · blobs · PRs<br/>Lens GitHub App"]
  Claude["Anthropic API<br/>Claude Haiku"]
  Repo["Child repository<br/>LENS.md · agent docs · docs/**/*.md"]

  UI -- "HTTPS, same origin + GitHub sign-in (M2)" --> CF
  CF -- "/*" --> S3
  CF -- "/api/*" --> APIGW --> Nest
  Nest --> Lens & Tree & Content & Proposals & Onboard & Analysis
  Tree & Content & Proposals & Onboard & Lens --> Git
  Git -- "installation token" --> GH
  Analysis --> Claude
  Nest -. "secrets at cold start" .-> SSM
  Lens & Content & Tree -.-> Cache
  Nest -- "Store (in-memory locally)" --> DDB
  Analysis -. "VectorStore (future)" .-> VEC
  GH --- Repo
```

Local development runs the same Nest app on `127.0.0.1:3000` with env files (D-008, D-018), acting as the `.env` token, or with GitHub sign-in on (`LENS_AUTH=github`), as hosted Lens runs (§4).

## 2. Request flow

| Screen | Call | What the API does |
|---|---|---|
| Every screen | `GET /api/me` | Who Lens acts as: the signed-in person, or the `.env` owner locally. With sign-in on, this and every route below answer `401` without a session, and the UI shows Lens's sign-in page (§4). |
| Sign-in | `GET /api/auth/login`, `GET /api/auth/callback`, `POST /api/auth/logout` | The only routes open without a session: GitHub's web sign-in with state and PKCE, the session cookie, and sign-out (D-045). |
| Landing | `GET /api/repos` then `POST /api/repos/cards` for the page on screen | Lists repos (D-016). Then the cards of up to 24 repos in one request, so a page is one Lambda invocation (D-055). For each card: checks access, reads `LENS.md` (one blob), validates it, evaluates the declared **widgets**, reading only the front matter they need (cached by blob SHA). Each card carries its own result or error. One that ran out of time is asked for alone with `GET /api/repos/:o/:r/card`. The UI never reads docs (D-037). |
| Repo page | `GET /api/repos/:o/:r/tree` | One git-tree call, Markdown paths only, classified by LENS.md: folders, items (with declared title and badges), documents, undeclared. Waiting Lens PRs are added (D-024). |
| Document | `GET /api/repos/:o/:r/file?path=…` | The file's content, its body (front matter set apart, verbatim), its declared fields and relations, its edit mode (form, text, none), and the always-available `file.*` fields. |
| Review a proposal | `POST /api/repos/:o/:r/proposals/preview` | Plans the commit with every check of a real proposal and returns each file before and after. Writes nothing. The UI shows it as the diff to review (D-036). |
| Propose changes | `POST /api/repos/:o/:r/proposals` | Validates the change (`.md` paths only, inside the repo, edit allowed by LENS.md), builds one commit with the Git Data API, then the `lens/…` branch and the PR, as the App (D-034, D-036). |
| Review onboarding | `POST /api/repos/:o/:r/onboarding/preview` | Reads every `.md` file, infers collections, fields, vocabularies and documents (D-049), and returns the exact files: LENS.md plus the fixed section in the agent docs (AGENTS.md when there are none, D-048). On an onboarded repo whose Lens words are older, the same call plans the refresh. Writes nothing. |
| Onboard | `POST /api/repos/:o/:r/onboarding` | Opens that pull request as the App, only on a person's click (D-034). |
| Analyze | `POST /api/repos/:o/:r/analysis` `{path}` | Any document: a summary (AI, or picked from the text) and best-practice checks that read only the text and LENS.md (D-011, D-026–D-029, D-047). |
| Analyze repository | `POST /api/repos/:o/:r/repo-analysis` | All the docs together: checks for clarity, structure, running AI coding agents and context engineering, by built-in rules and, with a key, AI (D-054). |
| Find conflicts | `POST /api/repos/:o/:r/conflicts` `{path}` | Only for an item: compares it with the other items of its collection, on request (D-029, D-047). |

## 3. Stack
- **UI:** Angular 22 (standalone, signals, zoneless, `OnPush`). Markdown is rendered with `marked` and sanitized (D-017). The Markdown editor is CodeMirror 6 (D-036). The look comes from the shared design system (D-025).
- **API:** NestJS 12 on Node, ESM. Runtime dependencies stay minimal (D-004): env loading, the GitHub client, App JWT signing and the LENS.md reader are a few lines of Node built-ins each.
- **Hosting:** one domain on CloudFront, with the UI from S3 and `/api` to Lambda + Lambda Web Adapter behind an API Gateway HTTP API (D-043), one DynamoDB table (D-042), secrets in SSM, one CDK stack in `infra/` configured by the installer's git-ignored settings (D-039, D-041). How it ships (D-052): `infra/admin/admin-layer.sh` sets up the account once (OIDC deploy role, permissions boundary, scoped execution policy, CDK bootstrap with the installation's qualifier, the us-east-1 certificate); `npm run deploy` (or GitHub Actions on `main`) packages the API and the UI (the default build is the hosted one) and deploys the stack, adopting the existing table. The API reads its secrets from SSM at cold start (`LENS_SSM_PREFIX`), with the same SigV4 code as the session store. Why Lambda: it costs about nothing while idle, where the smallest always-on server costs $5–35 a month (the table in D-039). Why the Web Adapter: the same server runs locally and in Lambda with no adapter code.

## 4. Sign-in (D-044, D-045)

Local Lens acts as the `.env` token and has no sign-in. Hosted Lens answers `401` on every `/api` route until the visitor signs in with GitHub. Hosted Lens never goes live without this (M2 before M8).

```mermaid
sequenceDiagram
  participant B as Browser (Lens UI)
  participant A as Lens API (/api)
  participant G as GitHub
  participant D as DynamoDB
  B->>A: GET /api/me
  A-->>B: 401
  B->>B: Lens's own sign-in page (design system)
  B->>A: GET /api/auth/login
  A-->>B: 302 to GitHub, with state + PKCE (state in a short-lived cookie)
  B->>G: authorize the Lens App
  G-->>B: 302 /api/auth/callback?code&state
  B->>A: callback
  A->>G: exchange code (+ verifier) for user token + refresh token
  A->>A: check LENS_ALLOWED_USERS
  A->>D: session: encrypted tokens, login, TTL
  A-->>B: Set-Cookie __Host-lens_session (Secure, HttpOnly, SameSite=Lax), 302 /
  B->>A: /api/... with the cookie
  A->>G: as the user (only repos with the App installed and the user's access)
```

- **Modes:** `LENS_AUTH=env-token` (local only; refuses to start in Lambda or on a non-loopback address) or `github` (always, when deployed). One gate in `setup.ts` decides who each request acts as and answers `401` without a session; a test sends every route the controllers declare through it.
- **Settings (github mode):** `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (the App's), `SESSION_SECRET` (32+ characters; the AES-256-GCM key is derived from it), `LENS_URL` (where people open Lens; GitHub returns to `LENS_URL/api/auth/callback`, which must be one of the App's callback URLs), `LENS_ALLOWED_USERS` (optional) and `HOST`. `GITHUB_TOKEN` is never read.
- **Sessions:** the `Store` keeps them under a hash of the cookie's ID, so the store never holds a working cookie, with the tokens sealed and an expiry of at most 7 days. In memory locally (`LENS_STORE=memory`); in Lens's DynamoDB table `sdlc-lens` when hosted (`LENS_STORE=dynamodb`, `LENS_TABLE`, `AWS_REGION`), over `fetch` with SigV4 and no SDK. In Lambda the API refuses to start with sessions in memory (D-051).
- **Reads:** with the person's token. A repository is served only after GitHub confirms, with that token, that they can read it (cached a minute per person), so cached repository data never reaches someone GitHub would refuse.
- **Tokens:** GitHub user tokens last 8 hours. The API refreshes them with the refresh token, so the browser never holds one. Sign-out deletes the session and revokes the token.
- **Writes:** Propose changes and Onboard check the user's own push permission, then the App opens the PR (D-034).
- **CSRF:** a `SameSite=Lax` cookie, plus the Origin check every state-changing request already passes (D-018).
- **No new service:** no Auth0 or Cognito, no new AWS resource, no new dependency, and $0. The comparison is in D-045.

## 5. Boundaries
- **`GitProvider`** is the only thing that talks to a Git host. Today it is GitHub (`GithubService`). GitLab, Bitbucket or AWS CodeCommit become new implementations (M9).
- **`apps/api/src/lens/`** is the only code that understands docs, and it understands only what LENS.md declares (D-033): `declaration.ts` (parse and validate), `evaluate.ts` (globs, fields, expressions, tree, badges, widgets), `templates.ts` (the fixed words written into child repos). All pure functions, unit-tested against made-up declarations. No repository's LENS.md is kept in this repo.
- **Writes** go only through `ProposalService` and `OnboardingService`, which allow `.md` paths only (D-034).
- **Analysis** is an interface with built-in rules and an LLM adapter. `claude-client.ts` is the only code that holds that key (D-011, D-026).
- **Untrusted input:** every file Lens reads, LENS.md included (D-017, D-035).

## 6. Failure handling
- **No LENS.md:** the card and tree use the always-available data, and the card offers Onboard.
- **Invalid LENS.md:** the same, plus the list of problems with their JSON paths. Never an error page.
- **GitHub errors:** shown inline with GitHub's message, no secrets.
- **A PR fails:** nothing is half-written. The branch is created only after the commit exists.
- **The LLM fails:** the built-in result is returned.
- **Caches:** parsed files are keyed by blob SHA, so they are never stale. Trees are re-checked after 60 s with a conditional request (ETag), which GitHub does not charge against the rate limit. What should outlive a warm function (analyses, sessions, parsed files) is in DynamoDB. No webhooks (D-039, D-042).

## 7. Migration from the decision-log app
The decision parser (`apps/api/src/decisions/`) and the decision screens keep working until the LENS.md path serves the same screens (M5, M6). Then they are removed. Decision logs become one collection declaration, like the example in [LENS_FORMAT.md](LENS_FORMAT.md).
