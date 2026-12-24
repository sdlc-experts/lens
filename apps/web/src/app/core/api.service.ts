import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { Analysis, BatchCard, Change, Conflicts, OnboardingPreview, ProposalPr, ProposalPreview, RepoAnalysis, RepoCard, RepoFile, RepoList, RepoTree } from './models';

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  readonly base = environment.apiUrl;

  /** `fresh` makes the API ask GitHub again which organizations and repositories the App can reach (D-058). */
  repos(fresh = false): Promise<RepoList> {
    return firstValueFrom(this.http.get<RepoList>(`${this.base}/repos${fresh ? '?fresh=1' : ''}`));
  }

  /** The landing card: facts plus the widgets LENS.md declares (D-037). */
  card(repo: string): Promise<RepoCard> {
    return firstValueFrom(this.http.get<RepoCard>(`${this.base}/repos/${repo}/card`));
  }

  /** The cards of several repositories in one request (D-055). */
  cards(repos: string[]): Promise<{ cards: BatchCard[] }> {
    return firstValueFrom(this.http.post<{ cards: BatchCard[] }>(`${this.base}/repos/cards`, { repos }));
  }

  tree(repo: string, fresh = false): Promise<RepoTree> {
    return firstValueFrom(this.http.get<RepoTree>(`${this.base}/repos/${repo}/tree${fresh ? '?fresh=1' : ''}`));
  }

  file(repo: string, path: string): Promise<RepoFile> {
    return firstValueFrom(this.http.get<RepoFile>(`${this.base}/repos/${repo}/file`, { params: { path } }));
  }

  propose(repo: string, title: string, description: string, changes: Change[]): Promise<ProposalPr> {
    return firstValueFrom(this.http.post<ProposalPr>(`${this.base}/repos/${repo}/proposals`, { title, description, changes }));
  }

  /** The exact commit a proposal would make, checked by the API but not written (D-036). */
  preview(repo: string, changes: Change[]): Promise<ProposalPreview> {
    return firstValueFrom(this.http.post<ProposalPreview>(`${this.base}/repos/${repo}/proposals/preview`, { changes }));
  }

  /** What onboarding would write, checked but not written (M7). */
  onboardingPreview(repo: string): Promise<OnboardingPreview> {
    return firstValueFrom(this.http.post<OnboardingPreview>(`${this.base}/repos/${repo}/onboarding/preview`, {}));
  }

  /** Opens the onboarding (or refresh) pull request, as the App. */
  onboard(repo: string): Promise<ProposalPr> {
    return firstValueFrom(this.http.post<ProposalPr>(`${this.base}/repos/${repo}/onboarding`, {}));
  }

  analyze(repo: string, path: string): Promise<Analysis> {
    return firstValueFrom(this.http.post<Analysis>(`${this.base}/repos/${repo}/analysis`, { path }));
  }

  /** Analyze repository: the docs of the whole repository (D-054). */
  analyzeRepo(repo: string): Promise<RepoAnalysis> {
    return firstValueFrom(this.http.post<RepoAnalysis>(`${this.base}/repos/${repo}/repo-analysis`, {}));
  }

  conflicts(repo: string, path: string): Promise<Conflicts> {
    return firstValueFrom(this.http.post<Conflicts>(`${this.base}/repos/${repo}/conflicts`, { path }));
  }
}

/** A failure as the UI shows it: plain words + a recovery step, with technical detail kept for "Copy error details". */
export interface UiError {
  message: string;
  details: string;
}

export function toUiError(e: unknown, what: string): UiError {
  if (e instanceof HttpErrorResponse) {
    const body = e.error as { message?: string | string[]; detail?: string } | null;
    const server = [Array.isArray(body?.message) ? body.message.join(', ') : body?.message, body?.detail].filter(Boolean).join(' — ');
    const details = `${e.status} ${e.statusText} ${e.url ?? ''}\n${server || e.message}`.trim();
    if (e.status === 0) return { message: `Couldn’t reach the local API, so ${what} didn’t load. Start it with npm run api, then try again.`, details };
    if (e.status === 400 || e.status === 409) return { message: `${server || 'GitHub refused the change'}. Change it and try again.`, details };
    if (e.status === 401 || e.status === 403) return { message: server ? `${server}.` : `GitHub didn’t allow access, so ${what} didn’t load. Check the token and app access, then try again.`, details };
    if (e.status === 404) return { message: `GitHub couldn’t find it, so ${what} didn’t load. Refresh the repository and try again.`, details };
    return { message: `GitHub had a problem, so ${what} didn’t load. Try again in a moment.`, details };
  }
  const msg = e instanceof Error ? e.message : String(e);
  return { message: `Something went wrong, so ${what} didn’t load. Try again.`, details: msg };
}
