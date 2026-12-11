import { Component, effect, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Api } from './api';
import { Theme } from './theme';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <header class="top">
      <div class="wrap spread" style="height: 60px">
        <a routerLink="/" class="brand">
          <span class="logo" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 15.5V9a3 3 0 0 0-3-3h-4"/><path d="M13 3.5 10.5 6 13 8.5"/></svg>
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
          <select class="theme" aria-label="Theme" [value]="theme.mode()" (change)="theme.set($any($event.target).value)">
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </nav>
      </div>
    </header>
    <router-outlet />
  `,
  styles: `
    .top { background: var(--header-bg); color: var(--header-fg); border-bottom: 3px solid var(--brand); }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 18px; color: var(--header-fg); text-decoration: none; }
    .logo { width: 30px; height: 30px; border-radius: 8px; background: var(--brand); display: flex; align-items: center; justify-content: center; }
    .nav { padding: 8px 12px; border-radius: 999px; color: var(--header-nav); text-decoration: none; display: inline-flex; gap: 8px; align-items: center; }
    .nav:hover { color: var(--header-fg); }
    .nav.active { background: var(--header-active-bg); color: var(--header-fg); font-weight: 600; box-shadow: inset 0 -2px 0 var(--brand); }
    .theme { width: auto; padding: 4px 8px; margin-left: 8px; font-size: 13px; }
    .count { background: var(--red); color: #fff; border-radius: 999px; min-width: 20px; height: 20px; padding: 0 6px; font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
  `,
})
export class App {
  protected readonly api = inject(Api);
  protected readonly theme = inject(Theme);

  constructor() {
    // "(2) Mímir" in the tab title, so finished reviews show even in a background tab.
    effect(() => {
      const n = this.api.attentionCount();
      document.title = n > 0 ? `(${n}) Mímir` : 'Mímir';
    });
  }
}
