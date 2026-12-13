import type { AnalysedDoc, Analysis, ConflictFinding, PracticeFinding } from './analysis.model.js';
import { gistOf } from './gist.js';
import { redactSecrets } from './untrusted.js';

/**
 * The built-in rules behind Analyze (D-011, D-029), for any Markdown document. Lens never assumes how a
 * repository writes its docs (D-033): these checks read only the text itself and what LENS.md declares
 * (fields, vocabularies, refs). Nothing here knows a heading, a status name or an ID format.
 */

export interface CheckContext {
  /** Every Markdown path Lens shows in the repository, to resolve relative links. */
  paths: Set<string>;
  /** Keys of the items in the same collection, to resolve declared refs. Null for documents. */
  keys: Set<string> | null;
  /** Declared fields of this item that have no value. */
  missingFields: string[];
  /** Declared vocabulary fields whose value the vocabulary does not list, as `field: value`. */
  unknownValues: string[];
}

const STOP = new Set(
  'the a an and or of to in on for with by is are be as at it its this that from no not never only per via into than then use uses using we our all any can may must should will one two three new'.split(' '),
);

const words = (s: string) =>
  s.toLowerCase().replace(/[`*_#>[\]()|]/g, ' ').split(/[^a-z0-9֐-׿-]+/).filter((w) => w.length > 2 && !STOP.has(w));

function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter || 1);
}

/** Words the text explicitly rules out: "no X", "never X", "not X", "instead of X", "avoid X". */
function negated(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/\b(?:no|never|not|without|instead of|rejected|drop|avoid)\s+([a-z0-9-]{3,})/g)) {
    if (!STOP.has(m[1])) out.add(m[1]);
  }
  return out;
}

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to dashes. */
export function slugOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

/** Resolves a relative link against the document's folder; null when it leaves the repository. */
export function resolveLink(from: string, href: string): string | null {
  const parts = from.split('/').slice(0, -1);
  for (const seg of href.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

/** A relative link in a document: its href, and the Markdown path it points at (null for a same-file anchor, '' for a path that cannot exist). */
interface MdLink { href: string; path: string | null; anchor: string | undefined }

/** Relative links to Markdown files and headings in the text. Code is not a link; external and non-Markdown targets are skipped. */
function mdLinks(doc: Pick<AnalysedDoc, 'path' | 'body'>, body = codeless(doc.body)): MdLink[] {
  const out: MdLink[] = [];
  for (const m of body.matchAll(/\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const href = m[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) continue; // external
    const [target, anchor] = href.split('#');
    if (!target) {
      if (anchor) out.push({ href, path: null, anchor });
      continue;
    }
    if (!/\.md$/i.test(target)) continue; // Lens sees only Markdown files, so other targets are not checked
    let path: string | null;
    try {
      path = target.startsWith('/') ? target.slice(1) : resolveLink(doc.path, decodeURIComponent(target));
    } catch {
      path = ''; // a malformed %-escape: broken
    }
    out.push({ href, path: path ?? '', anchor });
  }
  return out;
}

const codeless = (body: string) => body.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');

/** The Markdown paths a document links to, whether or not they exist. */
export function linkedPaths(doc: Pick<AnalysedDoc, 'path' | 'body'>): string[] {
  return [...new Set(mdLinks(doc).flatMap((l) => (l.path ? [l.path] : [])))];
}

/** Links in the text that point at a Markdown file or heading that does not exist. */
export function brokenLinks(doc: Pick<AnalysedDoc, 'path' | 'body'>, paths: Set<string>): string[] {
  const body = codeless(doc.body);
  const anchors = new Set([...body.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => slugOf(m[1])));
  const out = new Set<string>();
  for (const l of mdLinks(doc, body)) {
    if (l.path === null) {
      let a: string;
      try {
        a = decodeURIComponent(l.anchor!).toLowerCase();
      } catch {
        a = l.anchor!.toLowerCase();
      }
      if (!anchors.has(a)) out.add(l.href);
    } else if (!l.path || !paths.has(l.path)) out.add(l.href);
  }
  return [...out].slice(0, 8);
}

const SMELLS: [RegExp, string][] = [
  [/hard-?cod(e|ed)\s+(secret|key|password|token|credential)/i, 'Hard-coded credentials. Keep secrets in a secret store or a git-ignored env file.'],
  [/(commit|check in|store)\w*\s+(the\s+)?(\.env|secret|api key|password)s?\s+(in|to)\s+(git|the repo)/i, 'Secrets committed to git.'],
  [/\b(skip|no|without)\s+(unit\s+)?tests?\b/i, 'Ships without tests. Keep at least a smoke or regression test.'],
  [/\bpush(ing)?\s+(directly\s+)?to\s+main\b(?![^.]*\bnot\b)/i, 'Pushes directly to main. Prefer short-lived branches and pull requests.'],
  [/\b(md5|sha-?1)\b.*\bpassword/i, 'Weak password hashing. Use argon2, bcrypt or scrypt.'],
  [/\bmanual(ly)?\s+deploy/i, 'Manual deploys. Automate them through CI/CD.'],
  [/\bno\s+(logging|monitoring|observability|alerts?)\b/i, 'No observability. Add logs, metrics and alerts for failures.'],
  [/\bdisable\w*\s+(ssl|tls|https|cors|csrf|auth)/i, 'Turns off a security control.'],
];

function checkPractices(doc: AnalysedDoc, ctx: CheckContext): PracticeFinding[] {
  const b = doc.body;
  const out: PracticeFinding[] = [];
  const add = (practice: string, ok: boolean | 'warn', note: string) => out.push({ practice, verdict: ok === 'warn' ? 'warn' : ok ? 'pass' : 'fail', note });

  const headings = [...b.matchAll(/^#{1,6}\s+.+$/gm)].length;
  const n = b.split(/\s+/).filter(Boolean).length;

  const titled = /^#\s+\S/m.test(b) || doc.title.trim() !== doc.path.split('/').pop();
  add('Has a title', titled ? true : 'warn', titled ? `Titled “${doc.title}”.` : 'Add a “# ” heading so readers and tools know what this is.');

  const structured = n < 400 || headings >= 2;
  add('Structured with headings', structured ? true : 'warn', structured ? 'Easy to scan.' : `${n} words under ${headings} heading${headings === 1 ? '' : 's'}. Split it into sections.`);

  add('Focused and readable', n < 40 ? 'warn' : n > 4000 ? 'warn' : true, n < 40 ? 'Very short. Is the substance recorded somewhere else?' : n > 4000 ? `Long (${n} words). Consider splitting it.` : `${n} words.`);

  const broken = brokenLinks(doc, ctx.paths);
  add('Links resolve', broken.length === 0, broken.length ? `Points to ${broken.join(', ')}, which ${broken.length === 1 ? 'does' : 'do'} not exist.` : 'Every link to a Markdown file or heading exists.');

  if (ctx.keys) {
    const missing = doc.refs.filter((r) => !ctx.keys!.has(r));
    add('References resolve', missing.length === 0, missing.length ? `Refers to ${missing.join(', ')}, not found in this collection.` : 'Every declared reference exists.');
    add('Declared fields filled', ctx.missingFields.length === 0 ? true : 'warn', ctx.missingFields.length ? `No value for ${ctx.missingFields.join(', ')}.` : 'Every field LENS.md declares has a value.');
    if (ctx.unknownValues.length) add('Values are in the vocabulary', 'warn', `${ctx.unknownValues.join('; ')} is not listed in LENS.md.`);
  }

  const leftovers = [...new Set([...b.matchAll(/\b(TODO|TBD|FIXME|XXX|lorem ipsum)\b/gi)].map((m) => m[1].toUpperCase()))];
  add('No leftovers', leftovers.length ? 'warn' : true, leftovers.length ? `Still has ${leftovers.join(', ')}.` : 'No TODO, TBD or placeholder text.');

  const secret = redactSecrets(b) !== b;
  add('No secrets in the text', !secret, secret ? 'Contains something shaped like a credential. Remove it and rotate it.' : 'Nothing shaped like a credential.');

  const hits = SMELLS.filter(([re]) => re.test(b)).map(([, note]) => note);
  add('Modern engineering practice', hits.length === 0, hits.length ? hits.join(' ') : 'No anti-patterns found (secrets, tests, trunk safety, hashing, deploys, observability, security controls).');

  return out;
}

/** Analyze by the built-in rules: a summary picked from the text and the checks above. */
export function checkHeuristically(doc: AnalysedDoc, ctx: CheckContext): Analysis {
  const practices = checkPractices(doc, ctx);
  const weights = { pass: 1, warn: 0.5, fail: 0 } as const;
  const score = Math.round((practices.reduce((s, p) => s + weights[p.verdict], 0) / practices.length) * 100);
  const fails = practices.filter((p) => p.verdict === 'fail').length;
  const summary = `${practices.length - fails}/${practices.length} checks without a failure.`;
  return { path: doc.path, engine: 'heuristic', score, gist: gistOf(doc), gistBy: 'rules', summary, practices, generatedAt: new Date().toISOString() };
}

/**
 * Possible conflicts with the other items of the same collection, by the built-in rules: shared ground,
 * and one side ruling out what the other adopts. Items linked by a declared ref are related on purpose and skipped.
 */
export function findConflictsHeuristically(doc: AnalysedDoc, peers: AnalysedDoc[]): ConflictFinding[] {
  const out: ConflictFinding[] = [];
  const me = new Set(words(doc.title));
  const meBody = new Set(words(doc.body).slice(0, 600));
  const myNeg = negated(doc.body + ' ' + doc.title);
  const myTitleNeg = negated(doc.title);
  // Words common across the collection's titles say nothing about a clash.
  const df = new Map<string, number>();
  for (const o of peers) for (const w of new Set(words(o.title))) df.set(w, (df.get(w) ?? 0) + 1);
  const distinctive = (w: string) => w.length >= 4 && (df.get(w) ?? 0) <= Math.max(2, peers.length * 0.04);

  for (const o of peers) {
    if (o.path === doc.path) continue;
    if ((o.key && doc.refs.includes(o.key)) || (doc.key && o.refs.includes(doc.key))) continue;
    const other = new Set(words(o.title));
    const titleSim = jaccard(me, other);
    const bodySim = jaccard(meBody, new Set(words(o.body).slice(0, 600)));
    const theirNeg = negated(o.body + ' ' + o.title);
    const theirTitleNeg = negated(o.title);
    const clash = [...myNeg]
      .filter((w) => distinctive(w) && other.has(w) && !theirTitleNeg.has(w))
      .concat([...theirNeg].filter((w) => distinctive(w) && me.has(w) && !myTitleNeg.has(w)));
    const pick = { path: o.path, key: o.key, title: o.title, badges: o.badges };
    if (clash.length && (titleSim > 0.12 || bodySim > 0.18)) {
      out.push({ ...pick, kind: 'contradiction', severity: titleSim > 0.25 ? 'high' : 'medium', reason: `One rules out what the other adopts: ${[...new Set(clash)].slice(0, 4).map((w) => `“${w}”`).join(', ')}, and neither refers to the other.` });
    } else if (titleSim >= 0.3 || bodySim >= 0.28) {
      const shared = [...me].filter((w) => other.has(w) && distinctive(w)).slice(0, 5);
      out.push({ ...pick, kind: 'overlap', severity: titleSim >= 0.4 ? 'medium' : 'low', reason: `Same ground${shared.length ? ` (${shared.join(', ')})` : ''}, with no reference between them. Confirm they agree, or link them.` });
    }
  }
  const rank = (s: string) => (s === 'high' ? 0 : s === 'medium' ? 1 : 2);
  return out.sort((a, b) => rank(a.severity) - rank(b.severity)).slice(0, 12);
}
