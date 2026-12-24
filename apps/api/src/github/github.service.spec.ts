import { runAs } from '../auth/request-user.js';
import { ReposService } from '../repos/repos.service.js';
import { GithubService, type GhRepo } from './github.service.js';

const repo = (full: string): GhRepo =>
  ({ name: full.split('/')[1], full_name: full, owner: { login: full.split('/')[0] } }) as GhRepo;

describe('GithubService.listRepos', () => {
  it('keeps the owner and their organizations, drops collaborator-only repos', async () => {
    process.env.GITHUB_TOKEN ??= 'test';
    const gh = new GithubService();
    const pages: Record<string, unknown[]> = {
      '/user/orgs': [{ login: 'sdlc-experts' }, { login: 'Fullhouse-Dating' }],
      '/user/repos': [repo('noamyg/madlan'), repo('sdlc-experts/site'), repo('fullhouse-dating/app'), repo('brilium/lambda')],
    };
    gh.paginate = (async (path: string) => pages[path.split('?')[0]] ?? []) as GithubService['paginate'];
    const names = (await runAs({ login: 'noamyg', token: 't' }, () => gh.listRepos())).map((r) => r.full_name);
    expect(names).toEqual(['noamyg/madlan', 'sdlc-experts/site', 'fullhouse-dating/app']);
  });
});

describe('GithubService per person (D-044)', () => {
  it("keeps each person their own organizations, never another person's", async () => {
    const gh = new GithubService();
    const orgsOf: Record<string, unknown[]> = { alice: [{ login: 'acme' }], bob: [{ login: 'other' }] };
    gh.paginate = (async (path: string) => (path.startsWith('/user/orgs') ? (orgsOf[gh.login] ?? []) : [])) as GithubService['paginate'];
    const a = await runAs({ login: 'alice', token: 't1' }, () => gh.allowedOwners());
    const b = await runAs({ login: 'bob', token: 't2' }, () => gh.allowedOwners());
    expect([...a]).toEqual(['alice', 'acme']);
    expect([...b]).toEqual(['bob', 'other']);
  });

  it('never calls GitHub outside a request', async () => {
    const gh = new GithubService();
    await expect(gh.request('/user')).rejects.toThrow('Sign in with GitHub');
  });

  it("reads a repository's permissions with the person's token, and treats 404 as no access", async () => {
    const gh = new GithubService();
    const seen: string[] = [];
    gh.request = (async (path: string) => {
      seen.push(`${gh.login} ${path}`);
      if (path === '/repos/acme/secret') throw new (await import('@nestjs/common')).HttpException('nope', 404);
      return { permissions: { pull: true, push: gh.login === 'alice', admin: false } };
    }) as GithubService['request'];
    expect(await runAs({ login: 'alice', token: 't' }, () => gh.permissions('acme/docs'))).toMatchObject({ push: true });
    expect(await runAs({ login: 'bob', token: 't' }, () => gh.permissions('acme/docs'))).toMatchObject({ push: false });
    expect(await runAs({ login: 'bob', token: 't' }, () => gh.permissions('acme/secret'))).toBeNull();
    expect(seen).toEqual(['alice /repos/acme/docs', 'bob /repos/acme/docs', 'bob /repos/acme/secret']);
  });
});

describe('Connecting an organization (D-058)', () => {
  /** GitHub before and after the App is installed on acme, 10 seconds later. */
  function connecting() {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const gh = new GithubService();
    const state = { orgs: [] as string[], calls: 0 };
    gh.paginate = (async (path: string) => {
      if (path.startsWith('/user/orgs')) {
        state.calls++;
        return state.orgs.map((login) => ({ login }));
      }
      return path.startsWith('/user/repos') ? state.orgs.map((o) => repo(`${o}/docs`)) : [];
    }) as GithubService['paginate'];
    return { gh, state, later: (ms: number) => (now += ms) };
  }
  const alice = <T>(fn: () => T) => runAs({ login: 'alice', token: 't' }, fn);
  afterEach(() => vi.restoreAllMocks());

  it('regression: a fresh list shows an organization connected a moment ago', async () => {
    const { gh, state, later } = connecting();
    const repos = new ReposService(gh);
    expect((await alice(() => repos.list())).owners.map((o) => o.login)).toEqual(['alice']);
    state.orgs = ['acme'];
    later(10_000);
    expect((await alice(() => repos.list())).owners.map((o) => o.login)).toEqual(['alice']);
    const fresh = await alice(() => repos.list(true));
    expect(fresh.owners.map((o) => o.login)).toEqual(['alice', 'acme']);
    expect(fresh.repos.map((r) => r.fullName)).toEqual(['acme/docs']);
  });

  it('asks GitHub at most once in 5 seconds, however often fresh is asked for', async () => {
    const { gh, state, later } = connecting();
    for (let i = 0; i < 5; i++) await alice(() => gh.allowedOwners(true));
    expect(state.calls).toBe(1);
    later(5_000);
    await alice(() => gh.allowedOwners(true));
    expect(state.calls).toBe(2);
  });
});
