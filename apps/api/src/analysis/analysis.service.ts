import { BadRequestException, Injectable } from '@nestjs/common';
import { LensRepoService } from '../lens/lens-repo.service.js';
import type { Analysis, Conflicts, RepoAnalysis } from './analysis.model.js';
import { callClaudeForSummary, claudeConfigured, describeLlmError, llmLog } from './claude-client.js';
import { checkHeuristically, findConflictsHeuristically } from './heuristic-analyzer.js';
import { checkRepoWithLlm, checkWithLlm, findConflictsWithLlm } from './llm-analyzer.js';
import { checkRepoHeuristically } from './repo-analyzer.js';
import { AI_ENGINE, summarize } from './summarizer.js';

/** Analyze, for any Markdown document (D-011, D-026–D-029). What a document is comes from LENS.md only (D-033). */
@Injectable()
export class AnalysisService {
  constructor(private readonly lens: LensRepoService) {}

  /** "Analyze": what the document says and the best-practice checks, in parallel (D-029). No conflicts. */
  async analyze(full: string, path: string): Promise<Analysis> {
    const { doc, ctx } = await this.lens.analysisInput(full, path);
    const base = checkHeuristically(doc, ctx);
    const [checks, summary] = await Promise.all([
      checkWithLlm(doc, base),
      claudeConfigured()
        ? summarize(doc, callClaudeForSummary, (e) => llmLog.warn(`Claude summary failed (${describeLlmError(e)}); showing the built-in summary`))
        : null,
    ]);
    const analysis = checks ?? base;
    return summary ? { ...analysis, gist: summary, gistBy: AI_ENGINE } : analysis;
  }

  /** "Find conflicts": a separate request, made only when asked for, within the item's collection (D-029). */
  async conflicts(full: string, path: string): Promise<Conflicts> {
    const { doc, peers } = await this.lens.analysisInput(full, path);
    if (!peers) throw new BadRequestException('Find conflicts compares items of one collection, and LENS.md declares no collection for this file');
    const others = peers.filter((p) => p.path !== doc.path);
    const ai = await findConflictsWithLlm(doc, others);
    return { path: doc.path, engine: ai ? AI_ENGINE : 'heuristic', conflicts: ai ?? findConflictsHeuristically(doc, others), generatedAt: new Date().toISOString() };
  }

  /** "Analyze repository": the docs of the whole repository, for clarity, structure, AI-agent practice and context engineering (D-054). */
  async analyzeRepo(full: string): Promise<RepoAnalysis> {
    const input = await this.lens.repoAnalysisInput(full);
    const base = checkRepoHeuristically(input);
    return (await checkRepoWithLlm(input, base)) ?? base;
  }
}
