import { createHash } from 'node:crypto';
import { config } from '../config.js';
import type { AnalysedDoc, Analysis, ConflictFinding, RepoAnalysis, RepoInput } from './analysis.model.js';
import { callClaudeForChecks, callClaudeForConflicts, callClaudeForRepo, claudeConfigured, describeLlmError, llmLog } from './claude-client.js';
import { callOpenAi, openAiConfigured } from './openai-client.js';
import { buildRepoPrompt, repoMaterial, validateRepoReview } from './repo-analyzer.js';
import { AI_ENGINE, SUMMARY_MODEL } from './summarizer.js';
import { buildChecksPrompt, buildConflictsPrompt, newNonce, validateLlmChecks, validateLlmConflicts } from './untrusted.js';

/** Sends a prompt to a model and returns its raw text, or null when it declined or was cut off. */
export type LlmCall = (system: string, user: string) => Promise<string | null>;

const CACHE_SIZE = 300;
const cache = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

/** For tests. */
export function clearAnalysisCache(): void {
  cache.clear();
  inFlight.clear();
}

const hash = (...parts: string[]) => createHash('sha256').update(parts.join('\n')).digest('hex');
const own = (d: AnalysedDoc) => `${d.path}|${d.kind}|${d.facts.join(';')}|${d.title}\n${d.body}`;
const index = (others: AnalysedDoc[]) => others.map((o) => `${o.path}|${o.title}|${o.facts.join(';')}`).join('\n');

/** One model call per unchanged input; concurrent requests share it. Only answers that pass `keep` are cached. */
function cachedCall(key: string, run: () => Promise<string | null>, keep: (text: string) => boolean): Promise<string | null> {
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const running = inFlight.get(key);
  if (running) return running;
  const p = run()
    .then((text) => {
      if (text && keep(text)) {
        if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value!);
        cache.set(key, text);
      }
      return text;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/** Which model answers: Claude Haiku 5.5 when its key is set (D-028), else an OpenAI-compatible endpoint (D-011), else none. */
function provider(claudeCall: LlmCall): { model: string; name: string; call: LlmCall } | null {
  if (claudeConfigured()) return { model: SUMMARY_MODEL, name: 'Claude', call: claudeCall };
  if (openAiConfigured()) return { model: config.llm.openaiModel, name: 'OpenAI-compatible', call: callOpenAi };
  return null;
}

/**
 * Best-practice checks by a model (D-029), hardened against prompt injection (D-017). Only the document itself is sent.
 * Returns null when no key is set, the call fails, or the answer does not validate, so the built-in checks stand.
 */
export async function checkWithLlm(d: AnalysedDoc, base: Analysis, claudeCall: LlmCall = callClaudeForChecks): Promise<Analysis | null> {
  const p = provider(claudeCall);
  if (!p) return null;
  try {
    const text = await cachedCall(
      hash('checks', p.model, own(d)),
      () => {
        const { system, user } = buildChecksPrompt(d, newNonce());
        return p.call(system, user);
      },
      (t) => validateLlmChecks(t, base, AI_ENGINE) !== null,
    );
    const result = text ? validateLlmChecks(text, base, AI_ENGINE) : null; // the API never names the model (D-028)
    if (!result) llmLog.warn(`${p.name} checks were declined or did not validate; using the built-in checks`);
    return result;
  } catch (e) {
    llmLog.warn(`${p.name} checks failed (${describeLlmError(e)}); using the built-in checks`);
    return null;
  }
}

/**
 * Conflicts with the other items of a collection by a model, on request (D-029). Sends the item, and the title and
 * declared fields of every other item. Returns null when no key is set, the call fails, or the answer does not validate.
 */
export async function findConflictsWithLlm(d: AnalysedDoc, others: AnalysedDoc[], claudeCall: LlmCall = callClaudeForConflicts): Promise<ConflictFinding[] | null> {
  const p = provider(claudeCall);
  if (!p) return null;
  try {
    const text = await cachedCall(
      hash('conflicts', p.model, own(d), index(others)),
      () => {
        const { system, user } = buildConflictsPrompt(d, others, newNonce());
        return p.call(system, user);
      },
      (t) => validateLlmConflicts(t, others) !== null,
    );
    const result = text ? validateLlmConflicts(text, others) : null;
    if (!result) llmLog.warn(`${p.name} conflicts were declined or did not validate; using the built-in rules`);
    return result;
  } catch (e) {
    llmLog.warn(`${p.name} conflict search failed (${describeLlmError(e)}); using the built-in rules`);
    return null;
  }
}

/**
 * The review of a whole repository's docs by a model (D-054), hardened like the checks (D-017). Sends the index of
 * Markdown files, the agent docs, the README and LENS.md. Returns null when no key is set, the call fails, or the
 * answer does not validate, so the built-in checks stand.
 */
export async function checkRepoWithLlm(r: RepoInput, base: RepoAnalysis, claudeCall: LlmCall = callClaudeForRepo): Promise<RepoAnalysis | null> {
  const p = provider(claudeCall);
  if (!p) return null;
  try {
    const m = repoMaterial(r);
    const findings = base.practices.map((f) => `${f.area}|${f.practice}|${f.verdict}|${f.note}`).join('\n');
    const text = await cachedCall(
      hash('repo', p.model, r.full, m.index, m.agents, m.readme, m.lens, findings),
      () => {
        const { system, user } = buildRepoPrompt(r, base, newNonce());
        return p.call(system, user);
      },
      (t) => validateRepoReview(t, base, AI_ENGINE) !== null,
    );
    const result = text ? validateRepoReview(text, base, AI_ENGINE) : null;
    if (!result) llmLog.warn(`${p.name} repository review was declined or did not validate; using the built-in checks`);
    return result;
  } catch (e) {
    llmLog.warn(`${p.name} repository review failed (${describeLlmError(e)}); using the built-in checks`);
    return null;
  }
}
