import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ConnectStep } from '../../core/connect-step';
import { SessionService } from '../../core/session.service';
import { ReposPage } from '../repos/repos-page';
import { ConnectPage } from './connect-page';

const INSTALL = 'https://github.com/apps/lens-app/installations/new';
const list = (over = {}) => ({
  appConfigured: true, installUrl: INSTALL, repos: [],
  owners: [{ login: 'alice', type: 'user', avatarUrl: '' }, { login: 'acme', type: 'org', avatarUrl: '' }], ...over,
});

describe('Connect organizations (D-058)', () => {
  let http: HttpTestingController;
  let session: SessionService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '', component: ReposPage }, { path: 'connect', component: ConnectPage }], withComponentInputBinding()),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    session = TestBed.inject(SessionService);
  });

  async function open(url: string, answer = list()) {
    const h = await RouterTestingHarness.create(url);
    http.match((r) => r.url.startsWith('/api/repos')).forEach((r) => r.flush(answer));
    await h.fixture.whenStable();
    h.detectChanges();
    return h;
  }
  const text = (h: RouterTestingHarness) => h.routeNativeElement!.textContent ?? '';

  it('shows once after the first sign-in, per person', async () => {
    session.me.set({ login: 'alice', auth: 'github' });
    await open('/');
    expect(TestBed.inject(Router).url).toBe('/connect');
    const step = TestBed.inject(ConnectStep);
    expect(step.seen('Alice')).toBe(true);
    expect(step.seen('bob')).toBe(false);
    await TestBed.inject(Router).navigateByUrl('/');
    expect(TestBed.inject(Router).url).toBe('/');
  });

  it('never interrupts a local Lens on its .env token', async () => {
    session.me.set({ login: 'alice', auth: 'env-token' });
    await open('/');
    expect(TestBed.inject(Router).url).toBe('/');
  });

  it('asks for a fresh list, names what is connected and links to the install page', async () => {
    session.me.set({ login: 'alice', auth: 'github' });
    const h = await RouterTestingHarness.create('/connect');
    http.expectOne('/api/repos?fresh=1').flush(list());
    await h.fixture.whenStable();
    h.detectChanges();
    expect([...h.routeNativeElement!.querySelectorAll('.login')].map((e) => e.textContent)).toEqual(['acme']);
    expect(h.routeNativeElement!.querySelector('a.btn-cta')!.getAttribute('href')).toBe(INSTALL);
  });

  it('says what happened when GitHub returns from an install', async () => {
    session.me.set({ login: 'alice', auth: 'github' });
    expect(text(await open('/connect?installation_id=1&setup_action=install'))).toContain('Your repositories are connected');
  });

  it('tells a member that the owner was asked', async () => {
    session.me.set({ login: 'alice', auth: 'github' });
    const t = text(await open('/connect?setup_action=request'));
    expect(t).toContain('Request sent');
    expect(t).not.toContain('are connected');
  });

  it('keeps "Add an organization" on the repositories page, even with nothing to show', async () => {
    session.me.set({ login: 'alice', auth: 'env-token' });
    const h = await open('/');
    expect(h.routeNativeElement!.querySelector('.add a')!.getAttribute('href')).toBe(INSTALL);
  });
});
