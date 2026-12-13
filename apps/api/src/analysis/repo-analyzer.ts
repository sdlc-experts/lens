import { REPO_AREAS, type RepoAnalysis, type RepoArea, type RepoDoc, type RepoFinding, type RepoInput } from './analysis.model.js';
import { brokenLinks, linkedPaths } from './heuristic-analyzer.js';
import { cleanText, fence, parseObject, redactSecrets, systemPrompt } from './untrusted.js';

/**
 * "Analyze repository" (D-054): Analyze, for the docs of a whole repository. It judges clarity, structure, the
 * practice of running AI coding agents, and context engineering. Like Analyze (D-047) it reads only the text and
 * what LENS.md declares: nothing here knows a heading, a status name or an ID format. Files are recognised by name
 * only where Lens already does so (agent docs, D-048; LENS.md) and for a root README, a convention of every host.
 */

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const list = (xs: string[], n = 3) => xs.slice(0, n).join(', ') + (xs.length > n ? ` and ${xs.length - n} more` : '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Commands that check work: a package manager or build tool with test, lint, build or typecheck, or "run the tests". */
const VERIFY = /\b(npm|pnpm|yarn|bun|npx|make|just|pytest|go|cargo|dotnet|gradle|gradlew|mvn|tox|rake|composer|deno|uv|poetry)\b[^\n]{0,40}\b(test|tests|lint|build|check|typecheck|verify)\b|\brun\s+(the\s+)?(tests?|linters?|checks?)\b/i;
/** What agents must not do, or must ask first about. */
const BOUNDS = /\b(never|must not|do not|don['’]t|ask (me |the owner |first |before )|without (asking|approval)|only when)\b/i;
const LEFTOVER = /\b(TODO|TBD|FIXME|XXX|lorem ipsum)\b/i;
const AGENT_LEAN_MAX = 3000;
const AGENT_THIN_MIN = 60;
const DOC_MAX = 4000;

/** The built-in repository checks. Every check reads only file names Lens already knows, the text, and LENS.md. */
export function checkRepoHeuristically(r: RepoInput): RepoAnalysis {
  const out: RepoFinding[] = [];
  const add = (area: RepoArea, practice: string, ok: boolean | 'warn', note: string) =>
    out.push({ area, practice, verdict: ok === 'warn' ? 'warn' : ok ? 'pass' : 'fail', note });
  const paths = new Set(r.docs.map((d) => d.path));
  const agents = r.docs.filter((d) => d.agent);
  const rootAgents = agents.filter((d) => !d.path.includes('/'));

  // Clarity
  const untitled = r.docs.filter((d) => d.declaredAs !== 'item' && !/^#\s+\S/m.test(d.body)).map((d) => d.path);
  add('clarity', 'Docs have titles', untitled.length ? 'warn' : true, untitled.length ? `${plural(untitled.length, 'doc')} without a “# ” title: ${list(untitled)}.` : 'Every doc says what it is.');
  const walls = r.docs.filter((d) => words(d.body) >= 400 && [...d.body.matchAll(/^#{1,6}\s+.+$/gm)].length < 2).map((d) => d.path);
  add('clarity', 'Long docs have sections', walls.length ? 'warn' : true, walls.length ? `Long with no sections: ${list(walls)}.` : 'Long docs are split under headings.');
  const leftovers = r.docs.filter((d) => LEFTOVER.test(d.body)).map((d) => d.path);
  add('clarity', 'No leftovers', leftovers.length ? 'warn' : true, leftovers.length ? `TODO, TBD or placeholder text in ${list(leftovers)}.` : 'No TODO, TBD or placeholder text.');
  const secrets = r.docs.filter((d) => redactSecrets(d.body) !== d.body).map((d) => d.path);
  add('clarity', 'No secrets in the docs', !secrets.length, secrets.length ? `Something shaped like a credential in ${list(secrets)}. Remove it and rotate it.` : 'Nothing shaped like a credential.');

  // Structure
  const readme = r.docs.some((d) => /^readme\.md$/i.test(d.path));
  add('structure', 'Has a README', readme ? true : 'warn', readme ? 'A root README says what the project is.' : 'No root README.md. People and agents start there.');
  if (!r.onboarded) add('structure', 'Docs declared in LENS.md', 'warn', 'No LENS.md yet, so the kinds of docs and their fields are not declared. Onboard to draft one.');
  else if (!r.valid) add('structure', 'Docs declared in LENS.md', false, 'LENS.md has problems, so Lens cannot read the declaration. Fix it first.');
  else {
    const undeclared = r.docs.filter((d) => d.declaredAs === 'undeclared' && d.path !== 'LENS.md').map((d) => d.path);
    const share = r.docs.length ? undeclared.length / r.docs.length : 0;
    add('structure', 'Docs declared in LENS.md', share > 0.1 ? 'warn' : true, undeclared.length ? `${plural(undeclared.length, 'doc')} LENS.md does not declare: ${list(undeclared)}.` : 'LENS.md declares every doc.');
  }
  const broken = r.docs.flatMap((d) => brokenLinks(d, paths).map((h) => `${d.path} → ${h}`));
  add('structure', 'Links resolve', !broken.length, broken.length ? `${plural(broken.length, 'broken link')}: ${list(broken)}.` : 'Every link to a Markdown file or heading exists.');
  // Items are reached through their collection; the README, agent docs and LENS.md are entry points.
  const linked = new Set(r.docs.flatMap((d) => linkedPaths(d)));
  const orphans = r.docs
    .filter((d) => d.declaredAs !== 'item' && !d.agent && d.path !== 'LENS.md' && !/(^|\/)readme\.md$/i.test(d.path) && !linked.has(d.path))
    .map((d) => d.path);
  add('structure', 'Docs are linked', orphans.length ? 'warn' : true, orphans.length ? `No other doc links to ${list(orphans)}, so readers and agents may never find ${orphans.length === 1 ? 'it' : 'them'}.` : 'Every doc is reachable from another.');

  // Running AI coding agents
  if (!r.agentDocs.length) {
    add('ai-practice', 'Agent instructions exist', false, 'No AGENTS.md, CLAUDE.md or other agent instructions. Agents start every session without the project’s rules.');
  } else {
    add('ai-practice', 'Agent instructions exist', true, `Found ${list(r.agentDocs)}.`);
    if (rootAgents.length > 1) {
      const points = (d: RepoDoc) => rootAgents.some((o) => o !== d && (linkedPaths(d).includes(o.path) || d.body.includes(o.path)));
      const alone = rootAgents.filter((d) => !points(d)).map((d) => d.path);
      add('ai-practice', 'One source of agent rules', alone.length > 1 ? 'warn' : true, alone.length > 1 ? `${list(alone)} each hold instructions and none points to another, so they will drift. Keep one and point the others to it.` : 'The agent docs point to one another.');
    }
    if (agents.length) {
      const text = agents.map((d) => d.body).join('\n');
      add('ai-practice', 'Agents can check their work', VERIFY.test(text) ? true : 'warn', VERIFY.test(text) ? 'The agent docs name the commands that test, lint or build.' : 'The agent docs never say how to test, lint or build, so agents cannot check their own work.');
      add('ai-practice', 'Agents have boundaries', BOUNDS.test(text) ? true : 'warn', BOUNDS.test(text) ? 'The agent docs say what agents must not do, or must ask first.' : 'The agent docs never say what agents must not do (secrets, pushes, deletions) or must ask first.');
    }
  }

  // Context engineering
  if (agents.length) {
    const n = rootAgents.reduce((s, d) => s + words(d.body), 0) || words(agents[0].body);
    add('context', 'Agent docs are lean', n > AGENT_LEAN_MAX || n < AGENT_THIN_MIN ? 'warn' : true,
      n > AGENT_LEAN_MAX ? `${n} words load into every session, crowding out the task. Move detail into linked docs.` : n < AGENT_THIN_MIN ? `${n} words: too little to steer an agent.` : `${n} words load into every session.`);
    const deeper = agents.some((d) => linkedPaths(d).some((p) => p !== d.path && !rootAgents.some((a) => a.path === p)));
    if (r.docs.length > 3) add('context', 'Agent docs point to deeper docs', deeper ? true : 'warn', deeper ? 'Agents are pointed to detail and read it only when needed.' : 'The agent docs link to no other doc, so agents either miss the detail or carry it all in every session.');
  }
  const huge = r.docs.filter((d) => words(d.body) > DOC_MAX).map((d) => d.path);
  add('context', 'Docs fit in context', huge.length ? 'warn' : true, huge.length ? `Over ${DOC_MAX} words: ${list(huge)}. Agents read whole files; split them.` : `No doc is over ${DOC_MAX} words.`);
  if (r.truncated) add('context', 'Whole repository read', 'warn', 'GitHub cut the file list short, so some docs were not checked.');

  const weights = { pass: 1, warn: 0.5, fail: 0 } as const;
  const score = Math.round((out.reduce((s, p) => s + weights[p.verdict], 0) / out.length) * 100);
  const fails = out.filter((p) => p.verdict === 'fail').length;
  return { repo: r.full, engine: 'heuristic', score, gist: '', gistBy: 'rules', summary: `${out.length - fails}/${out.length} checks without a failure, across ${plural(r.docs.length, 'Markdown file')}.`, practices: out, generatedAt: new Date().toISOString() };
}

const MAX_INDEX = 14_000;
const MAX_AGENTS = 16_000;
const MAX_README = 6_000;
const MAX_LENS = 6_000;

/**
 * The material the model reads, without a fence: an index of every doc, and the text of the agent docs, the README
 * and LENS.md. Deterministic, so it also keys the cache.
 */
export function repoMaterial(r: RepoInput): { index: string; agents: string; readme: string; lens: string } {
  const index = r.docs.map((d) => `${d.path} | ${d.title} | ${words(d.body)} words | ${d.declaredAs}${d.agent ? ' | agent doc' : ''}`).join('\n').slice(0, MAX_INDEX);
  const agents = r.docs
    .filter((d) => d.agent)
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length)
    .map((d) => `=== ${d.path} ===\n${d.body}`)
    .join('\n\n')
    .slice(0, MAX_AGENTS);
  const readme = r.docs.find((d) => /^readme\.md$/i.test(d.path))?.body.slice(0, MAX_README) ?? '';
  return { index: redactSecrets(index), agents: redactSecrets(agents), readme: redactSecrets(readme), lens: redactSecrets((r.lensMd ?? '').slice(0, MAX_LENS)) };
}

/** The repository prompt (D-054). Everything from the repository is fenced (D-017); Lens's own findings are not, since Lens wrote them. */
export function buildRepoPrompt(r: RepoInput, base: RepoAnalysis, nonce: string): { system: string; user: string } {
  const m = repoMaterial(r);
  const system = systemPrompt(
    nonce,
    'Review the documentation of one repository whose code is written by AI coding agents.',
    '{"gist": string (max 240 chars, what these docs cover), "summary": string (max 200 chars, what the review found), "score": integer 0-100, "practices": [{"area": "clarity|structure|ai-practice|context", "practice": string (max 60 chars), "verdict": "pass|warn|fail", "note": string (max 160 chars)}]}. Give 2 or 3 practices per area, the ones that matter most for this repository.',
  );
  const facts = [
    `Markdown files: ${r.docs.length}${r.truncated ? ' (the list was cut short)' : ''}`,
    `Agent docs and folders: ${r.agentDocs.join(', ') || 'none'}`,
    `LENS.md (the declaration of which kinds of docs exist): ${!r.onboarded ? 'none' : r.valid ? 'present and valid' : 'present, with problems'}`,
    'Lens’s built-in checks found:',
    ...base.practices.map((p) => `- [${p.area}] ${p.practice}: ${p.verdict}. ${p.note}`),
  ].join('\n');
  const user = [
    'Review the docs of this repository in four areas:',
    '- clarity: can a person or an agent understand each doc quickly and act on it?',
    '- structure: is it clear where each kind of doc lives, are docs linked and findable, is there one place for each thing?',
    '- ai-practice: do the agent docs give agents what they need to work safely: how to build, test and check work, what they must never do, when to ask, how to record decisions?',
    '- context: is context engineered well: are always-loaded agent docs lean and specific, do they point to deeper docs instead of copying them, is anything stale, duplicated or contradictory?',
    'Judge from the content; use the built-in findings as facts, and do not repeat them unless you add something.',
    '',
    'FACTS LENS MEASURED (trusted):',
    facts,
    '',
    'INDEX OF MARKDOWN FILES (path | title | words | declared as):',
    fence('doc-index', m.index, nonce),
    '',
    'AGENT DOCS:',
    fence('agent-docs', m.agents || '(none)', nonce),
    '',
    'README:',
    fence('readme', m.readme || '(none)', nonce),
    '',
    'LENS.md:',
    fence('lens-md', m.lens || '(none)', nonce),
    '',
    'Reply with the JSON object only.',
  ].join('\n');
  return { system, user };
}

export const REPO_SCHEMA = {
  type: 'object',
  properties: {
    gist: { type: 'string' },
    summary: { type: 'string' },
    score: { type: 'integer' },
    practices: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          area: { type: 'string', enum: [...REPO_AREAS] },
          practice: { type: 'string' },
          verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
          note: { type: 'string' },
        },
        required: ['area', 'practice', 'verdict', 'note'],
        additionalProperties: false,
      },
    },
  },
  required: ['gist', 'summary', 'score', 'practices'],
  additionalProperties: false,
} as const;

const AREAS = new Set<string>(REPO_AREAS);
const VERDICTS = new Set(['pass', 'warn', 'fail']);

/** Turns the model's review into a RepoAnalysis, or null when it is not usable (the built-in checks then stand). */
export function validateRepoReview(raw: string, base: RepoAnalysis, engine: string): RepoAnalysis | null {
  const o = parseObject(raw);
  if (!o) return null;
  const practices: RepoFinding[] = [];
  for (const p of Array.isArray(o.practices) ? o.practices.slice(0, 30) : []) {
    if (!p || typeof p !== 'object') continue;
    const x = p as Record<string, unknown>;
    const practice = cleanText(x.practice, 60);
    const note = cleanText(x.note, 240);
    if (!practice || !note || !AREAS.has(String(x.area)) || !VERDICTS.has(String(x.verdict))) continue;
    practices.push({ area: x.area as RepoArea, practice, verdict: x.verdict as RepoFinding['verdict'], note });
    if (practices.length >= 16) break;
  }
  if (!practices.length) return null;
  const score = typeof o.score === 'number' && Number.isFinite(o.score) ? Math.round(Math.min(100, Math.max(0, o.score))) : base.score;
  const gist = cleanText(o.gist, 320);
  return { ...base, engine, gist: gist ?? '', gistBy: gist ? engine : 'rules', summary: cleanText(o.summary, 300) ?? base.summary, score, practices };
}
