import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, InboxPr, ReviewSummary, StartTarget, keyOf } from './api';
import { StartDialog } from './start-dialog';

type Filter = 'all' | 'attention' | 'new' | 'running' | 'completed';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Accepts https://github.com/owner/repo/pull/123 (with optional trailing path/query) or owner/repo#123. */
function parsePrLink(text: string): StartTarget | null {
  const t = text.trim();
  const m =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(t) ??
    /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(t);
  if (!m) return null;
  const [, owner, repo, n] = m;
  return { owner, repo, number: Number(n), title: '', url: `https://github.com/${owner}/${repo}/pull/${n}`, headSha: '' };
}

interface Row {
  pr: InboxPr;
  key: string;
  s: ReviewSummary | undefined;
  stale: boolean;
  label: string;
  note: string;
  cls: string;
}

@Component({
  selector: 'app-inbox',
  imports: [RouterLink, StartDialog],
  template: `
    <main class="wrap" style="padding-top: 32px; padding-bottom: 48px">
      <div class="spread" style="margin-bottom: 20px; align-items: flex-end">
        <div>
          <h1 style="font-size: 26px; margin-bottom: 6px">Assigned to you</h1>
          <p class="muted" style="margin: 0">
            Open pull requests where you are a requested reviewer or an assignee.
            @if (hidden() > 0) { <a routerLink="/settings">{{ hidden() }} hidden by system filter</a> }
          </p>
        </div>
        <div class="row">
          <button class="btn" (click)="load()" [disabled]="loading()">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/></svg>
            {{ loading() ? 'Loading…' : 'Refresh' }}
          </button>
          <button class="btn" (click)="openLinkDialog()">Review PR by link</button>
          <button class="btn primary" (click)="startSelected()" [disabled]="selected().size === 0">
            Review selected ({{ selected().size }})
          </button>
        </div>
      </div>

      <dialog #linkDlg aria-labelledby="link-title">
        <form class="stack" (submit)="$event.preventDefault(); submitLink()">
          <h2 id="link-title" style="font-size: 18px">Review a pull request by link</h2>
          <label class="field">
            GitHub pull request link
            <input type="text" [value]="linkText()" (input)="linkText.set($any($event.target).value); linkError.set(null)"
                   placeholder="https://github.com/owner/repo/pull/123" autocomplete="off" spellcheck="false" />
          </label>
          @if (linkError()) { <span class="error-box">{{ linkError() }}</span> }
          <div class="row" style="justify-content: flex-end">
            <button type="button" class="btn" (click)="linkDlg.close()">Cancel</button>
            <button type="submit" class="btn primary" [disabled]="!linkText().trim()">Continue</button>
          </div>
        </form>
      </dialog>

      @if (error()) { <div class="error-box" style="margin-bottom: 16px">{{ error() }}</div> }
      @if (api.jiraProjects()?.length === 0) {
        <div class="card pad spread" style="margin-bottom: 16px; border-color: #f2d58a; background: #fff8e6">
          <span>Choose your Jira project (for example <span class="mono">TKFLYT</span>) so reviews can pull in the ticket.</span>
          <a class="btn" routerLink="/settings">Choose Jira project</a>
        </div>
      }

      <div class="row" role="group" aria-label="Filter" style="margin-bottom: 14px">
        @for (f of filters; track f.id) {
          <button class="tag" [class.on]="filter() === f.id" [attr.aria-pressed]="filter() === f.id" (click)="filter.set(f.id)">
            {{ f.label }} ({{ count(f.id) }})
          </button>
        }
      </div>

      @if (filter() === 'completed') {
        <div class="card" style="overflow-x: auto">
          <table class="narrow">
            <thead>
              <tr><th>Pull request</th><th>Published</th><th>Findings</th><th></th></tr>
            </thead>
            <tbody>
              @for (s of completed(); track s.owner + s.repo + s.number) {
                <tr>
                  <td>
                    <div class="title"><a [routerLink]="link(s)">{{ s.title }}</a></div>
                    <div class="muted small-line"><span class="mono">{{ s.repo }} #{{ s.number }}</span></div>
                  </td>
                  <td class="muted">{{ ago(s.publishedAt!) }}</td>
                  <td>{{ s.findings }}{{ s.high ? ' (' + s.high + ' high)' : '' }}</td>
                  <td style="text-align: right">
                    <a class="btn" [routerLink]="link(s)">Open</a>
                    <a class="btn ghost" [href]="s.url" target="_blank" rel="noopener">GitHub</a>
                  </td>
                </tr>
              } @empty {
                <tr><td colspan="4" class="muted" style="padding: 32px; text-align: center">
                  No reviews published in the last 7 days.
                </td></tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
      <div class="card" style="overflow-x: auto">
        <table>
          <thead>
            <tr>
              <th style="width: 40px"><span class="sr-only">Select</span></th>
              <th>Pull request</th><th>Jira</th><th>Size</th><th>Updated</th><th>Review</th><th></th>
            </tr>
          </thead>
          <tbody>
            @for (r of visible(); track r.key) {
              <tr [class.attention]="r.s?.needsAttention">
                <td>
                  <input type="checkbox" [checked]="selected().has(r.key)" (change)="toggle(r.key)"
                         [disabled]="busy(r)" [attr.aria-label]="'Select ' + r.pr.title" />
                </td>
                <td>
                  <div class="title">
                    @if (r.s?.needsAttention) { <span class="dot" style="background: var(--red)" aria-label="Needs your attention"></span> }
                    @if (r.s?.status === 'completed' || r.s?.status === 'failed') {
                      <a [routerLink]="link(r.pr)">{{ r.pr.title }}</a>
                    } @else {
                      <a [href]="r.pr.url" target="_blank" rel="noopener">{{ r.pr.title }}</a>
                    }
                    @if (r.pr.draft) { <span class="pill neutral">Draft</span> }
                  </div>
                  <div class="muted small-line"><span class="mono">{{ r.pr.repo }} #{{ r.pr.number }}</span> · {{ r.pr.author }}</div>
                </td>
                <td>
                  @if (r.pr.jiraKey) { <span class="pill" style="background: var(--accent-soft); color: var(--accent-dark)"><span class="mono">{{ r.pr.jiraKey }}</span></span> }
                  @else { <span class="muted">—</span> }
                </td>
                <td class="mono"><span style="color: var(--green)">+{{ r.pr.additions }}</span> <span style="color: var(--red)">−{{ r.pr.deletions }}</span><div class="muted" style="font-family: Inter">{{ r.pr.changedFiles }} files</div></td>
                <td class="muted">{{ ago(r.pr.updatedAt) }}</td>
                <td>
                  <span class="pill {{ r.cls }}">
                    @if (r.s?.status === 'running') { <span class="spinner" aria-hidden="true"></span> }
                    {{ r.label }}
                  </span>
                  <div class="muted small-line" [title]="r.note">{{ r.note }}</div>
                </td>
                <td style="text-align: right">
                  @if (!r.s) {
                    <button class="btn primary" (click)="start([r.pr])">Start review</button>
                  } @else if (busy(r)) {
                    <button class="btn" disabled>Reviewing…</button>
                  } @else if (r.s.status === 'failed' || r.stale) {
                    <button class="btn" (click)="start([r.pr])">Re-run</button>
                  } @else {
                    <a class="btn" [class.primary]="r.s.needsAttention" [routerLink]="link(r.pr)">Open</a>
                  }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="7" class="muted" style="padding: 32px; text-align: center">
                {{ loading() ? 'Loading pull requests…' : 'Nothing here.' }}
              </td></tr>
            }
          </tbody>
        </table>
      </div>
      }
      <app-start-dialog (started)="onStarted()" />
    </main>
  `,
  styles: `
    dialog { border: 1px solid var(--border); border-radius: 12px; padding: 20px 22px; width: min(520px, calc(100vw - 32px)); }
    dialog::backdrop { background: rgba(22, 24, 29, 0.35); }
    table { width: 100%; border-collapse: collapse; min-width: 980px; }
    table.narrow { min-width: 640px; }
    th { text-align: left; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); padding: 12px 14px; border-bottom: 1px solid var(--border); }
    td { padding: 14px; border-bottom: 1px solid var(--border-soft); vertical-align: middle; }
    tr.attention { background: #fffaf2; }
    .title { display: flex; gap: 8px; align-items: center; font-weight: 600; font-size: 15px; }
    .title a { color: var(--text); text-decoration: none; }
    .title a:hover { text-decoration: underline; }
    .small-line { font-size: 12px; margin-top: 4px; max-width: 280px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .spinner { width: 10px; height: 10px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
})
export class Inbox {
  protected readonly api = inject(Api);
  protected readonly prs = signal<InboxPr[]>([]);
  protected readonly hidden = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly filter = signal<Filter>('all');
  protected readonly selected = signal<Set<string>>(new Set());
  protected readonly filters: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All open' },
    { id: 'attention', label: 'Needs attention' },
    { id: 'new', label: 'Not reviewed' },
    { id: 'running', label: 'In progress' },
    { id: 'completed', label: 'Completed (7 days)' },
  ];

  protected readonly rows = computed<Row[]>(() => {
    const sums = this.api.summaries();
    return this.prs().map((pr) => {
      const key = keyOf(pr);
      const s = sums[key];
      const stale = !!s && s.status === 'completed' && !!s.reviewedSha && s.reviewedSha !== pr.headSha;
      return { pr, key, s, stale, ...describe(s, stale) };
    });
  });

  protected readonly visible = computed(() => this.rows().filter((r) => matches(r, this.filter())));

  /** Reviews published to GitHub in the last week, newest first. They are usually no longer in the inbox. */
  protected readonly completed = computed(() => {
    const cutoff = Date.now() - WEEK_MS;
    return Object.values(this.api.summaries())
      .filter((s) => s.publishedAt && new Date(s.publishedAt).getTime() >= cutoff)
      .sort((a, b) => b.publishedAt!.localeCompare(a.publishedAt!));
  });

  constructor() {
    void this.load();
  }

  async load() {
    this.loading.set(true);
    this.error.set(null);
    try {
      const res = await this.api.inbox();
      this.prs.set(res.prs);
      this.hidden.set(res.hidden);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.loading.set(false);
    }
  }

  private readonly dialog = viewChild.required(StartDialog);
  private readonly linkDlg = viewChild.required<ElementRef<HTMLDialogElement>>('linkDlg');
  private readonly router = inject(Router);
  protected readonly linkText = signal('');
  protected readonly linkError = signal<string | null>(null);
  /** The PR chosen by link; the review page is opened once its review has been started. */
  private linked: StartTarget | null = null;

  start(prs: StartTarget[]) {
    this.linked = null;
    void this.dialog().open(prs);
  }

  openLinkDialog() {
    this.linkText.set('');
    this.linkError.set(null);
    this.linkDlg().nativeElement.showModal();
  }

  submitLink() {
    const target = parsePrLink(this.linkText());
    if (!target) {
      this.linkError.set('That does not look like a GitHub pull request link, e.g. https://github.com/owner/repo/pull/123');
      return;
    }
    this.linkDlg().nativeElement.close();
    this.linked = target;
    void this.dialog().open([target]);
  }

  onStarted() {
    this.selected.set(this.empty());
    const t = this.linked;
    this.linked = null;
    // A PR from a link is usually not in the inbox, so show its review page instead of the list.
    if (t) void this.router.navigate(['/pr', t.owner, t.repo, t.number]);
  }

  startSelected() {
    const keys = this.selected();
    this.start(this.prs().filter((p) => keys.has(keyOf(p))));
  }

  empty() { return new Set<string>(); }

  toggle(key: string) {
    this.selected.update((s) => {
      const next = new Set(s);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  count(f: Filter) { return f === 'completed' ? this.completed().length : this.rows().filter((r) => matches(r, f)).length; }
  busy(r: Row) { return r.s?.status === 'queued' || r.s?.status === 'running'; }
  link(p: { owner: string; repo: string; number: number }) { return ['/pr', p.owner, p.repo, p.number]; }

  ago(iso: string) {
    const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (min < 60) return `${min} min ago`;
    if (min < 1440) return `${Math.round(min / 60)} h ago`;
    return `${Math.round(min / 1440)} d ago`;
  }
}

function matches(r: Row, f: Filter) {
  if (f === 'attention') return !!r.s?.needsAttention || r.stale;
  if (f === 'new') return !r.s;
  if (f === 'running') return r.s?.status === 'queued' || r.s?.status === 'running';
  return true;
}

function describe(s: ReviewSummary | undefined, stale: boolean): { label: string; note: string; cls: string } {
  if (!s) return { label: 'Not reviewed', note: '', cls: 'neutral' };
  switch (s.status) {
    case 'queued': return { label: 'Queued', note: s.step ?? '', cls: 'neutral' };
    case 'running': return { label: 'Reviewing', note: s.step ?? '', cls: 'warn' };
    case 'failed': return { label: 'Failed', note: s.error ?? '', cls: 'bad' };
  }
  if (stale) return { label: 'New commits', note: 'Pushed after the review. Re-run to update.', cls: 'warn' };
  const counts = `${s.findings} findings${s.high ? `, ${s.high} high` : ''}`;
  if (s.needsAttention) return { label: 'Ready for you', note: counts, cls: s.high ? 'bad' : 'ok' };
  if (s.publishedAt) return { label: 'Published', note: counts, cls: 'ok' };
  return { label: 'Reviewed', note: `${counts} · ${s.queued} queued`, cls: 'neutral' };
}
