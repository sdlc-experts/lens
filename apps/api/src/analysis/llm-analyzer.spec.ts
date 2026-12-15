import type { AnalysedDoc } from './analysis.model.js';
import { checkHeuristically } from './heuristic-analyzer.js';

const llm = vi.hoisted(() => ({ anthropicKey: 'test-key' as string | undefined, openaiKey: undefined as string | undefined }));
vi.mock('../config.js', () => ({ config: { llm } }));
const { checkRepoWithLlm, checkWithLlm, clearAnalysisCache, findConflictsWithLlm } = await import('./llm-analyzer.js');
const { checkRepoHeuristically } = await import('./repo-analyzer.js');

const mk = (path: string, title: string, body: string): AnalysedDoc => ({ path, key: path, title, kind: 'record', facts: [], body, badges: [], refs: [] });

const a = mk('r/1.md', 'Use Postgres for everything', 'Context: we need joins.\n\n- **Decided:** all data lives in Postgres.');
const b = mk('r/2.md', 'Store sessions in Redis', 'Sessions live in Redis, not Postgres.');
const others = [b];
const base = checkHeuristically(a, { paths: new Set(), keys: null, missingFields: [], unknownValues: [] });
const checks = JSON.stringify({ summary: 'Clear decision; no alternatives listed.', score: 70, practices: [{ practice: 'Rejected alternatives', verdict: 'warn', note: 'No alternatives are listed.' }] });
const conflicts = JSON.stringify({ conflicts: [{ item: 1, kind: 'contradiction', severity: 'high', reason: 'Sessions are data, and the other puts them in Redis.' }] });

beforeEach(() => {
  clearAnalysisCache();
  llm.anthropicKey = 'test-key';
  llm.openaiKey = undefined;
});

describe('checkWithLlm', () => {
  it("uses Claude's checks, labelled only as AI: the model is never named (D-028)", async () => {
    const r = (await checkWithLlm(a, base, vi.fn(async () => checks)))!;
    expect(r.engine).toBe('ai');
    expect(r.practices).toHaveLength(1);
    expect(r).not.toHaveProperty('conflicts');
    expect(JSON.stringify(r)).not.toMatch(/claude|haiku|opus|sonnet|anthropic/i);
  });

  it('calls Claude once while the document is unchanged (D-029)', async () => {
    const call = vi.fn(async () => checks);
    await Promise.all([checkWithLlm(a, base, call), checkWithLlm(a, base, call)]);
    await checkWithLlm(a, base, call);
    expect(call).toHaveBeenCalledTimes(1);
    await checkWithLlm({ ...a, body: a.body + '\n- Changed.' }, base, call);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('falls back to the built-in checks when Claude fails, declines or answers off-schema, and does not cache a failure', async () => {
    const failing = vi.fn(async (): Promise<string | null> => {
      throw new Error('boom');
    });
    expect(await checkWithLlm(a, base, failing)).toBeNull();
    expect(await checkWithLlm(a, base, async () => null)).toBeNull();
    expect(await checkWithLlm(a, base, async () => '{"score": 100}')).toBeNull();
    const ok = vi.fn(async () => checks);
    expect(await checkWithLlm(a, base, ok)).not.toBeNull();
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it('makes no call without a key', async () => {
    llm.anthropicKey = undefined;
    const call = vi.fn(async () => checks);
    expect(await checkWithLlm(a, base, call)).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
});

describe('findConflictsWithLlm', () => {
  it("returns Claude's conflicts with paths and titles from Lens", async () => {
    expect(await findConflictsWithLlm(a, others, vi.fn(async () => conflicts))).toEqual([
      expect.objectContaining({ path: 'r/2.md', kind: 'contradiction', title: 'Store sessions in Redis' }),
    ]);
  });

  it('calls Claude again when another item changes', async () => {
    const call = vi.fn(async () => conflicts);
    await findConflictsWithLlm(a, others, call);
    await findConflictsWithLlm(a, others, call);
    expect(call).toHaveBeenCalledTimes(1);
    await findConflictsWithLlm(a, [{ ...b, title: 'Store sessions in Postgres' }], call);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('returns null on failure or without a key, so the built-in rules answer', async () => {
    expect(await findConflictsWithLlm(a, others, async () => 'no')).toBeNull();
    llm.anthropicKey = undefined;
    const call = vi.fn(async () => conflicts);
    expect(await findConflictsWithLlm(a, others, call)).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
});

describe('checkRepoWithLlm (D-054)', () => {
  const input = { full: 'o/r', docs: [{ path: 'AGENTS.md', title: 'Rules', declaredAs: 'undeclared' as const, body: '# Rules\n\nRun npm test.', agent: true }], agentDocs: ['AGENTS.md'], onboarded: false, valid: false, lensMd: null, truncated: false };
  const base = checkRepoHeuristically(input);
  const reply = JSON.stringify({ gist: 'Agent rules only.', summary: 'Thin docs.', score: 40, practices: [{ area: 'ai-practice', practice: 'Boundaries', verdict: 'warn', note: 'Say what agents must not do.' }] });

  it("uses the model's review, labelled only as AI, once while the docs are unchanged", async () => {
    const call = vi.fn(async () => reply);
    const r = (await checkRepoWithLlm(input, base, call))!;
    await checkRepoWithLlm(input, base, call);
    expect(call).toHaveBeenCalledTimes(1);
    expect(r.engine).toBe('ai');
    expect(r.gist).toBe('Agent rules only.');
    expect(JSON.stringify(r)).not.toMatch(/claude|haiku|opus|sonnet|anthropic/i);
  });

  it('returns null without a key, so the built-in checks stand', async () => {
    llm.anthropicKey = undefined;
    expect(await checkRepoWithLlm(input, base, vi.fn())).toBeNull();
  });
});
