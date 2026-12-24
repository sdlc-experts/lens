import { Injectable } from '@nestjs/common';
import { GithubService } from '../github/github.service.js';

export interface OwnerSummary {
  login: string;
  type: 'user' | 'org';
  avatarUrl: string;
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

@Injectable()
export class ReposService {
  constructor(private readonly gh: GithubService) {}

  /** `fresh` reads the person's organizations and the App's repositories again, not from the cache (D-058). */
  async list(fresh = false): Promise<{ appConfigured: boolean; installUrl: string | null; owners: OwnerSummary[]; repos: RepoSummary[] }> {
    if (fresh) {
      await this.gh.orgs(true);
      await this.gh.appRepos(true);
    }
    const [repos, appRepos, orgs] = await Promise.all([this.gh.listRepos(), this.gh.appRepos(), this.gh.orgs()]);
    return {
      appConfigured: this.gh.appConfigured,
      installUrl: this.gh.installUrl,
      owners: [
        { login: this.gh.login, type: 'user', avatarUrl: `https://github.com/${this.gh.login}.png?size=64` },
        ...orgs.map((o) => ({ login: o.login, type: 'org' as const, avatarUrl: o.avatar_url })),
      ],
      repos: repos.map((r) => ({
        owner: r.owner.login,
        name: r.name,
        fullName: r.full_name,
        private: r.private,
        description: r.description,
        language: r.language,
        pushedAt: r.pushed_at,
        url: r.html_url,
        archived: r.archived,
        fork: r.fork,
        appAccess: !this.gh.appConfigured || appRepos.has(r.full_name.toLowerCase()),
      })),
    };
  }
}
