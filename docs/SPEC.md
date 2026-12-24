# Spec

> What is built, in the user's terms. Every section cites the decisions behind it (D-xxx).
> **Lens** is an observation platform for the documentation of AI-managed code projects. It helps developers and non-developers stay in control of those docs. **Lens never assumes how a repository keeps its Markdown: each repository's `LENS.md` controls what is shown** ([D-033](decisions/D-033-lens-md-controls-what-lens-shows.md)).

## 1. Users and surfaces
- **The owner (noamyg) for now**, acting through the API's env token ([D-009](decisions/D-009-phase-1-auth-is-the-owners-env-token-github-sign-in-is-phase-2.md)). GitHub sign-in comes with M2, before the API is hosted ([D-039](decisions/D-039-architecture-nestjs-on-aws-lambda-behind-api-gateway.md)).
- **Web UI** (Angular) on `lens.sdlc-experts.com`, and the **API** (NestJS): locally on `http://localhost:3000`, hosted on AWS later ([D-008](decisions/D-008-stack-angular-ui-nestjs-api.md)).

## 2. LENS.md
- A repository is **onboarded** when it has a root `LENS.md`: Markdown for people and agents, plus one `json lens` block that declares the **structure** of its docs (collections, single documents, fields, vocabularies, badges, forms, landing widgets), never the docs themselves. Format: [LENS_FORMAT.md](LENS_FORMAT.md) ([D-035](decisions/D-035-lens-md-format-v1.md)).
- **Always shown, declared or not:** the repository's facts (name, owner, visibility, last push, Markdown count, onboarded or not) and every Markdown file as a plain document.
- **Kept up to date silently** by the repository's coding agents, as the fixed section in their agent docs tells them, whichever agents they use ([D-048](decisions/D-048-agent-docs-are-model-agnostic.md), [D-034](decisions/D-034-lens-changes-a-repository-only-by-two-kinds-of-md-only-pull-request.md)).
- An `index` such as `DECISIONS.md` stays. LENS.md declares it ([D-038](decisions/D-038-decisions-md-stays-lens-md-declares-it-as-the-index.md)).

## 3. Screens
- **Landing: repository cards** ([D-037](decisions/D-037-landing-cards-and-project-tree-are-painted-from-lens-md.md)). One card per repository the owner can reach, including his organizations' ([D-016](decisions/D-016-show-repos-from-the-owners-organizations.md)), with search and an account filter. A card shows the always-available facts and the widgets LENS.md declares, for example the segmented status bar of a decision collection with its hover breakdown, the latest item and the key documents. A repo without LENS.md shows **Onboard**. A repo without app access shows **Grant access** ([D-010](decisions/D-010-github-app-is-the-access-boundary-and-the-pr-author.md)). The landing page reads only LENS.md, through the API.
- **Connect your organizations** (`/connect`, [D-058](decisions/D-058-connect-organizations-step.md)). GitHub doesn't tell Lens about organizations where the App isn't installed. This step shows once after the first sign-in, and when GitHub returns from an install. It lists the connected accounts and leads to GitHub's install page, where a member can also ask the owner. The landing grid always ends with an **Add an organization** card.
- **Repository page** (`/r/:owner/:repo`). The left panel is the **project tree** of Markdown files: folders as directories, breadcrumbs, and each file with the title and **badges** its declaration gives (for example a status dot in the status's colour). Undeclared files are marked so. Search and keyboard navigation (`/`, `j`/`k`, `esc`) work across the tree.
- **Document view** (`/r/:owner/:repo/<path>`). Fetches the file's content (a second API call) and shows it as declared: a collection item with its fields, relations (for example "Superseded by", "Replaces") and rendered body; a single document as rendered Markdown. Links to other files open in Lens. Content is untrusted ([D-017](decisions/D-017-decision-text-is-untrusted-prompt-injection-defences.md)).
- **Lens's own actions, on every document** (not declared in LENS.md):
  - **Analyze:** a short summary written by AI and best-practice checks, for any document (D-047); **Analyze repository**, the same for all the docs together: clarity, structure, running AI coding agents and context engineering ([D-054](decisions/D-054-analyze-repository-reviews-all-the-docs-together.md)); **Find conflicts** on request, within the same collection ([D-011](decisions/D-011-analysis-is-provider-agnostic-built-in-rules-optional-llm.md), [D-026](decisions/D-026-claude-writes-what-this-decision-does.md)–[D-030](decisions/D-030-ai-written-content-gets-the-ai-glow.md)).
  - **Open on GitHub.**
  - **Propose changes** ([D-036](decisions/D-036-propose-changes-replaces-change-status.md)): the form the collection declares (for example a status select, locked while a decision is superseded), or the Markdown editor for text documents. Edit, create, rename or move, and delete are supported. A preview shows the exact diff, then the Lens GitHub App opens a pull request. Generated files (`edit: "none"`) can't be changed.
  - **Waiting changes:** an open Lens PR shows on its file and in the tree, also after a reload. It is read from GitHub, nothing is stored ([D-024](decisions/D-024-waiting-status-changes-are-read-from-open-pull-requests.md)).
- **Onboard:** Lens reads every Markdown file, drafts LENS.md and the section for its agent docs (AGENTS.md when it has none, D-048), shows them, and opens the PR on the owner's click ([D-034](decisions/D-034-lens-changes-a-repository-only-by-two-kinds-of-md-only-pull-request.md)).

## 4. What Lens changes in a repository
Only `.md` files, only by pull requests its GitHub App opens, and only in two ways: **LENS.md maintenance** (LENS.md plus Lens's marked section in the agent docs, on onboarding or a Lens release) and **Propose changes** (a person's edit). Never a direct commit ([D-034](decisions/D-034-lens-changes-a-repository-only-by-two-kinds-of-md-only-pull-request.md)).

## 5. Failure handling
- **API not reachable:** a banner explains it, with a Retry button.
- **No or invalid LENS.md:** the always-available view; an invalid file also lists its problems.
- **GitHub errors:** shown inline, with GitHub's message (no secrets).
- **A PR fails:** the dialog stays open and shows the error, and nothing is half-written.

## 6. Today vs. target
The running app still shows decision logs through its decision-specific code. M4 (in progress) adds the LENS.md reader. M5 and M6 move the API and the UI onto it and remove the decision-specific code ([PLAN.md](PLAN.md)).
