import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiService } from './api.service';
import { RepoCard } from './models';
import { CARDS_PER_REQUEST, RepoStore } from './repo-store';

const card = (name: string): RepoCard => ({ access: true, installUrl: null, repo: null, project: { name } as RepoCard['project'], widgets: [] });
const tick = () => new Promise((ok) => setTimeout(ok));

describe('RepoStore cards (D-055)', () => {
  let store: RepoStore;
  let http: HttpTestingController;
  let base: string;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    store = TestBed.inject(RepoStore);
    http = TestBed.inject(HttpTestingController);
    base = TestBed.inject(ApiService).base;
  });

  afterEach(() => http.verify());

  it('asks for the cards of one render in one request, and keeps each card for the session', async () => {
    const a = store.card('acme/a');
    const b = store.card('acme/b');
    expect(store.card('acme/a')).toBe(a);
    await tick();
    const req = http.expectOne(`${base}/repos/cards`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ repos: ['acme/a', 'acme/b'] });
    req.flush({ cards: [{ repo: 'acme/b', card: card('B') }, { repo: 'acme/a', card: card('A') }] });
    await tick();
    expect(a()).toEqual({ loading: false, data: card('A') });
    expect(b()).toEqual({ loading: false, data: card('B') });
    store.card('acme/a');
    await tick();
    http.expectNone(`${base}/repos/cards`);
  });

  it('shows a card that failed with the error its own request would have had, on that card only', async () => {
    const hidden = store.card('acme/hidden');
    const ok = store.card('acme/ok');
    await tick();
    http.expectOne(`${base}/repos/cards`).flush({
      cards: [
        { repo: 'acme/hidden', error: { status: 404, body: { message: 'acme/hidden was not found' } } },
        { repo: 'acme/ok', card: card('OK') },
      ],
    });
    await tick();
    expect(hidden().error?.message).toMatch(/couldn’t find it/);
    expect(hidden().error?.details).toContain('acme/hidden was not found');
    expect(ok().data).toEqual(card('OK'));
  });

  it('asks again, alone, for a card that ran out of time in the batch', async () => {
    const slow = store.card('acme/slow');
    await tick();
    http.expectOne(`${base}/repos/cards`).flush({ cards: [{ repo: 'acme/slow' }] });
    await tick();
    expect(slow().loading).toBe(true);
    http.expectOne(`${base}/repos/acme/slow/card`).flush(card('S'));
    await tick();
    expect(slow()).toEqual({ loading: false, data: card('S') });
  });

  it('splits a long list into requests of a page each', async () => {
    for (let i = 0; i < CARDS_PER_REQUEST + 1; i++) store.card(`acme/r${i}`);
    await tick();
    const reqs = http.match(`${base}/repos/cards`);
    expect(reqs.map((r) => r.request.body.repos.length)).toEqual([CARDS_PER_REQUEST, 1]);
    reqs.forEach((r) => r.flush({ cards: r.request.body.repos.map((repo: string) => ({ repo, card: card(repo) })) }));
    await tick();
    expect(store.card(`acme/r${CARDS_PER_REQUEST}`)().data).toEqual(card(`acme/r${CARDS_PER_REQUEST}`));
  });

  it('marks every card of a batch that failed as a whole', async () => {
    const a = store.card('acme/a');
    await tick();
    http.expectOne(`${base}/repos/cards`).flush({ message: 'GitHub 502' }, { status: 502, statusText: 'Bad Gateway' });
    await tick();
    expect(a().error?.message).toMatch(/GitHub had a problem/);
  });
});
