import { Injectable } from '@angular/core';

const key = (login: string) => `lens.connect-step.${login.toLowerCase()}`;

/** Whether a person has been shown the "Connect your organizations" step in this browser (D-058). */
@Injectable({ providedIn: 'root' })
export class ConnectStep {
  /** Kept in memory too: with storage blocked, the step shows once per visit instead of forever. */
  private readonly seenNow = new Set<string>();

  seen(login: string): boolean {
    if (this.seenNow.has(key(login))) return true;
    try {
      return localStorage.getItem(key(login)) !== null;
    } catch {
      return false;
    }
  }

  markSeen(login: string) {
    this.seenNow.add(key(login));
    try {
      localStorage.setItem(key(login), '1');
    } catch {
      // Storage is blocked: seenNow still holds it for this visit.
    }
  }
}
