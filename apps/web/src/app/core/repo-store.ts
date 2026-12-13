import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, WritableSignal, inject, signal } from '@angular/core';
import { ApiService, UiError, toUiError } from './api.service';
import { BatchCard, RepoCard, RepoTree } from './models';

export interface Loaded<T> {
  loading: boolean;
  data?: T;
  error?: UiError;
}

/** Most cards one request asks for: a page of the landing (D-055). */
export const CARDS_PER_REQUEST = 24;

/** At most this many card requests at once, so a long repository list doesn't flood the API. */
const CARD_CONCURRENCY = 2;

/** Caches cards and trees per repository for the session, so moving between pages is instant. */
@Injectable({ providedIn: 'root' })
export class RepoStore {
  private readonly api = inject(ApiService);
  private readonly cards = new Map<string, WritableSignal<Loaded<RepoCard>>>();
  private readonly trees = new Map<string, WritableSignal<Loaded<RepoTree>>>();
  private pending: string[] = [];
  private flushing = false;
  private queue: (() => Promise<void>)[] = [];
  private running = 0;

  /**
   * The repository's landing card, loaded on first use. Cards asked for in the same render go out
   * together, a page per request, so a page of cards is one API call (D-055).
   */
  card(repo: string) {
    let s = this.cards.get(repo);
    if (!s) {
      s = signal<Loaded<RepoCard>>({ loading: true });
      this.cards.set(repo, s);
      this.pending.push(repo);
      if (!this.flushing) {
        this.flushing = true;
        setTimeout(() => this.flush());
      }
    }
    return s.asReadonly();
  }

  /** The project tree, loaded on first use; `refresh` re-reads it from GitHub and keeps the old one on screen meanwhile. */
  tree(repo: string) {
    let s = this.trees.get(repo);
    if (!s) {
      s = signal<Loaded<RepoTree>>({ loading: true });
      this.trees.set(repo, s);
      this.loadTree(repo, s, false);
    }
    return s.asReadonly();
  }

  refreshTree(repo: string) {
    const s = this.trees.get(repo);
    if (!s) return this.tree(repo);
    s.update((v) => ({ ...v, loading: true, error: undefined }));
    this.loadTree(repo, s, true);
    this.cards.delete(repo); // the card may have changed too
    return s.asReadonly();
  }

  private loadTree(repo: string, s: WritableSignal<Loaded<RepoTree>>, fresh: boolean) {
    this.api
      .tree(repo, fresh)
      .then((data) => s.set({ loading: false, data }))
      .catch((e) => s.update((v) => ({ loading: false, data: v.data, error: toUiError(e, 'this repository') })));
  }

  private flush() {
    this.flushing = false;
    const repos = this.pending;
    this.pending = [];
    for (let i = 0; i < repos.length; i += CARDS_PER_REQUEST) {
      const batch = repos.slice(i, i + CARDS_PER_REQUEST);
      // The signals of this batch: a refresh may replace a repository's card meanwhile, and that one loads on its own.
      const sigs = new Map(batch.map((repo) => [repo, this.cards.get(repo)!]));
      this.enqueue(() =>
        this.api
          .cards(batch)
          .then(({ cards }) => {
            const byRepo = new Map(cards.map((c) => [c.repo, c]));
            sigs.forEach((sig, repo) => this.settle(repo, sig, byRepo.get(repo)));
          })
          .catch((e) => sigs.forEach((sig) => sig.set({ loading: false, error: toUiError(e, 'this repository') }))),
      );
    }
  }

  /** One card of a batch; one that ran out of time is asked for alone. */
  private settle(repo: string, sig: WritableSignal<Loaded<RepoCard>>, c: BatchCard | undefined) {
    if (c?.card) return sig.set({ loading: false, data: c.card });
    if (c?.error) {
      const e = new HttpErrorResponse({ status: c.error.status, error: c.error.body, url: `${this.api.base}/repos/${repo}/card` });
      return sig.set({ loading: false, error: toUiError(e, 'this repository') });
    }
    this.enqueue(() =>
      this.api
        .card(repo)
        .then((data) => sig.set({ loading: false, data }))
        .catch((e) => sig.set({ loading: false, error: toUiError(e, 'this repository') })),
    );
  }

  private enqueue(job: () => Promise<void>) {
    this.queue.push(job);
    this.pump();
  }

  private pump() {
    while (this.running < CARD_CONCURRENCY && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      void job().finally(() => {
        this.running--;
        this.pump();
      });
    }
  }
}
