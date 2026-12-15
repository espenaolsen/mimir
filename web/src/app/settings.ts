import { Component, computed, inject, signal } from '@angular/core';
import { Api } from './api';

const KEY = /^[A-Z][A-Z0-9_]{1,19}$/;

@Component({
  selector: 'app-settings',
  template: `
    <main class="wrap" style="padding-top: 32px; padding-bottom: 48px; max-width: 880px">
      <h1 style="font-size: 26px; margin-bottom: 6px">Settings</h1>
      <p class="muted" style="margin: 0 0 24px">Saved to <span class="mono">~/.mimir/config.json</span>.</p>

      <section class="card pad stack">
        <div>
          <h2 style="font-size: 16px; margin-bottom: 4px">Automatic reviews</h2>
          <p class="muted" style="margin: 0">
            Every 10 minutes, check for new PRs (review requested or assigned, not drafts or Renovate), review them and
            <strong>post the result to GitHub without asking</strong>. Only PRs opened after you turn this on are included.
          </p>
        </div>
        <label class="row" style="gap: 8px; cursor: pointer">
          <input type="checkbox" [checked]="api.autoReview()" (change)="setAuto($any($event.target).checked)" />
          Review new PRs automatically
        </label>
        @if (autoStatus()) { <p style="margin: 0; font-size: 13px" class="muted">{{ autoStatus() }}</p> }
      </section>

      <section class="card pad stack" style="margin-top: 16px">
        <div>
          <h2 style="font-size: 16px; margin-bottom: 4px">Jira projects</h2>
          <p class="muted" style="margin: 0">
            Reviews look for keys from these projects in the PR description, title and branch name.
            <span class="mono">TKFLYT</span> matches <span class="mono">TKFLYT-499</span>.
          </p>
        </div>

        <div class="row" aria-label="Selected projects">
          @for (k of selected(); track k) {
            <span class="tag on chip">
              <span class="mono">{{ k }}</span>
              <button type="button" (click)="remove(k)" [attr.aria-label]="'Remove ' + k">×</button>
            </span>
          } @empty {
            <span class="muted">No project selected yet.</span>
          }
        </div>

        <form class="row" (submit)="$event.preventDefault(); add(draft())" style="align-items: flex-end">
          <label class="field" style="flex: 1 1 280px">
            Add a project
            <input type="text" list="jira-projects" autocomplete="off" placeholder="Project key, e.g. TKFLYT"
                   [value]="draft()" (input)="draft.set($any($event.target).value.toUpperCase())" />
            <datalist id="jira-projects">
              @for (p of available(); track p.key) { <option [value]="p.key">{{ p.name }}</option> }
            </datalist>
          </label>
          <button class="btn primary" type="submit" [disabled]="!valid()">Add</button>
        </form>
        @if (draft() && !valid()) {
          <span class="muted" style="font-size: 12px">A project key is letters, digits and _, starting with a letter.</span>
        }

        @if (available().length) {
          <div>
            <div class="muted" style="font-size: 12px; font-weight: 600; margin-bottom: 6px">Your Jira projects</div>
            <div class="row">
              @for (p of available(); track p.key) {
                <button type="button" class="tag" [class.on]="selected().includes(p.key)" (click)="toggle(p.key)" [title]="p.name">
                  <span class="mono">{{ p.key }}</span>@if (p.name) {&nbsp;· {{ p.name }}}
                </button>
              }
            </div>
          </div>
        } @else if (listError()) {
          <p class="muted" style="font-size: 12px; margin: 0">Couldn't list projects from acli, so type the key instead. ({{ listError() }})</p>
        } @else if (loadingList()) {
          <p class="muted" style="font-size: 12px; margin: 0">Loading projects from Jira…</p>
        }

        @if (status()) { <p style="margin: 0; font-size: 13px" [class.muted]="!saveError()" [style.color]="saveError() ? 'var(--red-fg)' : null">{{ status() }}</p> }
      </section>

      <section class="card pad stack" style="margin-top: 16px">
        <div>
          <h2 style="font-size: 16px; margin-bottom: 4px">Hidden systems</h2>
          <p class="muted" style="margin: 0">
            PRs from repos starting with these systems are hidden. <span class="mono">convey</span> hides
            <span class="mono">convey-gateway</span>, <span class="mono">convey-api</span> and so on.
          </p>
        </div>
        <div class="row" aria-label="Hidden systems">
          @for (s of hiddenSystems(); track s) {
            <span class="tag on chip">
              <span class="mono">{{ s }}</span>
              <button type="button" (click)="unhide(s)" [attr.aria-label]="'Show ' + s + ' again'">×</button>
            </span>
          } @empty {
            <span class="muted">Nothing hidden.</span>
          }
        </div>
        <form class="row" (submit)="$event.preventDefault(); hide(systemDraft())" style="align-items: flex-end">
          <label class="field" style="flex: 1 1 280px">
            Hide a system
            <input type="text" autocomplete="off" placeholder="Repo prefix, e.g. convey"
                   [value]="systemDraft()" (input)="systemDraft.set($any($event.target).value.toLowerCase())" />
          </label>
          <button class="btn primary" type="submit" [disabled]="!systemDraft().trim()">Hide</button>
        </form>
        @if (systemStatus()) { <p style="margin: 0; font-size: 13px" class="muted">{{ systemStatus() }}</p> }
      </section>
    </main>
  `,
  styles: `
    .chip { gap: 6px; padding-right: 4px; }
    .chip button { background: none; border: 0; color: inherit; font-size: 15px; line-height: 1; cursor: pointer; padding: 0 4px; }
  `,
})
export class Settings {
  private readonly api = inject(Api);
  protected readonly autoStatus = signal<string | null>(null);

  protected async setAuto(enabled: boolean) {
    try {
      await this.api.saveAutoReview(enabled);
      this.autoStatus.set(enabled ? 'On. New PRs are reviewed and posted automatically.' : 'Off.');
    } catch (e) {
      this.autoStatus.set((e as Error).message);
    }
  }
  protected readonly selected = computed(() => this.api.jiraProjects() ?? []);
  protected readonly available = signal<{ key: string; name: string }[]>([]);
  protected readonly listError = signal<string | null>(null);
  protected readonly loadingList = signal(true);
  protected readonly draft = signal('');
  protected readonly valid = computed(() => KEY.test(this.draft().trim()));
  protected readonly status = signal<string | null>(null);
  protected readonly saveError = signal(false);
  protected readonly hiddenSystems = computed(() => this.api.hiddenSystems());
  protected readonly systemDraft = signal('');
  protected readonly systemStatus = signal<string | null>(null);

  constructor() {
    this.api
      .listJiraProjects()
      .then((r) => {
        this.available.set(r.projects);
        this.listError.set(r.error);
      })
      .catch((e) => this.listError.set((e as Error).message))
      .finally(() => this.loadingList.set(false));
  }

  add(key: string) {
    const k = key.trim().toUpperCase();
    if (!KEY.test(k) || this.selected().includes(k)) return;
    void this.save([...this.selected(), k]);
    this.draft.set('');
  }
  remove(key: string) { void this.save(this.selected().filter((k) => k !== key)); }
  toggle(key: string) { this.selected().includes(key) ? this.remove(key) : this.add(key); }

  hide(system: string) {
    const s = system.trim().toLowerCase().replace(/-+$/, '');
    if (!s || this.hiddenSystems().includes(s)) return;
    void this.saveSystems([...this.hiddenSystems(), s]);
    this.systemDraft.set('');
  }
  unhide(system: string) { void this.saveSystems(this.hiddenSystems().filter((x) => x !== system)); }

  private async saveSystems(systems: string[]) {
    try {
      await this.api.saveHiddenSystems(systems);
      this.systemStatus.set('Saved.');
    } catch (e) {
      this.systemStatus.set((e as Error).message);
    }
  }

  private async save(keys: string[]) {
    try {
      await this.api.saveJiraProjects(keys);
      this.saveError.set(false);
      this.status.set('Saved. Used for the inbox and for every review started from now on.');
    } catch (e) {
      this.saveError.set(true);
      this.status.set((e as Error).message);
    }
  }
}
