import type { ShownBadge } from '../lens/evaluate.js';

export type Verdict = 'pass' | 'warn' | 'fail';

/**
 * One Markdown document as Analyze sees it. Built from the file and LENS.md only: Lens never assumes how a
 * repository writes its docs (D-033), so nothing here names a layout, a status or an ID format.
 */
export interface AnalysedDoc {
  path: string;
  /** The item's key when a collection declares it, else null. */
  key: string | null;
  title: string;
  /** What LENS.md calls it: the collection's item word ("decision"), a document label or role, or "document". */
  kind: string;
  /** Declared fields as `name: value` lines, for the model's context. Empty for documents. */
  facts: string[];
  /** The text without front matter. */
  body: string;
  badges: ShownBadge[];
  /** Keys this item points at through a declared `refs` field (relations). */
  refs: string[];
}

export interface PracticeFinding {
  practice: string;
  verdict: Verdict;
  note: string;
}

export interface Analysis {
  path: string;
  engine: string;
  score: number;
  /** One or two plain sentences on what the document says. */
  gist: string;
  /** Who wrote `gist`: 'ai', or 'rules' when the built-in rules picked it from the text. Never a model name (D-028). */
  gistBy: string;
  /** What the checks found. */
  summary: string;
  practices: PracticeFinding[];
  generatedAt: string;
}

/** What "Analyze repository" judges (D-054). Lens's own headings for its findings, not a layout of anyone's docs. */
export const REPO_AREAS = ['clarity', 'structure', 'ai-practice', 'context'] as const;
export type RepoArea = (typeof REPO_AREAS)[number];

export interface RepoFinding extends PracticeFinding {
  area: RepoArea;
}

/** One Markdown file as "Analyze repository" sees it: its text and what LENS.md declares it to be, nothing else (D-033). */
export interface RepoDoc {
  path: string;
  title: string;
  /** Whether LENS.md declares it; 'undeclared' too when there is no valid LENS.md. */
  declaredAs: 'item' | 'document' | 'undeclared';
  /** The text without a leading front-matter block. */
  body: string;
  /** A Markdown agent doc (D-048). */
  agent: boolean;
}

/** What "Analyze repository" reads (D-054): every Markdown file Lens shows, the agent docs, and LENS.md. */
export interface RepoInput {
  full: string;
  docs: RepoDoc[];
  /** Agent docs and folders of every vendor, Markdown or not (D-048). */
  agentDocs: string[];
  onboarded: boolean;
  /** LENS.md parses and validates. */
  valid: boolean;
  lensMd: string | null;
  /** GitHub cut the file list short. */
  truncated: boolean;
}

export interface RepoAnalysis {
  repo: string;
  engine: string;
  score: number;
  /** What the docs cover, written by AI; empty when no model answered. */
  gist: string;
  gistBy: string;
  summary: string;
  practices: RepoFinding[];
  generatedAt: string;
}

export interface ConflictFinding {
  path: string;
  key: string | null;
  title: string;
  badges: ShownBadge[];
  kind: 'contradiction' | 'overlap';
  severity: 'high' | 'medium' | 'low';
  reason: string;
}

/** Conflicts with the other items of the same collection, found only when asked for (D-029). */
export interface Conflicts {
  path: string;
  /** 'ai', or 'heuristic' for the built-in rules. Never a model name (D-028). */
  engine: string;
  conflicts: ConflictFinding[];
  generatedAt: string;
}
