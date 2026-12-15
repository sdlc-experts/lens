import Anthropic from '@anthropic-ai/sdk';
import { Logger } from '@nestjs/common';
import { config } from '../config.js';
import { OpenAiHttpError } from './openai-client.js';
import { SUMMARY_EFFORT, SUMMARY_MODEL, SUMMARY_SCHEMA, type SummaryCall } from './summarizer.js';
import { REPO_SCHEMA } from './repo-analyzer.js';
import { CHECKS_SCHEMA, CONFLICTS_SCHEMA } from './untrusted.js';

/**
 * The only place that holds the Anthropic key (D-006, D-026). It comes from ANTHROPIC_API_KEY in the
 * git-ignored env files, goes to the SDK and nowhere else: it is never logged, returned or put in a prompt.
 */
let client: Anthropic | null = null;

export function claudeConfigured(): boolean {
  return !!config.llm.anthropicKey;
}

function claude(): Anthropic {
  client ??= new Anthropic({ apiKey: config.llm.anthropicKey, maxRetries: 1, timeout: 45_000 });
  return client;
}

function textOf(message: Anthropic.Message): string | null {
  if (message.stop_reason === 'refusal' || message.stop_reason === 'max_tokens') return null;
  return message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

/** One summary request: Claude Haiku 5.5, low effort, thinking off, no tools, reply constrained to {"summary": string}. */
export const callClaudeForSummary: SummaryCall = async ({ system, user }) => {
  const message = await claude().messages.create({
    model: SUMMARY_MODEL,
    max_tokens: 1000, // the summary itself is ~80 tokens
    thinking: { type: 'disabled' },
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort: SUMMARY_EFFORT, format: { type: 'json_schema', schema: SUMMARY_SCHEMA } },
  });
  return textOf(message);
};

/** One JSON request on the same model and settings as the summary (D-028), reply constrained to `schema`. */
async function callClaudeJson(system: string, user: string, schema: Record<string, unknown>, maxTokens: number): Promise<string | null> {
  const message = await claude().messages.create({
    model: SUMMARY_MODEL,
    max_tokens: maxTokens,
    thinking: { type: 'disabled' },
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort: SUMMARY_EFFORT, format: { type: 'json_schema', schema } },
  });
  return textOf(message);
}

/** Best-practice checks of one decision (D-029). */
export const callClaudeForChecks = (system: string, user: string) => callClaudeJson(system, user, CHECKS_SCHEMA, 2000);

/** Conflicts with the rest of the log, on request (D-029). */
export const callClaudeForConflicts = (system: string, user: string) => callClaudeJson(system, user, CONFLICTS_SCHEMA, 2000);

/** The review of a whole repository's docs (D-054). */
export const callClaudeForRepo = (system: string, user: string) => callClaudeJson(system, user, REPO_SCHEMA, 3000);

/**
 * What went wrong, without the error's message: an API error text can quote the request, and nothing
 * from a failed call belongs in a log line beyond its kind and HTTP status.
 */
export function describeLlmError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'the API key was rejected (401)';
  if (e instanceof Anthropic.PermissionDeniedError) return 'the API key lacks permission (403)';
  if (e instanceof Anthropic.RateLimitError) return 'rate limited (429)';
  if (e instanceof Anthropic.APIConnectionError) return 'could not reach the API';
  if (e instanceof Anthropic.APIError) return `API error ${e.status ?? 'unknown'}`;
  if (e instanceof OpenAiHttpError) return `API error ${e.status}`;
  return e instanceof Error ? e.name : 'unknown error';
}

export const llmLog = new Logger('Llm');
