# Lens

An observation platform for the documentation of AI-managed code projects. It helps developers and non-developers stay in control of those docs.

Lens never assumes how a repository keeps its Markdown. Each repository declares that in a root **`LENS.md`** ([format](docs/LENS_FORMAT.md)): which kinds of docs it has, their fields, and how to show them. Lens paints its screens from that declaration: repository cards, a project tree with badges, and each document with **Analyze**, **Open on GitHub** and **Propose changes**, and **Analyze repository** for all the docs together. Lens changes a repository only by pull requests from the **Lens GitHub App**, and only `.md` files.

- **Repo:** https://github.com/sdlc-experts/lens
- **Live:** https://lens.sdlc-experts.com/ (Angular 22 UI and the API, on AWS; sign in with GitHub)
- **API:** NestJS. Locally on `http://localhost:3000/api`, acting as the owner through an env token. Hosted on AWS by [infra/](infra/) (D-039, D-052): see [Install it on AWS](#install-it-on-aws).

## Run it

```bash
npm run setup                     # install apps/api and apps/web
cp apps/api/.env.example apps/api/.env.local   # then fill GITHUB_TOKEN (e.g. `gh auth token`)
npm run api                       # API on http://localhost:3000
npm run web                       # UI on http://localhost:4200
```

Locally the UI calls `/api` on its own origin and `ng serve` forwards it to the API, as hosted Lens does (D-043). If the API runs on another port than 3000, start the UI with `LENS_API_PORT` set to that port.

The GitHub App's credentials live in `apps/api/.env` and `apps/api/secrets/` (both git-ignored). They were created with `node scripts/create-github-app.mjs`.

### With GitHub sign-in (as hosted Lens runs)

By default the local API acts as `GITHUB_TOKEN`, with no sign-in, and listens only on this machine. To run it the way hosted Lens does (D-044, D-045), where every `/api` route needs a GitHub sign-in and each person sees only what GitHub lets them see:

1. In the GitHub App's settings, add `http://localhost:4200/api/auth/callback` as a callback URL.
2. In `apps/api/.env.local`, set `LENS_AUTH=github`, `LENS_URL=http://localhost:4200`, `SESSION_SECRET` (32+ random characters), and optionally `LENS_ALLOWED_USERS` (GitHub logins or organizations; anyone else gets Lens's "not allowed" page). `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are the App's.
3. Start the API and the UI as above, and open http://localhost:4200.

The API refuses to start without sign-in in AWS Lambda or on an address other than this machine's.

## Install it on AWS

Hosted Lens is one CDK stack in your own AWS account (D-039, D-052). CloudFront serves the UI and `/api` on one domain. The API is the same Nest app, on Lambda, with one DynamoDB table. It costs about $0 while nobody uses it. You need Node 24+, the AWS CLI with an admin session in the account, a GitHub App for Lens, and a domain whose DNS you control.

**1. Settings.** Copy `infra/.env.example` to `infra/.env` (git-ignored) and fill it in. Each setting is explained there. None is secret: plain IDs, names and your domain. Then run `npm run setup`.

**2. The admin layer, once.** From an admin session in the account (for example `aws login`), run:

```bash
bash infra/admin/admin-layer.sh
```

It creates the GitHub OIDC provider, the permissions boundary, a scoped deploy policy and the deploy role, then bootstraps CDK with your qualifier. It also requests the certificate for your domain in us-east-1 and prints:

- the deploy role's ARN;
- the certificate's ARN: put it in `LENS_CERTIFICATE_ARN`;
- the certificate's validation record.

**3. DNS record 1 of 2.** At your DNS provider, add the certificate's validation record: a CNAME, with the name and value the script printed. ACM issues the certificate once it sees the record. Re-run the script to see the status.

**4. Secrets, into SSM.** With the GitHub App set up for local use in `apps/api/.env` (see above), run:

```bash
cd infra && npm run secrets
```

It copies the secrets the hosted API needs into SSM SecureStrings under your `LENS_SSM_PREFIX`:
- `GITHUB_CLIENT_SECRET`;
- `GITHUB_PRIVATE_KEY`, read from the `GITHUB_PRIVATE_KEY_PATH` file;
- `ANTHROPIC_API_KEY`, if you have one.

Production gets its own `SESSION_SECRET`, made by the script, never your local one. The script prints only parameter names, and values never go on a command line (D-006). Re-run it after changing a secret: it keeps the existing session secret, so nobody is signed out.

**5. The GitHub App.** In its settings, add `https://<your domain>/api/auth/callback` as a callback URL, and set the **Setup URL** to `https://<your domain>/connect` with **Redirect on update** on, so people return to Lens after connecting an organization (D-058).

**6. Deploy.** Run `npm run deploy` from Linux, macOS or WSL; Windows can't make the Lambda package. Or deploy from GitHub Actions: set the repo variables below, and every push to `main` deploys.

- `AWS_DEPLOY_ROLE_ARN`: the role the script printed.
- `AWS_REGION`: your region.
- `LENS_SETTINGS`: the whole text of `infra/.env`.

The first deploy adopts the table if it already exists (D-051).

**7. DNS record 2 of 2.** Point your domain at the `CloudFrontDomain` the deploy printed: a CNAME at your DNS provider. Then open `https://<your domain>` and sign in.

## Quality gate

`npm run typecheck` · `npm run lint` · `npm test` · `npm run build` · `npm run decisions`

CI runs all five, plus a secret scan of the whole history, on every push and pull request ([ci.yml](.github/workflows/ci.yml)).

## Docs

[LENS.md format](docs/LENS_FORMAT.md) · [Spec](docs/SPEC.md) · [Plan](docs/PLAN.md) · [Architecture](docs/ARCHITECTURE.md) · [Decisions](docs/DECISIONS.md)
