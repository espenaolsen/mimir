import { Component, effect, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Api } from './api';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <header class="top">
      <div class="wrap spread" style="height: 60px">
        <a routerLink="/" class="brand">
          <span class="logo" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 15.5V9a3 3 0 0 0-3-3h-4"/><path d="M13 3.5 10.5 6 13 8.5"/></svg>
          </span>
          Mímir
        </a>
        <nav class="row">
          <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }" class="nav">
            Assigned to you
            @if (api.attentionCount() > 0) { <span class="count" [attr.aria-label]="api.attentionCount() + ' need attention'">{{ api.attentionCount() }}</span> }
          </a>
          <a routerLink="/reviewed" routerLinkActive="active" class="nav">Reviewed</a>
          <a routerLink="/settings" routerLinkActive="active" class="nav">Settings</a>
        </nav>
      </div>
    </header>
    <router-outlet />
  `,
  styles: `
    .top { background: #fff; border-bottom: 1px solid var(--border); }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; color: var(--text); text-decoration: none; }
    .logo { width: 30px; height: 30px; border-radius: 8px; background: var(--text); display: flex; align-items: center; justify-content: center; }
    .nav { padding: 8px 12px; border-radius: 6px; color: #4a505c; text-decoration: none; display: inline-flex; gap: 8px; align-items: center; }
    .nav.active { background: var(--accent-soft); color: var(--accent-dark); font-weight: 600; }
    .count { background: var(--red); color: #fff; border-radius: 999px; min-width: 20px; height: 20px; padding: 0 6px; font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
  `,
})
export class App {
  protected readonly api = inject(Api);

  constructor() {
    // "(2) Mímir" in the tab title, so finished reviews show even in a background tab.
    effect(() => {
      const n = this.api.attentionCount();
      document.title = n > 0 ? `(${n}) Mímir` : 'Mímir';
    });
  }
}
