import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ReviewSummary, ReviewedPr, keyOf } from './api';

type StateFilter = 'all' | 'open' | 'merged' | 'closed';

@Component({
  selector: 'app-reviewed',
  imports: [RouterLink],
  template: `
    <main class="wrap" style="padding-top: 32px; padding-bottom: 48px">
      <div class="spread" style="margin-bottom: 20px; align-items: flex-end">
        <div>
          <h1 style="font-size: 26px; margin-bottom: 6px">Reviewed</h1>
          <p class="muted" style="margin: 0">Pull requests you have reviewed before, including merged and closed ones.</p>
        </div>
        <button class="e-btn e-btn--secondary" (click)="load()" [disabled]="loading()"><span class="e-btn__title">{{ loading() ? 'Loading…' : 'Refresh' }}</span></button>
      </div>

      @if (error()) { <div class="error-box" style="margin-bottom: 16px">{{ error() }}</div> }

      <div class="row" role="group" aria-label="Filter by state" style="margin-bottom: 14px">
        @for (f of filters; track f.id) {
          <button class="tag" [class.on]="filter() === f.id" [attr.aria-pressed]="filter() === f.id" (click)="filter.set(f.id)">
            {{ f.label }} ({{ count(f.id) }})
          </button>
        }
      </div>

      <div class="card" style="overflow-x: auto">
        <table>
          <thead>
            <tr><th>Pull request</th><th>State</th><th>Updated</th><th>Stored review</th><th></th></tr>
          </thead>
          <tbody>
            @for (p of visible(); track p.key) {
              <tr>
                <td>
                  <div class="title">
                    @if (p.review) { <a [routerLink]="['/pr', p.pr.owner, p.pr.repo, p.pr.number]">{{ p.pr.title }}</a> }
                    @else { <a [href]="p.pr.url" target="_blank" rel="noopener">{{ p.pr.title }}</a> }
                  </div>
                  <div class="muted small-line"><span class="mono">{{ p.pr.repo }} #{{ p.pr.number }}</span>@if (p.pr.author) { · {{ p.pr.author }} }</div>
                </td>
                <td>
                  @if (p.pr.state) { <span class="pill {{ stateClass(p.pr.state) }}">{{ cap(p.pr.state) }}</span> }
                  @else { <span class="muted">—</span> }
                </td>
                <td class="muted">{{ ago(p.pr.updatedAt) }}</td>
                <td>
                  @if (p.review; as r) {
                    <span class="pill {{ r.publishedAt ? 'ok' : 'neutral' }}">{{ r.publishedAt ? 'Published' : 'Not published' }}</span>
                    @if (r.incomplete) { <span class="pill warn" title="The model returned next to nothing; re-run with a stronger model">Incomplete</span> }
                    <div class="muted small-line">{{ r.findings }} findings{{ r.high ? ', ' + r.high + ' high' : '' }}</div>
                  } @else { <span class="muted">—</span> }
                </td>
                <td style="text-align: right">
                  @if (p.review) { <a class="e-btn e-btn--secondary" [routerLink]="['/pr', p.pr.owner, p.pr.repo, p.pr.number]"><span class="e-btn__title">Open</span></a> }
                  <a class="e-btn e-btn--tertiary" [href]="p.pr.url" target="_blank" rel="noopener"><span class="e-btn__title">GitHub</span></a>
                </td>
              </tr>
            } @empty {
              <tr><td colspan="5" class="muted" style="padding: 32px; text-align: center">
                {{ loading() ? 'Loading reviewed pull requests…' : 'Nothing here.' }}
              </td></tr>
            }
          </tbody>
        </table>
      </div>
    </main>
  `,
  styles: `
    table { width: 100%; border-collapse: collapse; min-width: 760px; }
    th { text-align: left; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); padding: 12px 14px; border-bottom: 1px solid var(--border); }
    td { padding: 14px; border-bottom: 1px solid var(--border-soft); vertical-align: middle; }
    .title { font-weight: 600; font-size: 15px; }
    .title a { color: var(--text); text-decoration: none; }
    .title a:hover { text-decoration: underline; }
    .small-line { font-size: 12px; margin-top: 4px; }
  `,
})
export class Reviewed {
  private readonly api = inject(Api);
  protected readonly prs = signal<ReviewedPr[]>([]);
  protected readonly reviews = signal<Record<string, ReviewSummary>>({});
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly filter = signal<StateFilter>('all');
  protected readonly filters: { id: StateFilter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'open', label: 'Open' },
    { id: 'merged', label: 'Merged' },
    { id: 'closed', label: 'Closed' },
  ];

  private readonly rows = computed(() => {
    const sums = this.reviews();
    return this.prs().map((pr) => ({ pr, key: keyOf(pr), review: sums[keyOf(pr)] as ReviewSummary | undefined }));
  });
  protected readonly visible = computed(() => this.rows().filter((r) => this.filter() === 'all' || r.pr.state === this.filter()));

  constructor() {
    void this.load();
  }

  async load() {
    this.loading.set(true);
    this.error.set(null);
    try {
      const res = await this.api.reviewed();
      this.prs.set(res.prs);
      this.reviews.set(Object.fromEntries(res.reviews.map((s) => [keyOf(s), s])));
      if (res.error) this.error.set(`Couldn't list reviews from GitHub (${res.error}). Showing locally published reviews only.`);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.loading.set(false);
    }
  }

  count(f: StateFilter) { return f === 'all' ? this.prs().length : this.prs().filter((p) => p.state === f).length; }
  cap(s: string) { return s.charAt(0).toUpperCase() + s.slice(1); }
  stateClass(s: string) { return s === 'open' ? 'ok' : s === 'merged' ? 'neutral' : 'bad'; }

  ago(iso: string) {
    const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (min < 60) return `${Math.max(min, 0)} min ago`;
    if (min < 1440) return `${Math.round(min / 60)} h ago`;
    return `${Math.round(min / 1440)} d ago`;
  }
}
