/** Shapes the API returns. The UI paints them; it never reads or parses a repository's docs itself (D-037). */

/** A design token name from the shared design system (LENS_FORMAT §2.2). Painted as var(--<color>). */
export type Color = 'blue' | 'mint' | 'sun' | 'lilac' | 'rose' | 'tangerine' | 'stone' | 'stone-soft';

export interface Badge {
  text: string;
  color: Color;
}

export interface LensProblem {
  path: string;
  message: string;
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

export interface Project {
  name?: string;
  summary?: string;
}

export type Widget =
  | { type: 'distribution'; label: string; total: number; segments: { name: string; label: string; color: Color; hint: string | null; count: number }[] }
  | { type: 'count'; label: string; count: number }
  | { type: 'latest'; label: string; text: string | null; path: string | null }
  | { type: 'documents'; label: string; documents: { path: string; label: string; role: string | null }[] };

export interface RepoCard {
  access: boolean;
  installUrl: string | null;
  repo: RepoFacts | null;
  project: Project | null;
  widgets: Widget[];
}

/** One card of a batch (D-055): the card, the error its own request would have had, or neither when it ran out of time. */
export interface BatchCard {
  repo: string;
  card?: RepoCard;
  error?: { status: number; body: { message: string; detail?: string } };
}

export type FileKind = { kind: 'item'; collection: string } | { kind: 'document'; label?: string; role?: string; edit: 'text' | 'none' } | { kind: 'undeclared' };

export type TreeFile = { type: 'file'; name: string; path: string; title?: string; key?: string; badges?: Badge[]; pending?: number[] } & FileKind;
export interface TreeFolder {
  type: 'folder';
  name: string;
  path: string;
  children: TreeNode[];
}
export type TreeNode = TreeFolder | TreeFile;

export interface PendingProposal {
  number: number;
  url: string;
  title: string;
  paths: string[];
}

export interface RepoTree {
  repo: RepoFacts;
  project: Project | null;
  tree: TreeFolder;
  pending: PendingProposal[];
}

export interface VocabOption {
  name: string;
  label: string;
  color: Color;
}

export interface FormControl {
  field: string;
  control: 'select' | 'text' | 'date' | 'list' | 'refs';
  value: unknown;
  options: VocabOption[] | null;
  locked: boolean;
  lockedBy: string | null;
}

export interface FileItem {
  collection: string;
  path: string;
  key: string;
  title: string;
  subtitle: string | null;
  badges: Badge[];
  fields: Record<string, unknown>;
  relations: { field: string; label: string; items: { key: string; path: string | null; title: string }[] }[];
}

export interface RepoFile {
  path: string;
  sha: string;
  url: string;
  kind: FileKind;
  /** What LENS.md calls this file (collection label, document label or role); null when undeclared. */
  kindLabel: string | null;
  text: string;
  body: string;
  /** The leading --- block, verbatim, or null. */
  frontMatter: string | null;
  file: { title: string; words: number; headings: { level: number; text: string }[]; dir: string; name: string };
  item: FileItem | null;
  edit: { text: boolean; form: FormControl[] | null };
  pending: PendingProposal[];
}

export type Change =
  | { op: 'edit'; path: string; text: string; baseSha: string }
  | { op: 'create'; path: string; text: string }
  | { op: 'rename'; path: string; to: string; text?: string; baseSha: string }
  | { op: 'delete'; path: string; baseSha: string }
  | { op: 'fields'; path: string; values: Record<string, unknown>; baseSha: string; body?: string };

export interface ProposalPreview {
  summary: string[];
  files: { path: string; before: string | null; after: string | null }[];
}

/** What onboarding (or a Lens release's refresh) would write, and what it inferred (M7). */
export interface OnboardingPreview {
  kind: 'onboard' | 'refresh';
  summary: string[];
  collections: { id: string; label: string; match: string; count: number; fields: string[]; index: string | null }[];
  documents: number | null;
  files: { path: string; before: string | null; after: string | null }[];
}

export interface ProposalPr {
  url: string;
  number: number;
  branch: string;
  files: string[];
}

export interface RepoSummary {
  owner: string;
  name: string;
  fullName: string;
  private: boolean;
  description: string | null;
  language: string | null;
  pushedAt: string;
  url: string;
  archived: boolean;
  fork: boolean;
  appAccess: boolean;
}

export interface RepoOwner {
  login: string;
  type: 'user' | 'org';
  avatarUrl: string;
}

export interface RepoList {
  owners: RepoOwner[];
  appConfigured: boolean;
  installUrl: string | null;
  repos: RepoSummary[];
}

export interface PracticeFinding {
  /** Set on a repository analysis: the area the check belongs to (D-054). */
  area?: string;
  practice: string;
  verdict: 'pass' | 'warn' | 'fail';
  note: string;
}

export interface Analysis {
  path: string;
  engine: string;
  score: number;
  /** One or two plain sentences on what the document says. */
  gist: string;
  /** 'ai', or 'rules' when the built-in rules picked the sentence. The model is never named (D-028). */
  gistBy: string;
  summary: string;
  practices: PracticeFinding[];
  generatedAt: string;
}

/** The four areas "Analyze repository" judges (D-054). */
export type RepoArea = 'clarity' | 'structure' | 'ai-practice' | 'context';

export interface RepoAnalysis {
  repo: string;
  engine: string;
  score: number;
  /** What the docs cover, written by AI; empty when no model answered. */
  gist: string;
  gistBy: string;
  summary: string;
  practices: (PracticeFinding & { area: RepoArea })[];
  generatedAt: string;
}

export interface ConflictFinding {
  path: string;
  key: string | null;
  title: string;
  badges: Badge[];
  kind: 'contradiction' | 'overlap';
  severity: 'high' | 'medium' | 'low';
  reason: string;
}

/** Conflicts within the item's collection, fetched only when the user asks (D-029). */
export interface Conflicts {
  path: string;
  /** 'ai', or 'heuristic' for the built-in rules. */
  engine: string;
  conflicts: ConflictFinding[];
  generatedAt: string;
}
