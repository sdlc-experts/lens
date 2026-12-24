import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('./features/repos/repos-page').then((m) => m.ReposPage), title: 'Lens | SDLC Experts' },
  { path: 'r/:owner/:repo', loadComponent: () => import('./features/repo/repo-page').then((m) => m.RepoPage), title: 'Lens | SDLC Experts' },
  // Connect organizations (D-058). Also the GitHub App's Setup URL: GitHub returns here after an install or a request.
  { path: 'connect', loadComponent: () => import('./features/connect/connect-page').then((m) => m.ConnectPage), title: 'Connect organizations · Lens | SDLC Experts' },
  // Lens's own sign-in pages (D-045). They show only when this Lens has sign-in on.
  { path: 'sign-in', loadComponent: () => import('./features/sign-in/sign-in-page').then((m) => m.SignInPage), data: { kind: 'sign-in' }, title: 'Sign in · Lens | SDLC Experts' },
  { path: 'signed-out', loadComponent: () => import('./features/sign-in/sign-in-page').then((m) => m.SignInPage), data: { kind: 'signed-out' }, title: 'Signed out · Lens | SDLC Experts' },
  { path: 'not-allowed', loadComponent: () => import('./features/sign-in/sign-in-page').then((m) => m.SignInPage), data: { kind: 'not-allowed' }, title: 'Not allowed · Lens | SDLC Experts' },
  { path: '**', redirectTo: '' },
];
