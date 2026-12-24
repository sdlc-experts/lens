import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { AnalysisService } from './analysis/analysis.service.js';
import { config } from './config.js';
import { GithubService } from './github/github.service.js';
import { LensRepoService } from './lens/lens-repo.service.js';
import { settleAll } from './lens/batch.js';
import { checkMdPath, ProposalError } from './lens/proposal.js';
import { NAME } from './params.js';
import { ReposService } from './repos/repos.service.js';

/** Most cards one request asks for: the landing page shows 24 repositories at a time (D-055). */
export const MAX_CARDS = 24;

/** Cards are read 6 at a time; one may take 8 s and the whole batch 20 s, well under API Gateway's 29 s (D-055). */
const CARD_LIMITS = { concurrency: 6, itemMs: 8_000, totalMs: 20_000 };

function check(value: string, re: RegExp, what: string): string {
  if (!re.test(value)) throw new BadRequestException(`Bad ${what}`);
  return value;
}

/** A repository-relative Markdown path, or 400 (D-034). */
function mdPath(path: unknown): string {
  try {
    return checkMdPath(path);
  } catch (e) {
    throw new BadRequestException((e as ProposalError).message);
  }
}

@Controller()
export class ApiController {
  constructor(
    private readonly gh: GithubService,
    private readonly repos: ReposService,
    private readonly analysis: AnalysisService,
    private readonly lens: LensRepoService,
  ) {}

  /**
   * "owner/repo", only for the person's own account and their organizations (D-016). With sign-in on,
   * the person must also be able to read it on GitHub, checked with their own token (D-044).
   */
  private async full(owner: string, repo: string): Promise<string> {
    check(owner, NAME, 'owner');
    check(repo, NAME, 'repo');
    const login = owner.toLowerCase();
    // Unknown owner: ask GitHub again before refusing, in case the App was just installed there (D-058).
    const allowed = (await this.gh.allowedOwners()).has(login) || (await this.gh.allowedOwners(true)).has(login);
    if (!allowed) throw new ForbiddenException(`${owner} is not ${this.gh.login} or one of their organizations`);
    const full = `${owner}/${repo}`;
    if (config.auth === 'github' && !(await this.gh.permissions(full))) throw new NotFoundException(`${full} was not found, or you can't read it on GitHub`);
    return full;
  }

  /** Writes (Propose changes, Onboard) need the person's own push access; the App still opens the PR (D-045). */
  private async writable(owner: string, repo: string): Promise<string> {
    const full = await this.full(owner, repo);
    if (config.auth === 'github' && !(await this.gh.permissions(full))?.push) {
      throw new ForbiddenException(`You need write access to ${full} on GitHub to propose changes`);
    }
    return full;
  }

  /** Who Lens acts as: the signed-in person, or the .env owner in env-token mode. */
  @Get('me')
  me() {
    return { login: this.gh.login, auth: config.auth };
  }

  @Get('repos')
  list(@Query('fresh') fresh?: string) {
    return this.repos.list(fresh === '1');
  }

  /** The landing card: repository facts and the widgets LENS.md declares (D-037). */
  @Get('repos/:owner/:repo/card')
  async card(@Param('owner') owner: string, @Param('repo') repo: string) {
    return this.lens.card(await this.full(owner, repo));
  }

  /**
   * The cards of the repositories on screen in one request, so a page of cards is one Lambda invocation
   * sharing one warm cache instead of one each (D-055). Each card carries its own result: a card, or the
   * error its own request would have had. A card that ran out of time has neither: ask for it alone.
   */
  @Post('repos/cards')
  async cards(@Body() body: { repos?: unknown }) {
    const repos = body?.repos;
    if (!Array.isArray(repos) || !repos.length || repos.length > MAX_CARDS || !repos.every((r) => typeof r === 'string')) {
      throw new BadRequestException(`repos must list 1 to ${MAX_CARDS} repositories as owner/repo`);
    }
    const unique = [...new Set(repos as string[])];
    const settled = await settleAll(
      unique,
      async (r) => {
        const [owner, repo, ...rest] = r.split('/');
        if (rest.length || !owner || !repo) throw new BadRequestException(`Bad repository ${r}`);
        return this.lens.card(await this.full(owner, repo));
      },
      CARD_LIMITS,
    );
    return { cards: settled.map((s) => ({ repo: s.key, card: s.value, error: s.error })) };
  }

  /** The project tree, classified by LENS.md, with waiting Lens pull requests. */
  @Get('repos/:owner/:repo/tree')
  async tree(@Param('owner') owner: string, @Param('repo') repo: string, @Query('fresh') fresh?: string) {
    return this.lens.tree(await this.full(owner, repo), fresh === '1');
  }

  /** One Markdown file, read through LENS.md. */
  @Get('repos/:owner/:repo/file')
  async file(@Param('owner') owner: string, @Param('repo') repo: string, @Query('path') path?: string) {
    return this.lens.file(await this.full(owner, repo), mdPath(path));
  }

  /** "Propose changes": one app-authored pull request that changes Markdown files only (D-034, D-036). */
  @Post('repos/:owner/:repo/proposals')
  async propose(@Param('owner') owner: string, @Param('repo') repo: string, @Body() body: { title?: unknown; description?: unknown; changes?: unknown }) {
    return this.lens.propose(await this.writable(owner, repo), body ?? {}, this.gh.login);
  }

  /** The exact commit a proposal would make, checked but not written: the diff "Propose changes" shows (D-036). */
  @Post('repos/:owner/:repo/proposals/preview')
  async preview(@Param('owner') owner: string, @Param('repo') repo: string, @Body() body: { changes?: unknown }) {
    return this.lens.preview(await this.full(owner, repo), body ?? {});
  }

  /** Onboarding (or a Lens release's refresh): the exact files it would write and what Lens inferred. Writes nothing (M7). */
  @Post('repos/:owner/:repo/onboarding/preview')
  async onboardingPreview(@Param('owner') owner: string, @Param('repo') repo: string) {
    return this.lens.previewOnboarding(await this.full(owner, repo));
  }

  /** Opens the onboarding (or refresh) pull request as the App, only when a person clicks (D-034, M7). */
  @Post('repos/:owner/:repo/onboarding')
  async onboard(@Param('owner') owner: string, @Param('repo') repo: string) {
    return this.lens.onboard(await this.writable(owner, repo), this.gh.login);
  }

  /** Analyze any Markdown document (D-029). */
  @Post('repos/:owner/:repo/analysis')
  async analyze(@Param('owner') owner: string, @Param('repo') repo: string, @Body() body: { path?: unknown }) {
    return this.analysis.analyze(await this.full(owner, repo), mdPath(body?.path));
  }

  /** Analyze repository: the docs of the whole repository (D-054). */
  @Post('repos/:owner/:repo/repo-analysis')
  async analyzeRepo(@Param('owner') owner: string, @Param('repo') repo: string) {
    return this.analysis.analyzeRepo(await this.full(owner, repo));
  }

  /** Find conflicts within the item's collection, only when asked for (D-029). */
  @Post('repos/:owner/:repo/conflicts')
  async conflicts(@Param('owner') owner: string, @Param('repo') repo: string, @Body() body: { path?: unknown }) {
    return this.analysis.conflicts(await this.full(owner, repo), mdPath(body?.path));
  }
}
