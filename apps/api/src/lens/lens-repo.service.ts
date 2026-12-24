import { ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { GhRepo, GithubService } from '../github/github.service.js';
import { codeSpan, inertText } from '../github/safe-text.js';
import type { AnalysedDoc, RepoDoc, RepoInput } from '../analysis/analysis.model.js';
import type { CheckContext } from '../analysis/heuristic-analyzer.js';
import { agentDocs, isMarkdownAgentDoc, rootAgentDocs } from './agent-files.js';
import { parseLensMd, type Collection, type LensDeclaration, type LensProblem } from './declaration.js';
import { buildTree, classify, evaluateWidgets, fileCore, readFrontMatter, resolve, toItem, toText, truthy, type FileKind, type Item, type TreeFolder, type TreeNode, type WidgetResult } from './evaluate.js';
import { isOutdated, planOnboarding } from './onboarding.js';
import { checkMdPath, editRights, planProposal, ProposalError, type Change } from './proposal.js';

export const LENS_MD = 'LENS.md';
const SNAPSHOT_MS = 60_000;
const BLOB_CACHE_MAX = 5000;
const MAX_PENDING_PRS = 20;
/** A leading front-matter block on any Markdown file. */
const LEADING_BLOCK = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

interface TreeEntry { path: string; type: string; sha: string; size?: number }
interface DirBlobs { repository: { object: { entries: { path: string; oid: string; object: { text: string | null } | null }[] } | null } | null }

/** One read of a repository: its facts, its Markdown files, and its declaration. Cached briefly. */
export interface Snapshot {
  full: string;
  repo: GhRepo;
  branch: string;
  /** Markdown files that are not ignored: path → blob SHA. */
  md: Map<string, { sha: string; size: number }>;
  truncated: boolean;
  onboarded: boolean;
  decl: LensDeclaration | null;
  problems: LensProblem[];
  /** Agent docs of any vendor (D-048). */
  agentDocs: string[];
  /** Nothing pushed yet: the repository has no files. */
  empty: boolean;
  /** Onboarded, but Lens's words in LENS.md or the agent docs are older than this release. */
  lensOutdated: boolean;
}

export interface RepoFacts {
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  private: boolean;
  defaultBranch: string;
  pushedAt: string;
  url: string;
  markdownCount: number;
  onboarded: boolean;
  valid: boolean;
  problems: LensProblem[];
  truncated: boolean;
  /** Agent docs of any vendor (AGENTS.md, CLAUDE.md, .cursor/rules/, …): evidence an AI agent works here (D-048). */
  agentDocs: string[];
  /** Nothing pushed yet. */
  empty: boolean;
  /** Onboarded, but Lens's words are older than this release: a refresh pull request is due (M7). */
  lensOutdated: boolean;
}

export interface PendingProposal {
  number: number;
  url: string;
  title: string;
  paths: string[];
}

type TreeFileOut = Extract<TreeNode, { type: 'file' }> & { title?: string; badges?: Item['badges']; key?: string; pending?: number[] };

/**
 * Everything the screens show, read through LENS.md and nothing else (D-033). Reads use the signed-in
 * identity (today the env token, D-009); every write is a pull request opened by the GitHub App (D-034).
 */
@Injectable()
export class LensRepoService {
  private snapshots = new Map<string, { at: number; snap: Snapshot }>();
  private blobs = new Map<string, string>();

  constructor(private readonly gh: GithubService) {}

  /** The App must be installed on a repository before Lens reads or changes it (D-010). */
  async access(full: string): Promise<{ ok: boolean; installUrl: string | null; installation: number | null }> {
    if (!this.gh.appConfigured) return { ok: false, installUrl: null, installation: null };
    const key = full.toLowerCase();
    // Not there: the App may have just been installed, and this API instance may hold an older list (D-058).
    const inst = (await this.gh.appRepos()).get(key) ?? (await this.gh.appRepos(true)).get(key) ?? null;
    return { ok: inst !== null, installUrl: this.gh.installUrl, installation: inst };
  }

  private async requireAccess(full: string) {
    const a = await this.access(full);
    if (!a.ok) throw new ForbiddenException({ message: 'The Lens GitHub App is not installed on this repository', installUrl: a.installUrl });
    return a;
  }

  async snapshot(full: string, fresh = false): Promise<Snapshot> {
    const key = full.toLowerCase();
    const hit = this.snapshots.get(key);
    if (!fresh && hit && Date.now() - hit.at < SNAPSHOT_MS) return hit.snap;
    const repo = await this.gh.request<GhRepo>(`/repos/${full}`);
    const branch = repo.default_branch;
    let entries: TreeEntry[] = [];
    let truncated = false;
    try {
      const tree = await this.gh.request<{ tree: TreeEntry[]; truncated: boolean }>(`/repos/${full}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
      entries = tree.tree;
      truncated = tree.truncated;
    } catch (e) {
      if (!(e instanceof HttpException && e.getStatus() === 409)) throw e; // 409: an empty repository has no tree
    }
    const lensEntry = entries.find((e) => e.type === 'blob' && e.path === LENS_MD);
    let decl: LensDeclaration | null = null;
    let problems: LensProblem[] = [];
    let lensText: string | null = null;
    if (lensEntry) {
      lensText = (await this.readBlobs(full, branch, new Map([[LENS_MD, lensEntry.sha]]))).get(LENS_MD) ?? '';
      const parsed = parseLensMd(lensText);
      if (parsed.ok) decl = parsed.declaration;
      else problems = parsed.problems;
    }
    const md = new Map<string, { sha: string; size: number }>();
    for (const e of entries) {
      if (e.type !== 'blob' || !/\.md$/i.test(e.path)) continue;
      if (decl && !classify(decl, e.path)) continue; // ignored by LENS.md
      md.set(e.path, { sha: e.sha, size: e.size ?? 0 });
    }
    const blobs = entries.filter((e) => e.type === 'blob').map((e) => e.path);
    // An onboarded repository whose Lens words are older than this release gets a refresh offer (M7).
    let lensOutdated = false;
    if (lensText !== null) {
      const roots = rootAgentDocs(blobs.filter((p) => md.has(p)));
      const texts = await this.readBlobs(full, branch, new Map(roots.map((p) => [p, md.get(p)!.sha])));
      lensOutdated = isOutdated(lensText, roots.map((p) => ({ path: p, text: texts.get(p) ?? '' })));
    }
    const snap: Snapshot = { full: repo.full_name, repo, branch, md, truncated, onboarded: !!lensEntry, decl, problems, agentDocs: agentDocs(blobs), empty: blobs.length === 0, lensOutdated };
    this.snapshots.set(key, { at: Date.now(), snap });
    return snap;
  }

  facts(s: Snapshot): RepoFacts {
    return {
      owner: s.repo.owner.login,
      name: s.repo.name,
      fullName: s.repo.full_name,
      description: s.repo.description,
      private: s.repo.private,
      defaultBranch: s.branch,
      pushedAt: s.repo.pushed_at,
      url: s.repo.html_url,
      markdownCount: s.md.size,
      onboarded: s.onboarded,
      valid: s.onboarded && !!s.decl,
      problems: s.problems,
      truncated: s.truncated,
      agentDocs: s.agentDocs,
      empty: s.empty,
      lensOutdated: s.lensOutdated,
    };
  }

  /**
   * File texts by blob SHA. A SHA names its content, so cached texts are never stale. Misses are read one
   * GraphQL request per directory, so a folder of a hundred decisions costs one call, not a hundred.
   */
  async readBlobs(full: string, branch: string, wanted: Map<string, string>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const missing = new Map<string, string[]>();
    for (const [path, sha] of wanted) {
      const hit = this.blobs.get(sha);
      if (hit !== undefined) out.set(path, hit);
      else {
        const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
        missing.set(dir, [...(missing.get(dir) ?? []), path]);
      }
    }
    const [owner, name] = full.split('/');
    for (const [dir, paths] of missing) {
      const res = await this.gh.graphql<DirBlobs>(
        'query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){... on Tree{entries{path oid object{... on Blob{text}}}}}}}',
        { owner, name, expr: `${branch}:${dir}` },
      );
      const byPath = new Map((res.data.repository?.object?.entries ?? []).map((e) => [e.path, e]));
      for (const p of paths) {
        const e = byPath.get(p);
        const text = e?.object?.text ?? '';
        if (e && e.oid === wanted.get(p)) this.remember(e.oid, text);
        out.set(p, text);
      }
    }
    return out;
  }

  private remember(sha: string, text: string) {
    if (this.blobs.size >= BLOB_CACHE_MAX) this.blobs.delete(this.blobs.keys().next().value!);
    this.blobs.set(sha, text);
  }

  /** Every item of the given collections (all of them when omitted), read through the declaration. */
  async items(s: Snapshot, collections?: Set<string>): Promise<Item[]> {
    if (!s.decl) return [];
    const wanted = new Map<string, string>();
    const kinds = new Map<string, string>();
    for (const [path, f] of s.md) {
      const k = classify(s.decl, path);
      if (k?.kind !== 'item' || (collections && !collections.has(k.collection))) continue;
      wanted.set(path, f.sha);
      kinds.set(path, k.collection);
    }
    const texts = await this.readBlobs(s.full, s.branch, wanted);
    return [...wanted.keys()].map((path) => toItem(s.decl!, s.decl!.collections.find((c) => c.id === kinds.get(path))!, path, texts.get(path) ?? ''));
  }

  /** The landing card: the always-available facts, then the widgets LENS.md declares (D-037). */
  async card(full: string): Promise<{ access: boolean; installUrl: string | null; repo: RepoFacts | null; project: LensDeclaration['project'] | null; widgets: WidgetResult[] }> {
    const a = await this.access(full);
    if (!a.ok) return { access: false, installUrl: a.installUrl, repo: null, project: null, widgets: [] };
    const s = await this.snapshot(full);
    if (!s.decl) return { access: true, installUrl: null, repo: this.facts(s), project: null, widgets: [] };
    const used = new Set(s.decl.landing.widgets.flatMap((w) => ('collection' in w ? [w.collection] : [])));
    const items = await this.items(s, used);
    return { access: true, installUrl: null, repo: this.facts(s), project: s.decl.project, widgets: evaluateWidgets(s.decl, items, [...s.md.keys()]) };
  }

  /** The project tree: folders, then files classified by LENS.md, items with their declared title and badges. */
  async tree(full: string, fresh = false): Promise<{ repo: RepoFacts; project: LensDeclaration['project'] | null; tree: TreeFolder; pending: PendingProposal[] }> {
    await this.requireAccess(full);
    const s = await this.snapshot(full, fresh);
    const [items, pending] = await Promise.all([this.items(s), this.pending(s.full)]);
    const byPath = new Map(items.map((i) => [i.path, i]));
    const waiting = new Map<string, number[]>();
    for (const p of pending) for (const path of p.paths) waiting.set(path, [...(waiting.get(path) ?? []), p.number]);
    const tree = buildTree([...s.md.keys()], s.decl);
    const annotate = (f: TreeFolder) => {
      for (const n of f.children) {
        if (n.type === 'folder') annotate(n);
        else {
          const out = n as TreeFileOut;
          const item = byPath.get(n.path);
          if (item) Object.assign(out, { key: item.key, title: item.title, badges: item.badges });
          if (waiting.has(n.path)) out.pending = waiting.get(n.path);
        }
      }
    };
    annotate(tree);
    return { repo: this.facts(s), project: s.decl?.project ?? null, tree, pending };
  }

  /** One document: its text, what LENS.md says it is, its fields and relations, and what may be changed. */
  async file(full: string, path: string) {
    await this.requireAccess(full);
    const s = await this.snapshot(full);
    const f = s.md.get(path);
    if (!f) throw new NotFoundException(`${path} is not a Markdown file Lens shows in this repository`);
    const text = (await this.readBlobs(s.full, s.branch, new Map([[path, f.sha]]))).get(path) ?? '';
    const kind: FileKind = s.decl ? classify(s.decl, path)! : { kind: 'undeclared' };
    const rights = editRights(s.decl, path);
    // A leading --- block is metadata on any Markdown file (GitHub shows it as a table, not text). For an item the
    // collection's mode reads it; for any other file it is set apart as is, never parsed.
    const body = rights.collection ? readFrontMatter(text, rights.collection.frontMatter).body : text.replace(LEADING_BLOCK, '');
    const frontMatter = text.length > body.length ? text.slice(0, text.length - body.length) : null;
    const headings = [...body.matchAll(/^(#{1,6})\s+(.+)$/gm)].slice(0, 200).map((m) => ({ level: m[1].length, text: m[2].trim() }));
    const file = {
      ...fileCore(path, f.size),
      title: headings.find((h) => h.level === 1)?.text ?? path.split('/').pop()!,
      words: body.split(/\s+/).filter(Boolean).length,
      headings,
    };

    let item: (Item & { relations: { field: string; label: string; items: { key: string; path: string | null; title: string }[] }[] }) | null = null;
    let form: { field: string; control: string; value: unknown; options: { name: string; label: string; color: string }[] | null; locked: boolean; lockedBy: string | null }[] | null = null;
    if (rights.collection && s.decl) {
      const c = rights.collection;
      const all = c.relations?.length || c.edit.form?.some((f) => f.control === 'refs') ? await this.items(s, new Set([c.id])) : [];
      const base = toItem(s.decl, c, path, text);
      const relations = (c.relations ?? []).map((r) => ({
        field: r.field,
        label: r.label,
        items: ([] as string[]).concat((base.fields[r.field] as string[] | null) ?? []).map((key) => {
          const hit = all.find((i) => i.key === key);
          return { key, path: hit?.path ?? null, title: hit?.title ?? key };
        }),
      }));
      item = { ...base, relations };
      const ctx = { doc: base.fields, file: fileCore(path), project: { ...s.decl.project } };
      form = (c.edit.form ?? []).map((ff) => {
        const vocab = c.fields[ff.field]?.vocabulary;
        const lock = ff.lockedWhen ? toText(resolve(ff.lockedWhen, ctx)) : '';
        return {
          field: ff.field,
          control: ff.control,
          value: base.fields[ff.field],
          // A select offers the field's vocabulary; a refs control offers the other items of this collection.
          options:
            ff.control === 'refs'
              ? all.filter((i) => i.key !== base.key).map((i) => ({ name: i.key, label: i.title, color: 'stone' }))
              : vocab
                ? Object.entries(s.decl!.vocabularies[vocab]).map(([name, e]) => ({ name, label: e.label ?? name, color: e.color }))
                : null,
          locked: !!lock,
          lockedBy: lock || null,
        };
      });
    }
    const pending = (await this.pending(s.full)).filter((p) => p.paths.includes(path));
    return {
      path,
      sha: f.sha,
      url: `${s.repo.html_url}/blob/${encodeURIComponent(s.branch)}/${path.split('/').map(encodeURIComponent).join('/')}`,
      kind,
      /** What LENS.md calls this file: its collection's label, its document label or role, or null when undeclared. */
      kindLabel: rights.collection ? rights.collection.label : kind.kind === 'document' ? (kind.label ?? kind.role ?? null) : null,
      text,
      /** The text without front matter, for reading. */
      body,
      /** The leading --- block, verbatim, or null. */
      frontMatter,
      file,
      item,
      edit: { text: rights.text, form },
      pending,
    };
  }

  /**
   * What Analyze reads (D-029): one document as LENS.md describes it, and for an item every item of its
   * collection, so checks can resolve declared refs and "Find conflicts" can compare. Nothing else is assumed.
   */
  async analysisInput(full: string, path: string): Promise<{ doc: AnalysedDoc; ctx: CheckContext; peers: AnalysedDoc[] | null }> {
    await this.requireAccess(full);
    const s = await this.snapshot(full);
    if (!s.md.has(path)) throw new NotFoundException(`${path} is not a Markdown file Lens shows in this repository`);
    const decl = s.decl;
    const c = editRights(decl, path).collection;
    const paths = c && decl ? [...s.md.keys()].filter((p) => { const k = classify(decl, p); return k?.kind === 'item' && k.collection === c.id; }) : [path];
    const texts = await this.readBlobs(s.full, s.branch, new Map(paths.map((p) => [p, s.md.get(p)!.sha])));
    const docs = paths.map((p) => this.toDoc(s, p, texts.get(p) ?? '', c));
    const doc = docs.find((d) => d.path === path)!;
    const ctx: CheckContext = { paths: new Set(s.md.keys()), keys: null, missingFields: [], unknownValues: [] };
    if (c && decl) {
      ctx.keys = new Set(docs.flatMap((d) => (d.key ? [d.key] : [])));
      const { fields } = toItem(decl, c, path, texts.get(path) ?? '');
      for (const [name, f] of Object.entries(c.fields)) {
        const v = fields[name];
        if (!truthy(v)) ctx.missingFields.push(name);
        else if (f.vocabulary && typeof v === 'object' && v && 'name' in v && !Object.hasOwn(decl.vocabularies[f.vocabulary] ?? {}, v.name)) ctx.unknownValues.push(`${name}: ${v.name}`);
      }
    }
    return { doc, ctx, peers: c ? docs : null };
  }

  /**
   * What "Analyze repository" reads (D-054): every Markdown file Lens shows, with its text and what LENS.md declares
   * it to be, the agent docs (D-048) and LENS.md. Nothing else is assumed.
   */
  async repoAnalysisInput(full: string): Promise<RepoInput> {
    await this.requireAccess(full);
    const s = await this.snapshot(full);
    const files = await this.allTexts(s);
    const docs = files.map(({ path, text }): RepoDoc => {
      const body = text.replace(LEADING_BLOCK, '');
      const k = s.decl ? classify(s.decl, path) : null;
      return {
        path,
        title: body.match(/^#\s+(.+)$/m)?.[1].trim() ?? path.split('/').pop()!,
        declaredAs: k && k.kind !== 'undeclared' ? k.kind : 'undeclared',
        body,
        agent: isMarkdownAgentDoc(path),
      };
    });
    const lensMd = files.find((f) => f.path === LENS_MD)?.text ?? null;
    return { full: s.full, docs, agentDocs: s.agentDocs, onboarded: s.onboarded, valid: s.onboarded && !!s.decl, lensMd, truncated: s.truncated };
  }

  private toDoc(s: Snapshot, path: string, text: string, c: Collection | null): AnalysedDoc {
    const heading = (body: string) => body.match(/^#\s+(.+)$/m)?.[1].trim() ?? path.split('/').pop()!;
    if (c && s.decl) {
      const it = toItem(s.decl, c, path, text);
      const { body } = readFrontMatter(text, c.frontMatter);
      return {
        path,
        key: it.key,
        title: it.title,
        kind: c.item ?? c.label,
        facts: Object.entries(it.fields).filter(([, v]) => truthy(v)).slice(0, 20).map(([k, v]) => `${k}: ${toText(v).slice(0, 200)}`),
        body,
        badges: it.badges,
        refs: Object.entries(c.fields).filter(([, f]) => f.type === 'refs').flatMap(([n]) => ([] as string[]).concat((it.fields[n] as string[] | null) ?? [])),
      };
    }
    const k = s.decl ? classify(s.decl, path) : null;
    const kind = k?.kind === 'document' ? (k.label ?? k.role ?? 'document') : 'document';
    return { path, key: null, title: heading(text), kind, facts: [], body: text, badges: [], refs: [] };
  }

  /**
   * Lens's pull requests waiting in a repository: opened by the App, from a `lens/` branch in the repository
   * itself (D-024). GitHub is the only record; a failure here never fails the screen.
   */
  async pending(full: string): Promise<PendingProposal[]> {
    try {
      const author = this.gh.appLogin?.toLowerCase();
      const prs = await this.gh.paginate<{ number: number; html_url: string; title: string; head: { ref: string; repo: { full_name: string } | null }; user: { login: string } | null }>(
        `/repos/${full}/pulls?state=open`,
      );
      const mine = prs
        .filter((p) => p.head.ref.startsWith('lens/') && p.head.repo?.full_name.toLowerCase() === full.toLowerCase() && (!author || p.user?.login.toLowerCase() === author))
        .slice(0, MAX_PENDING_PRS);
      return await Promise.all(
        mine.map(async (p) => ({
          number: p.number,
          url: p.html_url,
          title: p.title,
          paths: (await this.gh.paginate<{ filename: string; previous_filename?: string }>(`/repos/${full}/pulls/${p.number}/files`)).flatMap((x) =>
            x.previous_filename ? [x.filename, x.previous_filename] : [x.filename],
          ),
        })),
      );
    } catch {
      return [];
    }
  }

  /**
   * "Propose changes" (D-036): one commit on a new `lens/` branch and a pull request, both by the GitHub App.
   * The branch is created only after the commit exists, so a failure leaves nothing half-written.
   */
  /**
   * The exact commit a proposal would make, without writing anything: every file before and after, after the same
   * checks as a real proposal. "Propose changes" shows it as the diff to review (D-036).
   */
  async preview(full: string, input: { changes?: unknown }) {
    const { s, plan, texts } = await this.plan(full, input);
    const before = (p: string) => (s.md.has(p) ? (texts.get(p) ?? '') : null);
    return {
      summary: plan.summary,
      files: [...plan.upserts.map((f) => ({ path: f.path, before: before(f.path), after: f.content })), ...plan.deletes.map((p) => ({ path: p, before: before(p), after: null }))],
    };
  }

  private async plan(full: string, input: { changes?: unknown }) {
    const a = await this.requireAccess(full);
    const s = await this.snapshot(full, true);
    const changes = (Array.isArray(input?.changes) ? input.changes : []) as Change[];
    const needed = new Map<string, string>();
    for (const ch of changes) {
      for (const p of [ch?.path, (ch as { to?: unknown })?.to]) if (typeof p === 'string' && s.md.has(p)) needed.set(p, s.md.get(p)!.sha);
      const idx = ch?.op === 'fields' && typeof ch.path === 'string' ? editRights(s.decl, ch.path).collection?.index?.path : undefined;
      if (idx && s.md.has(idx)) needed.set(idx, s.md.get(idx)!.sha);
    }
    const texts = await this.readBlobs(s.full, s.branch, needed);
    // A refs control may only point at items that exist, so load the keys of the collections those forms belong to.
    const refCollections = new Set(
      changes.flatMap((ch) => {
        const c = ch?.op === 'fields' && typeof ch.path === 'string' ? editRights(s.decl, ch.path).collection : null;
        return c?.edit.form?.some((f) => f.control === 'refs') ? [c.id] : [];
      }),
    );
    const keys = new Map<string, Set<string>>();
    if (refCollections.size) for (const i of await this.items(s, refCollections)) keys.set(i.collection, (keys.get(i.collection) ?? new Set<string>()).add(i.key));
    let plan;
    try {
      plan = planProposal(s.decl, { sha: new Map([...s.md].map(([p, f]) => [p, f.sha])), text: texts, keys }, changes);
    } catch (e) {
      if (e instanceof ProposalError) throw new HttpException({ statusCode: e.status, message: e.message }, e.status);
      throw e;
    }
    return { a, s, plan, texts };
  }

  async propose(full: string, input: { title?: unknown; description?: unknown; changes?: unknown }, proposedBy: string | null) {
    const { a, s, plan } = await this.plan(full, input);
    return this.openPr(s, a.installation!, plan, { title: input.title, description: input.description, proposedBy });
  }

  /** Every Markdown file Lens shows, with its text: what onboarding reads. */
  private async allTexts(s: Snapshot) {
    const texts = await this.readBlobs(s.full, s.branch, new Map([...s.md].map(([p, f]) => [p, f.sha])));
    return [...s.md.keys()].map((path) => ({ path, text: texts.get(path) ?? '' }));
  }

  /** Onboarding, or a Lens release's refresh of its own words (D-034, D-048): what it would write. */
  private async onboardingPlan(full: string) {
    const a = await this.requireAccess(full);
    const s = await this.snapshot(full, true);
    if (s.empty) throw new HttpException({ statusCode: 409, message: 'This repository is empty: push something first' }, 409);
    const files = await this.allTexts(s);
    const lensMd = files.find((f) => f.path === LENS_MD)?.text ?? null;
    try {
      return { a, s, files, plan: planOnboarding({ name: s.repo.name, description: s.repo.description, files, lensMd }) };
    } catch (e) {
      if (e instanceof ProposalError) throw new HttpException({ statusCode: e.status, message: e.message }, e.status);
      throw e;
    }
  }

  /** The onboarding pull request's exact files, before and after, and what was inferred. Writes nothing. */
  async previewOnboarding(full: string) {
    const { files, plan } = await this.onboardingPlan(full);
    const before = new Map(files.map((f) => [f.path, f.text]));
    return {
      kind: plan.kind,
      summary: plan.summary,
      collections: plan.inference?.collections ?? [],
      documents: plan.inference?.documents ?? null,
      files: plan.upserts.map((u) => ({ path: u.path, before: before.get(u.path) ?? null, after: u.content })),
    };
  }

  /** Opens the onboarding (or refresh) pull request, as the App, only when a person asks for it (M7). */
  async onboard(full: string, proposedBy: string | null) {
    const { a, s, plan } = await this.onboardingPlan(full);
    const title = plan.kind === 'onboard' ? 'Onboard to Lens: add LENS.md' : "Update Lens's words in LENS.md and the agent docs";
    return this.openPr(s, a.installation!, { upserts: plan.upserts, deletes: [], summary: plan.summary }, { title, proposedBy });
  }

  /** One commit, then the lens/ branch, then the pull request, all as the App (D-010, D-034). */
  private async openPr(
    s: Snapshot,
    installation: number,
    plan: { upserts: { path: string; content: string }[]; deletes: string[]; summary: string[] },
    opts: { title?: unknown; description?: unknown; proposedBy: string | null },
  ) {
    for (const p of [...plan.upserts.map((u) => u.path), ...plan.deletes]) checkMdPath(p); // Markdown only, always (D-034)
    const token = await this.gh.installationToken(installation);
    const req = <T>(path: string, init?: RequestInit) => this.gh.request<T>(path, init, token);
    const head = await req<{ object: { sha: string } }>(`/repos/${s.full}/git/ref/heads/${encodeURIComponent(s.branch)}`);
    const baseCommit = await req<{ tree: { sha: string } }>(`/repos/${s.full}/git/commits/${head.object.sha}`);
    const tree = await req<{ sha: string }>(`/repos/${s.full}/git/trees`, {
      method: 'POST',
      body: JSON.stringify({
        base_tree: baseCommit.tree.sha,
        tree: [
          ...plan.upserts.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
          ...plan.deletes.map((p) => ({ path: p, mode: '100644', type: 'blob', sha: null })),
        ],
      }),
    });
    const title =
      typeof opts.title === 'string' && opts.title.trim()
        ? inertText(opts.title, 100)
        : inertText(plan.summary[0] + (plan.summary.length > 1 ? ` and ${plan.summary.length - 1} more` : ''), 100);
    const by = opts.proposedBy ? ` by ${codeSpan(opts.proposedBy, 40)}` : '';
    const commit = await req<{ sha: string }>(`/repos/${s.full}/git/commits`, {
      method: 'POST',
      body: JSON.stringify({ message: `${title}\n\nProposed in Lens${opts.proposedBy ? ` by ${opts.proposedBy}` : ''}.`, tree: tree.sha, parents: [head.object.sha] }),
    });
    const branch = `lens/${slug(title)}-${Date.now().toString(36)}`;
    await req(`/repos/${s.full}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }) });
    const description = typeof opts.description === 'string' ? inertText(opts.description, 1000) : '';
    const pr = await req<{ html_url: string; number: number }>(`/repos/${s.full}/pulls`, {
      method: 'POST',
      body: JSON.stringify({
        title,
        head: branch,
        base: s.branch,
        body: [
          `Proposed in Lens${by}.`,
          ...(description ? ['', description] : []),
          '',
          ...plan.summary.map((l) => `- ${codeSpan(l)}`),
          '',
          '_Lens changes Markdown files only, by pull request. Merge it to apply the change._',
        ].join('\n'),
      }),
    });
    this.snapshots.delete(s.full.toLowerCase());
    return { url: pr.html_url, number: pr.number, branch, files: [...plan.upserts.map((f) => f.path), ...plan.deletes] };
  }
}

/** A short, safe branch-name part from a title. */
export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '') || 'change';
