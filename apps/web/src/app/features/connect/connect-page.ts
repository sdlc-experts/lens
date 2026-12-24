import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiService, UiError, toUiError } from '../../core/api.service';
import { ConnectStep } from '../../core/connect-step';
import { RepoList } from '../../core/models';
import { SessionService } from '../../core/session.service';
import { ErrorNote } from '../../shared/error-note';
import { Icon } from '../../shared/icon';

/**
 * "Connect your organizations" (D-058). GitHub doesn't tell Lens about organizations where the App isn't
 * installed, so this step says so and sends the person to GitHub's install page, which lists them all.
 * Shown once after the first sign-in, and again when GitHub returns here (the App's Setup URL).
 * Page pattern: a single focused task, one card, one primary action.
 */
@Component({
  selector: 'app-connect-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ErrorNote, Icon],
  template: `
    <section class="wrap">
      <article class="card banded" aria-labelledby="connect-title">
        <div class="card-band lilac"><span class="sticker">GitHub organizations</span></div>
        <div class="card-body">
          <h1 id="connect-title">{{ installed() ? 'Your repositories are connected' : 'Connect your organizations' }}</h1>
          @if (installed()) {
            <p class="callout mint" role="status">Lens can now read the repositories you chose on GitHub.</p>
          } @else if (requested()) {
            <p class="callout lilac-soft" role="status">Request sent. GitHub asked the organization’s owner to approve Lens. Its repositories appear here once they do.</p>
          } @else {
            <p>GitHub shows Lens only the organizations where the Lens app is installed. If one of yours is missing below, add it.</p>
          }

          @if (error(); as err) {
            <app-error-note [error]="err" retryLabel="Retry loading organizations" (retry)="load()" />
          } @else if (!list()) {
            <div class="skeleton" style="height: 44px; width: 100%"></div>
          } @else {
            <div class="connected">
              <h2 class="field-label" id="connected-title">Connected now</h2>
              @if (connected().length) {
                <ul class="rows" aria-labelledby="connected-title">
                  @for (o of connected(); track o.login) {
                    <li><img [src]="o.avatarUrl" alt="" width="24" height="24" /><span class="login">{{ o.login }}</span><span class="small">{{ o.type === 'org' ? 'Organization' : 'Your account' }}</span></li>
                  }
                </ul>
              } @else {
                <p class="small">Nothing yet.</p>
              }
            </div>
            <div class="acts">
              @if (list()!.installUrl; as url) {
                <a class="btn" [class.btn-cta]="!returned()" [class.btn-light]="returned()" [href]="url"><app-icon name="github" [size]="18" />{{ returned() ? 'Add another organization' : 'Add an organization' }}</a>
              }
              <a class="btn" [class.btn-cta]="returned()" [class.btn-light]="!returned()" routerLink="/">Go to repositories</a>
            </div>
            <p class="small">Not an owner of the organization? Choose it on GitHub anyway, and GitHub asks its owner to approve.</p>
          }
        </div>
      </article>
    </section>
  `,
  styles: `
    :host { display: flex; flex: 1; }
    .wrap { margin: auto; padding: 48px 0; width: 100%; max-width: 560px; }
    .card-body { display: flex; flex-direction: column; align-items: stretch; gap: 16px; }
    h1 { font-size: var(--text-xl); }
    p, .callout, h2 { margin: 0; }
    .connected { display: flex; flex-direction: column; gap: 8px; }
    .connected h2 { font-size: var(--text-md); }
    .rows { margin: 0; }
    .rows li { display: flex; align-items: center; gap: 12px; }
    .rows img { border-radius: 50%; }
    .login { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
    .acts { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; }
  `,
})
export class ConnectPage {
  private readonly api = inject(ApiService);
  private readonly session = inject(SessionService);
  /** Query param GitHub adds when it returns here. It only picks the words shown; what is connected comes from the API. */
  readonly setupAction = input<string | null>(null, { alias: 'setup_action' });

  protected readonly list = signal<RepoList | null>(null);
  protected readonly error = signal<UiError | null>(null);
  protected readonly installed = computed(() => ['install', 'update'].includes(this.setupAction() ?? ''));
  protected readonly requested = computed(() => this.setupAction() === 'request');
  protected readonly returned = computed(() => this.installed() || this.requested());

  /** Accounts Lens can read: with sign-in on, every organization listed has the App installed. */
  protected readonly connected = computed(() => {
    const l = this.list();
    const signIn = this.session.me()?.auth === 'github';
    return (l?.owners ?? []).filter((o) => (signIn && o.type === 'org') || l!.repos.some((r) => r.appAccess && r.owner.toLowerCase() === o.login.toLowerCase()));
  });

  constructor() {
    const step = inject(ConnectStep);
    const router = inject(Router);
    effect(() => {
      const me = this.session.me();
      if (me) step.markSeen(me.login);
    });
    // No App, or no known install page: there is nothing to do here.
    effect(() => {
      const l = this.list();
      if (l && !l.installUrl) void router.navigateByUrl('/', { replaceUrl: true });
    });
    this.load();
  }

  protected load() {
    this.error.set(null);
    this.api.repos(true).then((l) => this.list.set(l)).catch((e) => this.error.set(toUiError(e, 'your organizations')));
  }
}
