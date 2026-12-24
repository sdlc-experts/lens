import { HttpException, Injectable, Logger } from '@nestjs/common';
import { createSign } from 'node:crypto';
import { currentUser } from '../auth/request-user.js';
import { config } from '../config.js';

const API = 'https://api.github.com';

/** A fresh read still reuses an answer this young, so checking again never becomes a call per request. */
const FRESH_MS = 5_000;

export interface GhOrg {
  login: string;
  avatar_url: string;
  description: string | null;
}

export interface GhRepo {
  name: string;
  full_name: string;
  private: boolean;
  description: string | null;
  default_branch: string;
  pushed_at: string;
  html_url: string;
  language: string | null;
  archived: boolean;
  fork: boolean;
  owner: { login: string };
  /** The calling person's access, present when read with their token. */
  permissions?: { pull: boolean; push: boolean; admin: boolean };
}

/**
 * Thin GitHub REST/GraphQL client. Reads act as the request's person (D-044): the signed-in GitHub user,
 * or the .env owner in env-token mode. Writes open PRs as the GitHub App (D-034).
 */
@Injectable()
export class GithubService {
  private readonly log = new Logger(GithubService.name);
  private installationTokens = new Map<number, { token: string; expires: number }>();

  async request<T>(path: string, init: RequestInit = {}, token = currentUser().token): Promise<T> {
    const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'lens',
        Authorization: `Bearer ${token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      const text = await res.text();
      this.log.warn(`${init.method ?? 'GET'} ${path} → ${res.status}`);
      throw new HttpException({ message: `GitHub ${res.status}`, detail: safeMessage(text) }, res.status);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  async paginate<T>(path: string, token?: string, pick?: (page: any) => T[]): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page < 50; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const data = await this.request<any>(`${path}${sep}per_page=100&page=${page}`, {}, token);
      const items: T[] = pick ? pick(data) : data;
      out.push(...items);
      if (items.length < 100) break;
    }
    return out;
  }

  graphql<T>(query: string, variables: Record<string, unknown>): Promise<{ data: T }> {
    return this.request('/graphql', { method: 'POST', body: JSON.stringify({ query, variables }) });
  }

  private ownersCache = new Map<string, { at: number; orgs: GhOrg[] }>();
  private access = new Map<string, { at: number; permissions: NonNullable<GhRepo['permissions']> | null }>();

  /** The GitHub login the current request acts as. */
  get login(): string {
    return currentUser().login;
  }

  /**
   * Organizations the person belongs to. Cached for 5 minutes per person; `fresh` asks GitHub again, for
   * someone who just installed the App on another organization (D-058).
   */
  async orgs(fresh = false): Promise<GhOrg[]> {
    const login = this.login.toLowerCase();
    const hit = this.ownersCache.get(login);
    if (hit && Date.now() - hit.at < (fresh ? FRESH_MS : 300_000)) return hit.orgs;
    const orgs = config.auth === 'github' ? await this.installedOrgs() : await this.paginate<GhOrg>('/user/orgs');
    this.ownersCache.set(login, { at: Date.now(), orgs });
    return orgs;
  }

  /**
   * With sign-in on, a person's organizations are the ones where the App is installed and GitHub lets them
   * in: a user token reads nothing else, and GitHub's /user/orgs leaves out organizations that haven't
   * granted the App their members list.
   */
  private async installedOrgs(): Promise<GhOrg[]> {
    const { installations } = await this.request<{ installations: { account: { login: string; type: string; avatar_url: string } | null }[] }>(
      '/user/installations?per_page=100',
    );
    return installations
      .map((i) => i.account)
      .filter((a): a is NonNullable<typeof a> => !!a && a.type === 'Organization')
      .map((a) => ({ login: a.login, avatar_url: a.avatar_url, description: null }));
  }

  /** Accounts whose repos Lens may show: the person plus their organizations. */
  async allowedOwners(fresh = false): Promise<Set<string>> {
    return new Set([this.login, ...(await this.orgs(fresh)).map((o) => o.login)].map((l) => l.toLowerCase()));
  }

  /**
   * The person's own access to a repository, read with their token and cached for a minute per person,
   * or null when GitHub doesn't let them see it. Cached repository data is served only after this check.
   */
  async permissions(full: string): Promise<NonNullable<GhRepo['permissions']> | null> {
    const key = `${this.login.toLowerCase()} ${full.toLowerCase()}`;
    const hit = this.access.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.permissions;
    let permissions: NonNullable<GhRepo['permissions']> | null;
    try {
      permissions = (await this.request<GhRepo>(`/repos/${full}`)).permissions ?? { pull: true, push: false, admin: false };
    } catch (e) {
      if (!(e instanceof HttpException) || ![403, 404].includes(e.getStatus())) throw e;
      permissions = null;
    }
    this.access.set(key, { at: Date.now(), permissions });
    return permissions;
  }

  /** The owner's own repos plus every repo they can access in their organizations (collaborator-only repos elsewhere are left out). */
  async listRepos(): Promise<GhRepo[]> {
    const allowed = await this.allowedOwners();
    const repos = await this.paginate<GhRepo>('/user/repos?affiliation=owner,organization_member&sort=pushed');
    return repos.filter((r) => allowed.has(r.owner.login.toLowerCase()));
  }

  get appConfigured(): boolean {
    return !!config.app;
  }

  /** The account name GitHub shows for pull requests the App opens, or null when it is not known. */
  get appLogin(): string | null {
    return config.app?.slug ? `${config.app.slug}[bot]` : null;
  }

  get installUrl(): string | null {
    return config.app?.slug ? `https://github.com/apps/${config.app.slug}/installations/new` : null;
  }

  private appReposCache = new Map<string, { at: number; repos: Promise<Map<string, number>> }>();

  /**
   * Repos the GitHub App is installed on in the person's account and organizations, by full name →
   * installation id. Every landing card asks, so it is kept for 30 seconds per person
   * (`fresh` asks again).
   */
  appRepos(fresh = false): Promise<Map<string, number>> {
    const login = this.login.toLowerCase();
    const hit = this.appReposCache.get(login);
    if (hit && Date.now() - hit.at < (fresh ? FRESH_MS : 30_000)) return hit.repos;
    const repos = this.readAppRepos();
    this.appReposCache.set(login, { at: Date.now(), repos });
    repos.catch(() => this.appReposCache.delete(login));
    return repos;
  }

  private async readAppRepos(): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!config.app) return map;
    if (config.auth === 'github') {
      // A signed-in person's token sees exactly the installations they can use, and in them only their repos.
      const { installations } = await this.request<{ installations: { id: number }[] }>('/user/installations?per_page=100');
      for (const inst of installations) {
        const repos = await this.paginate<GhRepo>(`/user/installations/${inst.id}/repositories`, undefined, (p) => p.repositories);
        for (const r of repos) map.set(r.full_name.toLowerCase(), inst.id);
      }
      return map;
    }
    // The app is public (so organizations can install it), so anyone may install it. Only installations on
    // the owner's account or their organizations count; others are never given a token (D-017).
    const allowed = await this.allowedOwners();
    const installations = await this.request<{ id: number; account: { login: string } | null }[]>('/app/installations', {}, this.appJwt());
    for (const inst of installations) {
      if (!inst.account || !allowed.has(inst.account.login.toLowerCase())) continue;
      const token = await this.installationToken(inst.id);
      const repos = await this.paginate<GhRepo>('/installation/repositories', token, (p) => p.repositories);
      for (const r of repos) map.set(r.full_name.toLowerCase(), inst.id);
    }
    return map;
  }

  async installationToken(installationId: number): Promise<string> {
    const hit = this.installationTokens.get(installationId);
    if (hit && hit.expires > Date.now() + 60_000) return hit.token;
    const res = await this.request<{ token: string; expires_at: string }>(
      `/app/installations/${installationId}/access_tokens`,
      { method: 'POST' },
      this.appJwt(),
    );
    this.installationTokens.set(installationId, { token: res.token, expires: Date.parse(res.expires_at) });
    return res.token;
  }

  private appJwt(): string {
    if (!config.app) throw new Error('GitHub App not configured');
    const now = Math.floor(Date.now() / 1000);
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: now - 60, exp: now + 540, iss: config.app.id })}`;
    const sig = createSign('RSA-SHA256').update(unsigned).sign(config.app.privateKey, 'base64url');
    return `${unsigned}.${sig}`;
  }
}

function safeMessage(text: string): string {
  try {
    return (JSON.parse(text) as { message?: string }).message ?? 'error';
  } catch {
    return text.slice(0, 200);
  }
}
