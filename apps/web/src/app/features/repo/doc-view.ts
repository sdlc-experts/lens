import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, linkedSignal, output, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService, UiError, toUiError } from '../../core/api.service';
import { findTarget, renderMarkdown } from '../../core/markdown';
import { Analysis, Conflicts, ProposalPr, RepoFile } from '../../core/models';
import { ToastService } from '../../core/toast.service';
import { Badges } from '../../shared/badges';
import { ErrorNote } from '../../shared/error-note';
import { Icon } from '../../shared/icon';
import { MarkdownBody } from '../../shared/markdown-body';
import { AnalysisPanel } from './analysis-panel';
import { ConflictsPanel } from './conflicts-panel';
import { ProposeMode, ProposeSheet } from './propose-sheet';

type Loadable<T> = { state: 'idle' } | { state: 'loading' } | { state: 'done'; data: T } | { state: 'error'; error: UiError };

/** A field value as plain text: a vocabulary label, a list, or the value itself. */
export function fieldText(v: unknown): string {
  if (v === null || v === undefined || v === false || v === '') return '';
  if (Array.isArray(v)) return v.map(fieldText).filter(Boolean).join(', ');
  if (typeof v === 'object') return 'label' in v ? String((v as { label: unknown }).label) : '';
  return String(v as string | number | boolean);
}

/**
 * One document, shown as LENS.md describes it (D-036, D-037): its declared title, badges, fields and relations,
 * then its text. Analyze, Propose changes and Open on GitHub are Lens's own (D-033) and work on any document.
 */
@Component({
  selector: 'app-doc-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Badges, ErrorNote, Icon, MarkdownBody, AnalysisPanel, ConflictsPanel, ProposeSheet],
  templateUrl: './doc-view.html',
  styleUrl: './doc-view.scss',
})
export class DocView {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toast = inject(ToastService);
  private readonly injector = inject(Injector);

  readonly repo = input.required<string>();
  readonly path = input.required<string>();
  readonly blobBase = input.required<string>();
  readonly mdPaths = input.required<ReadonlySet<string>>();
  /** A pull request was opened: the page refreshes the tree so it shows as waiting. */
  readonly proposed = output<ProposalPr>();

  private readonly sheet = viewChild.required(ProposeSheet);
  private readonly titleEl = viewChild<ElementRef<HTMLElement>>('titleEl');

  protected readonly file = signal<RepoFile | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<UiError | null>(null);
  private seq = 0;
  private focusPending = false;

  protected readonly analysis = linkedSignal<string, Loadable<Analysis>>({ source: this.path, computation: () => ({ state: 'idle' }) });
  protected readonly conflicts = linkedSignal<string, Loadable<Conflicts>>({ source: this.path, computation: () => ({ state: 'idle' }) });

  constructor() {
    effect(() => {
      const repo = this.repo();
      const path = this.path();
      untracked(() => void this.load(repo, path));
    });
  }

  protected async load(repo = this.repo(), path = this.path()) {
    const n = ++this.seq;
    this.loading.set(true);
    this.error.set(null);
    try {
      const f = await this.api.file(repo, path);
      if (n === this.seq) {
        this.file.set(f);
        if (this.focusPending) {
          this.focusPending = false;
          afterNextRender(() => this.focusTitle(), { injector: this.injector });
        }
      }
    } catch (e) {
      if (n === this.seq) {
        this.file.set(null);
        this.error.set(toUiError(e, 'this document'));
      }
    } finally {
      if (n === this.seq) this.loading.set(false);
    }
  }

  protected readonly title = computed(() => {
    const f = this.file();
    return f ? (f.item?.title ?? f.file.title) : '';
  });

  protected readonly kindLabel = computed(() => {
    const f = this.file();
    if (!f) return '';
    return f.kindLabel ?? (f.kind.kind === 'undeclared' ? 'Undeclared Markdown' : 'Document');
  });

  /**
   * Declared fields not already on screen: a value that is in the title, the subtitle or a badge, or a field a
   * relation shows, is left out. Which fields those are comes from the data, never from a known layout.
   */
  protected readonly fields = computed(() => {
    const it = this.file()?.item;
    if (!it) return [];
    const shown = [it.title, it.subtitle ?? '', ...it.badges.map((b) => b.text)].join(' | ').toLowerCase();
    const relations = new Set(it.relations.map((r) => r.field));
    return Object.entries(it.fields)
      .filter(([name]) => !relations.has(name))
      .map(([name, v]) => ({ name, text: fieldText(v) }))
      .filter((f) => f.text && !shown.includes(f.text.toLowerCase()));
  });

  protected readonly canPropose = computed(() => !!this.file() && (this.file()!.edit.text || !!this.file()!.edit.form?.length));

  protected readonly html = computed(() => {
    const f = this.file();
    return f ? renderMarkdown(f.body, { path: f.path, blobBase: this.blobBase(), mdPaths: this.mdPaths() }) : '';
  });

  protected async analyze() {
    const path = this.path();
    this.analysis.set({ state: 'loading' });
    try {
      const data = await this.api.analyze(this.repo(), path);
      if (this.path() === path) this.analysis.set({ state: 'done', data });
    } catch (e) {
      if (this.path() === path) this.analysis.set({ state: 'error', error: toUiError(e, 'the analysis') });
    }
  }

  protected async findConflicts() {
    const path = this.path();
    this.conflicts.set({ state: 'loading' });
    try {
      const data = await this.api.conflicts(this.repo(), path);
      if (this.path() === path) this.conflicts.set({ state: 'done', data });
    } catch (e) {
      if (this.path() === path) this.conflicts.set({ state: 'error', error: toUiError(e, 'the conflict search') });
    }
  }

  openPropose(mode: ProposeMode = 'edit', trigger?: HTMLElement) {
    this.sheet().open(mode, this.file(), { returnFocus: trigger ?? null });
  }

  protected onProposed(pr: ProposalPr) {
    this.toast.show({ kind: 'success', title: `Pull request #${pr.number} opened`, body: pr.files.join(', '), link: { href: pr.url, label: 'Open pull request on GitHub' } });
    this.proposed.emit(pr);
    void this.load();
  }

  /** Focus the title now, or as soon as the document on its way has loaded. */
  focusWhenLoaded() {
    if (this.loading()) this.focusPending = true;
    else this.focusTitle();
  }

  focusTitle() {
    this.titleEl()?.nativeElement.focus();
  }

  /** Links inside the text: other Markdown files open in Lens; #anchors scroll to their heading. */
  protected onBodyClick(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a');
    const href = a?.getAttribute('href');
    if (!a || !href) return;
    if (a.classList.contains('mdref') && href.startsWith('?path=')) {
      e.preventDefault();
      const [q, anchor] = href.slice('?path='.length).split('#');
      void this.router.navigate([], { relativeTo: this.route, queryParams: { path: decodeURIComponent(q) }, fragment: anchor || undefined });
    } else if (href.startsWith('#')) {
      e.preventDefault();
      const fragment = href.slice(1);
      findTarget(e.currentTarget as HTMLElement, fragment)?.scrollIntoView({ block: 'start' });
      // Keep the fragment in the address, so a heading's # link can be copied and shared.
      void this.router.navigate([], { relativeTo: this.route, queryParamsHandling: 'preserve', fragment, replaceUrl: true });
    }
  }

  /** Opened with a #fragment (a shared heading link, or a link from another document): scroll to it. */
  protected jumpToFragment(host: HTMLElement) {
    const fragment = this.route.snapshot.fragment;
    if (fragment) queueMicrotask(() => findTarget(host, fragment)?.scrollIntoView({ block: 'start' }));
  }
}
