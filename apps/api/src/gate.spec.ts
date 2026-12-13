import type { INestApplication } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import request from 'supertest';

/**
 * With sign-in on (LENS_AUTH=github), every /api route except /api/auth/* answers 401 without a
 * session, for every route the controllers declare (D-044). Made-up settings; GitHub is never called.
 */
Object.assign(process.env, {
  LENS_AUTH: 'github',
  GITHUB_TOKEN: '',
  GITHUB_OWNER: '',
  GITHUB_CLIENT_ID: 'Iv1.made-up',
  GITHUB_CLIENT_SECRET: 'made-up-client-secret',
  SESSION_SECRET: 'a-made-up-session-secret-of-enough-length',
  LENS_URL: 'http://localhost:4200',
  LENS_ALLOWED_USERS: 'alice',
  FRONTEND_ORIGINS: 'http://localhost:4200',
  PORT: '3000',
});

const { Test } = await import('@nestjs/testing');
const { AppModule } = await import('./app.module.js');
const { ApiController } = await import('./api.controller.js');
const { configure } = await import('./setup.js');
const { config } = await import('./config.js');
const { AuthService, SESSION_COOKIE } = await import('./auth/auth.service.js');
const { GithubService } = await import('./github/github.service.js');

/** Every route ApiController declares, read from Nest's own metadata, so a new route can't be missed. */
function routes(): { method: 'get' | 'post'; path: string }[] {
  const proto = ApiController.prototype as unknown as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && Reflect.hasMetadata(PATH_METADATA, proto[name] as object))
    .map((name) => {
      const handler = proto[name] as object;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) === RequestMethod.POST ? 'post' : 'get';
      const path = String(Reflect.getMetadata(PATH_METADATA, handler)).replace(':owner', 'acme').replace(':repo', 'docs');
      return { method, path: `/api/${path}`.replace(/\/+/g, '/') };
    });
}

let app: INestApplication;
let githubCalls = 0;

beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication();
  // Any GitHub call would mean a route ran without a session.
  const gh = app.get(GithubService);
  gh.request = (async () => {
    githubCalls++;
    throw new Error('GitHub must not be called');
  }) as typeof gh.request;
  configure(app);
  await app.init();
});

afterAll(() => app?.close());

const host = { Host: 'localhost:3000' };

describe('sign-in gate (LENS_AUTH=github)', () => {
  it('runs in github mode with no env token', () => {
    expect(config.auth).toBe('github');
    expect(config.githubToken).toBeUndefined();
  });

  it('finds every API route', () => {
    expect(routes().length).toBeGreaterThanOrEqual(11);
    expect(routes()).toContainEqual({ method: 'get', path: '/api/me' });
  });

  it.each(routes())('$method $path answers 401 without a session', async ({ method, path }) => {
    const res = await request(app.getHttpServer())[method](path).set(host).set('Content-Type', 'application/json').send(method === 'post' ? {} : undefined);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ statusCode: 401, message: 'Sign in with GitHub' });
  });

  it('answers 401 with a made-up session cookie, and for unknown routes', async () => {
    expect((await request(app.getHttpServer()).get('/api/repos').set(host).set('Cookie', `${SESSION_COOKIE}=made-up`)).status).toBe(401);
    expect((await request(app.getHttpServer()).get('/api/nothing-here').set(host)).status).toBe(401);
  });

  it('never called GitHub', () => {
    expect(githubCalls).toBe(0);
  });

  it('serves /api/auth/login without a session: a redirect to GitHub with state and PKCE', async () => {
    const res = await request(app.getHttpServer()).get('/api/auth/login?next=/r/acme/docs').set(host);
    expect(res.status).toBe(302);
    const url = new URL(res.headers.location);
    expect(url.host).toBe('github.com');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:4200/api/auth/callback');
    expect(String(res.headers['set-cookie'])).toMatch(/^__Host-lens_signin=.+; Path=\/; Secure; HttpOnly; SameSite=Lax/);
  });

  it('lets a signed-in person through, acting as them', async () => {
    const auth = app.get(AuthService);
    const userFor = auth.userFor.bind(auth);
    auth.userFor = async (c) => (c?.includes(`${SESSION_COOKIE}=good`) ? { login: 'alice', token: 'made-up' } : userFor(c));
    const res = await request(app.getHttpServer()).get('/api/me').set(host).set('Cookie', `${SESSION_COOKIE}=good`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ login: 'alice', auth: 'github' });
  });

  it("checks the person's own access: no read is 404, no push refuses Propose changes and Onboard", async () => {
    const gh = app.get(GithubService);
    gh.allowedOwners = async () => new Set(['alice', 'acme']);
    gh.permissions = async (full) => (full === 'acme/docs' ? { pull: true, push: false, admin: false } : null);
    const as = (r: request.Test) => r.set(host).set('Cookie', `${SESSION_COOKIE}=good`).set('Content-Type', 'application/json');
    const server = app.getHttpServer();
    expect((await as(request(server).get('/api/repos/acme/hidden/card'))).status).toBe(404);
    for (const path of ['/api/repos/acme/docs/proposals', '/api/repos/acme/docs/onboarding']) {
      const res = await as(request(server).post(path)).send({});
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/write access/);
    }
  });

  it("checks access per card in a batch: a repository the person can't read or a foreign owner fails on its own card only (D-055)", async () => {
    const gh = app.get(GithubService);
    gh.allowedOwners = async () => new Set(['alice', 'acme']);
    gh.permissions = async () => null;
    const as = (r: request.Test) => r.set(host).set('Cookie', `${SESSION_COOKIE}=good`).set('Content-Type', 'application/json');
    const server = app.getHttpServer();
    const res = await as(request(server).post('/api/repos/cards')).send({ repos: ['acme/hidden', 'evil/docs', 'acme/a/b'] });
    expect(res.status).toBe(201);
    expect(res.body.cards.map((c: { repo: string; error?: { status: number } }) => [c.repo, c.error?.status])).toEqual([
      ['acme/hidden', 404],
      ['evil/docs', 403],
      ['acme/a/b', 400],
    ]);
    expect(res.body.cards.every((c: { card?: unknown }) => c.card === undefined)).toBe(true);
    for (const repos of [undefined, [], ['x/y', 3], Array.from({ length: 25 }, (_, i) => `acme/r${i}`)]) {
      expect((await as(request(server).post('/api/repos/cards')).send({ repos })).status).toBe(400);
    }
  });

  it('refuses a cross-site sign-out', async () => {
    const res = await request(app.getHttpServer()).post('/api/auth/logout').set(host).set('Origin', 'https://evil.example').set('Content-Type', 'application/json').send({});
    expect(res.status).toBe(403);
  });
});
