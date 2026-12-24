import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { ApiService, UiError, toUiError } from '../../core/api.service';
import { ConnectStep } from '../../core/connect-step';
import { RepoList } from '../../core/models';
import { SessionService } from '../../core/session.service';
import { ErrorNote } from '../../shared/error-note';
import { Icon } from '../../shared/icon';
import { RepoCardComponent } from './repo-card';

type Show = 'all' | 'access' | 'no-access';
type SortKey = 'pushed' | 'name';

const PAGE = 24;

/**
 * Page pattern: List / Index (page-patterns #1), with cards for rows. The catalog prefers a table, but Noam chose
 * cards (D-037): projects keep different docs, so no shared columns fit, and each card shows what its LENS.md
 * declares. The rest of the pattern holds: search with `/`, one Filters control with chips, default sort,
 * pagination always shown.
 */
@Component({
  selector: 'app-repos-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ErrorNote, RepoCardComponent],
  templateUrl: './repos-page.html',
  styleUrl: './repos-page.scss',
  host: { '(document:keydown)': 'onKey($event)', '(document:click)': 'onDocClick($event)' },
})
export class ReposPage {
  private readonly api = inject(ApiService);
  private readonly injector = inject(Injector);
  private readonly searchBox = viewChild<ElementRef<HTMLInputElement>>('searchBox');
  private readonly filtersBtn = viewChild<ElementRef<HTMLButtonElement>>('filtersBtn');
  private readonly filtersPanel = viewChild<ElementRef<HTMLElement>>('filtersPanel');
  private readonly grid = viewChild<ElementRef<HTMLElement>>('grid');

  protected readonly list = signal<RepoList | null>(null);
  protected readonly error = signal<UiError | null>(null);
  protected readonly query = signal('');
  protected readonly show = signal<Show>('all');
  /** 'all' or an account login (D-016). */
  protected readonly owner = signal('all');
  protected readonly sort = signal<SortKey>('pushed');
  protected readonly page = signal(0);
  protected readonly filtersOpen = signal(false);

  protected readonly owners = computed(() => this.list()?.owners ?? []);
  protected readonly me = computed(() => this.owners().find((o) => o.type === 'user')?.login ?? '');

  constructor() {
    // After the first sign-in, show how to connect organizations: GitHub never tells Lens which are missing (D-058).
    const session = inject(SessionService);
    const step = inject(ConnectStep);
    const router = inject(Router);
    effect(() => {
      const me = session.me();
      if (me?.auth === 'github' && !step.seen(me.login)) void router.navigateByUrl('/connect', { replaceUrl: true });
    });
    this.load();
  }

  protected load(fresh = false) {
    this.error.set(null);
    this.api.repos(fresh).then((l) => this.list.set(l)).catch((e) => this.error.set(toUiError(e, 'your repositories')));
  }

  protected readonly filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const show = this.show();
    const sort = this.sort();
    return (this.list()?.repos ?? [])
      .filter((r) => this.owner() === 'all' || r.owner.toLowerCase() === this.owner().toLowerCase())
      .filter((r) => !q || r.fullName.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q))
      .filter((r) => (show === 'access' ? r.appAccess : show === 'no-access' ? !r.appAccess : true))
      .sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : b.pushedAt.localeCompare(a.pushedAt)));
  });
  /** Cards are requested only for the page on screen. */
  protected readonly shown = computed(() => this.filtered().slice(this.page() * PAGE, (this.page() + 1) * PAGE));
  protected readonly range = computed(() => {
    const total = this.filtered().length;
    return { from: total ? this.page() * PAGE + 1 : 0, to: Math.min(total, (this.page() + 1) * PAGE), total, last: (this.page() + 1) * PAGE >= total };
  });
  protected readonly filterCount = computed(() => (this.show() !== 'all' ? 1 : 0) + (this.owner() !== 'all' ? 1 : 0));
  protected readonly activeFilters = computed(() => !!this.query() || this.filterCount() > 0);

  protected setQuery(v: string) {
    this.query.set(v);
    this.page.set(0);
  }

  protected setShow(v: string) {
    this.show.set(v as Show);
    this.page.set(0);
  }

  protected setOwner(v: string) {
    this.owner.set(v);
    this.page.set(0);
  }

  protected setSort(v: string) {
    this.sort.set(v as SortKey);
    this.page.set(0);
  }

  protected clearAll() {
    this.owner.set('all');
    this.query.set('');
    this.show.set('all');
    this.page.set(0);
  }

  protected goPage(n: number) {
    this.page.set(n);
    // The grid's own region scrolls on wide screens, the whole page on a phone: reset both.
    this.grid()?.nativeElement.closest('.scroller')?.scrollTo({ top: 0 });
    this.grid()?.nativeElement.closest('.page')?.scrollTo({ top: 0 });
  }

  protected toggleFilters() {
    const open = !this.filtersOpen();
    this.filtersOpen.set(open);
    if (open) afterNextRender(() => this.filtersPanel()?.nativeElement.querySelector<HTMLElement>('select')?.focus(), { injector: this.injector });
  }

  private closeFilters(restoreFocus: boolean) {
    if (!this.filtersOpen()) return;
    this.filtersOpen.set(false);
    if (restoreFocus) this.filtersBtn()?.nativeElement.focus();
  }

  protected onDocClick(e: MouseEvent) {
    const t = e.target as Node;
    if (this.filtersOpen() && !this.filtersPanel()?.nativeElement.contains(t) && !this.filtersBtn()?.nativeElement.contains(t)) this.closeFilters(false);
  }

  protected onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (e.key === 'Escape' && this.filtersOpen()) {
      this.closeFilters(true);
      return;
    }
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable) {
      e.preventDefault();
      this.searchBox()?.nativeElement.focus();
    }
  }
}
