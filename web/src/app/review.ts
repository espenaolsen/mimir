import { Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, Finding, OwnComment, PrRef, ReviewRecord, keyOf, tagHue } from './api';
import { Changes } from './changes';
import { Flow } from './flow';
import { StartDialog } from './start-dialog';

type Tab = 'findings' | 'changes' | 'flow' | 'jira';

@Component({
  selector: 'app-review',
  imports: [RouterLink, StartDialog, Changes, Flow],
  template: `
    @if (record(); as r) {
      <section class="head">
        <div class="wrap" style="padding-top: 20px">
          <div class="row muted" style="font-size: 13px; margin-bottom: 10px">
            <a routerLink="/">Assigned to you</a><span aria-hidden="true">/</span><span class="mono">{{ r.repo }} #{{ r.number }}</span>
          </div>
          <div class="spread" style="align-items: flex-start">
            <div style="flex: 1 1 560px; min-width: 0">
              <h1 style="font-size: 24px; margin-bottom: 10px">{{ r.title }}</h1>
              @if (r.pr; as pr) {
                <div class="row muted" style="font-size: 13px">
                  <span>{{ pr.author }} wants to merge</span>
                  <code class="branch">{{ pr.headRef }}</code><span aria-hidden="true">→</span><code class="branch">{{ pr.baseRef }}</code>
                  <span>{{ pr.files.length }} files</span>
                  @if (r.jira) { <span class="pill" style="background: var(--accent-soft); color: var(--accent-dark)"><span class="mono">{{ r.jira.key }}</span> · {{ r.jira.status }}</span> }
                  <span>Model: {{ r.model ?? "Copilot's default" }}{{ r.reasoningEffort ? ' (' + r.reasoningEffort + ')' : '' }}</span>
                  @if (r.usage; as u) {
                    <span [title]="u.calls + ' model call(s). Cost in money is not reported by Copilot.'">Used: {{ u.models.join(', ') || 'unknown model' }} · {{ u.totalTokens.toLocaleString() }} tokens ({{ u.inputTokens.toLocaleString() }} in, {{ u.outputTokens.toLocaleString() }} out)</span>
                  }
                  @if (r.result) { <a [href]="api.promptUrl(ref())" target="_blank" rel="noopener">Show prompt</a> }
                </div>
                <details class="desc">
                  <summary>PR description</summary>
                  <div class="desc-body">{{ pr.body.trim() || 'No description.' }}</div>
                </details>
              }
            </div>
            <div class="row">
              <a class="e-btn e-btn--secondary" [href]="r.url" target="_blank" rel="noopener"><span class="e-btn__title">Open on GitHub</span></a>
              <button class="e-btn e-btn--secondary" (click)="rerun()" [disabled]="running()"><span class="e-btn__title">Re-run review</span></button>
              <a class="e-btn e-btn--primary" [routerLink]="['publish']" [class.disabled]="!r.result"><span class="e-btn__title">Review &amp; publish ({{ queuedCount() }})</span></a>
            </div>
          </div>

          @if (r.incomplete && r.status === 'completed') {
            <div class="banner warn" role="alert">
              <div class="spread">
                <div>
                  <strong>This review looks incomplete.</strong> The model may be too small for this PR. Try Re-run review with a stronger model.
                  <div style="margin-top: 4px; font-size: 12px">{{ r.incomplete }}</div>
                </div>
                <button class="e-btn e-btn--secondary" (click)="rerun()" [disabled]="running()"><span class="e-btn__title">Re-run review</span></button>
              </div>
            </div>
          }
          @if (r.result) {
            <div class="banner {{ matchClass() }}">
              <strong>{{ matchText() }}</strong> {{ r.result.summary }}
            </div>
          }
          @if (r.jiraError) { <div class="error-box" style="margin-top: 12px">Jira: {{ r.jiraError }}</div> }

          <div role="tablist" class="tabs">
            <button role="tab" [attr.aria-selected]="tab() === 'findings'" [class.on]="tab() === 'findings'" (click)="tab.set('findings')">
              Findings <span class="badge">{{ r.result?.findings?.length ?? 0 }}</span>
            </button>
            <button role="tab" [attr.aria-selected]="tab() === 'changes'" [class.on]="tab() === 'changes'" (click)="tab.set('changes')">
              Changes <span class="badge">{{ chunkBadge() }}</span>
            </button>
            <button role="tab" [attr.aria-selected]="tab() === 'flow'" [class.on]="tab() === 'flow'" (click)="tab.set('flow')">
              Flow <span class="badge">{{ r.result?.flow ? '•' : '—' }}</span>
            </button>
            <button role="tab" [attr.aria-selected]="tab() === 'jira'" [class.on]="tab() === 'jira'" (click)="tab.set('jira')">
              Jira &amp; scope <span class="badge">{{ coverage() }}</span>
            </button>
          </div>
        </div>
      </section>

      <main class="wrap" style="padding-top: 24px; padding-bottom: 48px">
        @if (error()) { <div class="error-box" style="margin-bottom: 16px">{{ error() }}</div> }

        @if (r.status === 'queued' || r.status === 'running') {
          <div class="card pad row"><span class="spinner" aria-hidden="true"></span> {{ r.step }}</div>
        } @else if (r.status === 'failed') {
          <div class="error-box">The review failed: {{ r.error }}</div>
        }

        @if (r.result; as res) {
          @if (tab() === 'findings') {
            <div class="layout">
              <div class="main stack">
                <div class="row" role="group" aria-label="Filter by tag">
                  <button class="tag" [class.on]="!tagFilter()" (click)="tagFilter.set(null)">All</button>
                  @for (t of usedTags(); track t) {
                    <button class="tag colored" [class.on]="tagFilter() === t" [style.--h]="hue(t)" (click)="tagFilter.set(t)">{{ t }}</button>
                  }
                </div>

                @for (f of visibleFindings(); track f.id) {
                  @let st = r.findingState[f.id] ?? {};
                  @let tags = st.tags ?? f.tags;
                  <article class="card pad finding" [class.queued]="st.queued" [class.dismissed]="st.dismissed">
                    <div class="spread" style="margin-bottom: 8px">
                      <div class="row">
                        <span class="pill sev-{{ f.severity }}">{{ cap(f.severity) }}</span>
                        @for (t of api.tags(); track t) {
                          @if (tags.includes(t) || editingTags() === f.id) {
                            <button class="tag colored" [class.on]="tags.includes(t)" [style.--h]="hue(t)" [disabled]="editingTags() !== f.id"
                                    (click)="toggleTag(f, tags, t)">{{ t }}</button>
                          }
                        }
                        <button class="e-btn e-btn--tertiary e-btn--sm" (click)="editingTags.set(editingTags() === f.id ? null : f.id)"><span class="e-btn__title">{{ editingTags() === f.id ? 'Done' : 'Edit tags' }}</span></button>
                        @if (tags.length === 0) { <span class="pill bad">Needs a tag</span> }
                      </div>
                      <span class="mono muted">
                        @if (f.path) { {{ f.path }}{{ f.line ? ':' + f.line : '' }} }
                        @if (!f.inline) { · goes in the summary }
                      </span>
                    </div>
                    <h3 style="font-size: 15px; margin-bottom: 10px">{{ f.title }}</h3>
                    @if (f.explanation) {
                      <p style="margin: 0 0 12px; color: var(--text-2); line-height: 1.55">{{ f.explanation }}</p>
                    }
                    <label class="field" style="margin-bottom: 12px">
                      Comment (posted to GitHub as written)
                      <textarea rows="5" [value]="st.comment ?? f.suggestedComment" (change)="saveComment(f, $any($event.target).value)"></textarea>
                    </label>
                    <div class="row">
                      @if (st.queued) {
                        <button class="e-btn e-btn--secondary" (click)="update(f, { queued: false })"><span class="e-btn__title">Remove from review</span></button>
                        <span class="pill ok">Queued for GitHub</span>
                      } @else {
                        <button class="e-btn e-btn--primary" (click)="update(f, { queued: true })"><span class="e-btn__title">Add to review</span></button>
                      }
                      @if (f.path && f.line) { <button class="e-btn e-btn--secondary" (click)="showInDiff(f)"><span class="e-btn__title">Show in diff</span></button> }
                      <button class="e-btn e-btn--tertiary" (click)="update(f, { dismissed: !st.dismissed })"><span class="e-btn__title">{{ st.dismissed ? 'Restore' : 'Dismiss' }}</span></button>
                    </div>
                  </article>
                } @empty {
                  <div class="card pad muted">No findings{{ tagFilter() ? ' with this tag' : '' }}.</div>
                }
              </div>

              <aside class="side stack">
                <section class="card pad">
                  <h2 style="font-size: 15px; margin-bottom: 12px">Description vs code</h2>
                  <ul class="plain">
                    @for (c of res.descriptionClaims; track $index) {
                      <li><span class="pill {{ claimClass(c.status) }}">{{ cap(c.status) }}</span>
                        <div><div>{{ c.claim }}</div><div class="muted" style="font-size: 12px">{{ c.evidence }}</div></div></li>
                    } @empty { <li class="muted">The description makes no checkable claims.</li> }
                  </ul>
                </section>

                <section class="card pad">
                  <h2 style="font-size: 15px; margin-bottom: 12px">Your own comment</h2>
                  <div class="stack">
                    <label class="field">File
                      <select [value]="draftPath()" (change)="draftPath.set($any($event.target).value)">
                        @for (file of r.pr?.files ?? []; track file.path) { <option [value]="file.path">{{ file.path }}</option> }
                      </select>
                    </label>
                    <label class="field">Line (new file)
                      <input type="number" min="1" [value]="draftLine() ?? ''" (input)="draftLine.set(+$any($event.target).value || null)" />
                    </label>
                    <div class="row" role="group" aria-label="Tags">
                      @for (t of api.tags(); track t) {
                        <button class="tag colored" [class.on]="draftTags().includes(t)" [style.--h]="hue(t)" (click)="toggleDraftTag(t)">{{ t }}</button>
                      }
                    </div>
                    <label class="field">Comment
                      <textarea [value]="draftBody()" (input)="draftBody.set($any($event.target).value)"></textarea>
                    </label>
                    <button class="e-btn e-btn--primary" (click)="addComment()" [disabled]="!draftBody().trim() || !draftLine() || draftTags().length === 0"><span class="e-btn__title">Add comment</span></button>
                  </div>
                  @for (c of r.ownComments; track c.id) {
                    <div class="own">
                      <div class="spread"><span class="mono muted">{{ c.path }}:{{ c.line }}</span>
                        <span class="row">
                          @if (editingComment() === c.id) {
                            <button class="e-btn e-btn--primary e-btn--sm" (click)="saveOwn(c.id)" [disabled]="!editBody().trim() || editTags().length === 0"><span class="e-btn__title">Save</span></button>
                            <button class="e-btn e-btn--tertiary e-btn--sm" (click)="editingComment.set(null)"><span class="e-btn__title">Cancel</span></button>
                          } @else {
                            <button class="e-btn e-btn--tertiary e-btn--sm" (click)="editOwn(c)"><span class="e-btn__title">Edit</span></button>
                            <button class="e-btn e-btn--tertiary e-btn--sm" (click)="removeComment(c.id)"><span class="e-btn__title">Remove</span></button>
                          }
                        </span></div>
                      @if (editingComment() === c.id) {
                        <div class="row" style="margin: 4px 0" role="group" aria-label="Edit tags">
                          @for (t of api.tags(); track t) {
                            <button class="tag colored" [class.on]="editTags().includes(t)" [style.--h]="hue(t)" (click)="toggleEditTag(t)">{{ t }}</button>
                          }
                        </div>
                        <textarea [value]="editBody()" (input)="editBody.set($any($event.target).value)"></textarea>
                      } @else {
                        <div class="row" style="margin: 4px 0">@for (t of c.tags; track t) { <span class="tag colored on" [style.--h]="hue(t)">{{ t }}</span> }</div>
                        <div>{{ c.body }}</div>
                      }
                    </div>
                  }
                </section>
              </aside>
            </div>
          } @else if (tab() === 'changes') {
            <app-changes [record]="r" [ref]="ref()" [focus]="focusFinding()" (changed)="record.set($event)" />
          } @else if (tab() === 'flow') {
            <app-flow [flow]="res.flow" />
          } @else {
            <div class="layout">
              <section class="card pad main">
                @if (r.jira; as j) {
                  <div class="row" style="margin-bottom: 8px"><span class="mono" style="color: var(--accent-dark)">{{ j.key }}</span>
                    <span class="pill neutral">{{ j.type }}</span><span class="pill sev-low">{{ j.status }}</span></div>
                  <h2 style="font-size: 18px; margin-bottom: 12px">{{ j.summary }}</h2>
                  <p style="white-space: pre-line; color: var(--text-2); margin: 0">{{ j.description || 'No description.' }}</p>
                } @else {
                  <p class="muted" style="margin: 0">No Jira key found in the PR description, title or branch name.</p>
                }
              </section>
              <section class="card pad side">
                <h2 style="font-size: 16px; margin-bottom: 14px">Acceptance criteria coverage</h2>
                <ul class="plain">
                  @for (a of res.acceptanceCriteria; track $index) {
                    <li><span class="pill {{ acClass(a.status) }}">{{ acLabel(a.status) }}</span>
                      <div><div>{{ a.criterion }}</div><div class="muted" style="font-size: 12px">{{ a.evidence }}</div></div></li>
                  } @empty { <li class="muted">No acceptance criteria found.</li> }
                </ul>
              </section>
            </div>
          }
        }
        <app-start-dialog />
      </main>
    } @else {
      <main class="wrap" style="padding-top: 32px">
        @if (error()) { <div class="error-box">{{ error() }}</div> } @else { <p class="muted">Loading…</p> }
      </main>
    }
  `,
  styles: `
    .head { background: var(--surface); border-bottom: 1px solid var(--border); }
    .branch { background: var(--grey-bg); padding: 2px 6px; border-radius: 4px; }
    .desc { margin-top: 10px; font-size: 13px; }
    .desc summary { cursor: pointer; color: var(--accent-dark); font-weight: 600; width: fit-content; }
    .desc-body { margin-top: 8px; padding: 10px 12px; background: var(--grey-bg); border-radius: 8px; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-2); line-height: 1.5; max-height: 320px; overflow-y: auto; }
    .banner { margin-top: 18px; padding: 12px 16px; border-radius: 10px; font-size: 13px; line-height: 1.5; }
    .tabs { display: flex; gap: 4px; margin-top: 16px; }
    .tabs button { background: none; border: 0; border-bottom: 2px solid transparent; padding: 12px 14px; font: inherit; color: var(--text-nav); cursor: pointer; }
    .tabs button.on { border-bottom-color: var(--brand); color: var(--text); font-weight: 700; }
    .badge { margin-left: 4px; padding: 1px 7px; border-radius: 999px; background: var(--grey-bg); font-size: 12px; font-weight: 600; }
    .finding.queued { border-color: var(--picked); }
    .finding.dismissed { opacity: 0.55; }
    ul.plain { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
    ul.plain li { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; }
    ul.plain .pill { flex: none; min-width: 84px; justify-content: center; font-size: 11px; }
    .own { border-top: 1px solid var(--border-soft); margin-top: 12px; padding-top: 12px; font-size: 13px; }
    a.disabled { pointer-events: none; opacity: 0.5; }
    .spinner { width: 14px; height: 14px; border: 2px solid var(--accent); border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
})
export class Review {
  protected readonly api = inject(Api);
  readonly owner = input.required<string>();
  readonly repo = input.required<string>();
  readonly number = input.required<string>();

  protected readonly record = signal<ReviewRecord | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly tab = signal<Tab>('findings');
  protected readonly tagFilter = signal<string | null>(null);
  protected readonly editingTags = signal<string | null>(null);
  protected readonly focusFinding = signal<string | null>(null);
  protected readonly draftPath = signal('');
  protected readonly draftLine = signal<number | null>(null);
  protected readonly draftTags = signal<string[]>([]);
  protected readonly editingComment = signal<string | null>(null);
  protected readonly editBody = signal('');
  protected readonly editTags = signal<string[]>([]);
  protected readonly hue = tagHue;
  protected readonly draftBody = signal('');

  protected readonly ref = computed<PrRef>(() => ({ owner: this.owner(), repo: this.repo(), number: Number(this.number()) }));
  protected readonly running = computed(() => ['queued', 'running'].includes(this.record()?.status ?? ''));

  protected readonly visibleFindings = computed(() => {
    const r = this.record();
    const t = this.tagFilter();
    const order = { high: 0, medium: 1, low: 2, info: 3 };
    return [...(r?.result?.findings ?? [])]
      .filter((f) => !t || (r!.findingState[f.id]?.tags ?? f.tags).includes(t))
      .sort((a, b) => order[a.severity] - order[b.severity]);
  });
  protected readonly usedTags = computed(() => {
    const r = this.record();
    return [...new Set((r?.result?.findings ?? []).flatMap((f) => r!.findingState[f.id]?.tags ?? f.tags))];
  });
  protected readonly queuedCount = computed(() => {
    const r = this.record();
    if (!r) return 0;
    return (r.result?.findings ?? []).filter((f) => r.findingState[f.id]?.queued).length + r.ownComments.length;
  });
  protected readonly chunkBadge = computed(() => {
    const r = this.record();
    const chunks = r?.result?.chunks ?? [];
    if (!chunks.length) return '—';
    const done = chunks.filter((c) => r!.chunkState?.[c.id]?.reviewed).length;
    return `${done}/${chunks.length}`;
  });
  protected readonly coverage = computed(() => {
    const ac = this.record()?.result?.acceptanceCriteria ?? [];
    return ac.length ? `${ac.filter((a) => a.status === 'covered').length}/${ac.length}` : '—';
  });
  private readonly claimStats = computed(() => {
    const c = this.record()?.result?.descriptionClaims ?? [];
    return { total: c.length, ok: c.filter((x) => x.status === 'implemented').length };
  });
  protected readonly matchText = computed(() => {
    const { total, ok } = this.claimStats();
    if (total === 0) return 'No checkable claims in the description.';
    return ok === total ? 'Matches the description.' : `Partly matches the description (${ok} of ${total} claims implemented).`;
  });
  protected readonly matchClass = computed(() => {
    const { total, ok } = this.claimStats();
    return total === 0 ? 'neutral' : ok === total ? 'ok' : 'warn';
  });

  constructor() {
    // (Re)load when the route changes or when this PR's review changes status in the background.
    effect(() => {
      const ref = this.ref();
      const s = this.api.summaries()[keyOf(ref)];
      void s?.status;
      untracked(() => void this.load(ref));
    });
  }

  private async load(ref: PrRef) {
    try {
      let r = await this.api.get(ref);
      if (r.status === 'completed' || r.status === 'failed') {
        if (!r.seenAt || (r.completedAt && r.seenAt < r.completedAt)) r = await this.api.markSeen(ref);
      }
      this.set(r);
      if (!this.draftPath() && r.pr?.files.length) this.draftPath.set(r.pr.files[0].path);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  private set(r: ReviewRecord) {
    this.record.set(r);
    this.error.set(null);
  }

  private async run(p: Promise<ReviewRecord>) {
    try {
      this.set(await p);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  showInDiff(f: Finding) {
    this.focusFinding.set(null); // re-trigger even if it's the same finding again
    this.tab.set('changes');
    setTimeout(() => this.focusFinding.set(f.id));
  }

  update(f: Finding, patch: { queued?: boolean; dismissed?: boolean }) { void this.run(this.api.updateFinding(this.ref(), f.id, patch)); }
  saveComment(f: Finding, comment: string) { void this.run(this.api.updateFinding(this.ref(), f.id, { comment })); }
  toggleTag(f: Finding, current: string[], t: string) {
    const tags = current.includes(t) ? current.filter((x) => x !== t) : [...current, t];
    void this.run(this.api.updateFinding(this.ref(), f.id, { tags }));
  }
  toggleDraftTag(t: string) { this.draftTags.update((ts) => (ts.includes(t) ? ts.filter((x) => x !== t) : [...ts, t])); }

  async addComment() {
    await this.run(this.api.addComment(this.ref(), { path: this.draftPath(), line: this.draftLine()!, body: this.draftBody(), tags: this.draftTags() }));
    if (!this.error()) { this.draftBody.set(''); this.draftLine.set(null); this.draftTags.set([]); }
  }
  editOwn(c: OwnComment) { this.editBody.set(c.body); this.editTags.set([...c.tags]); this.editingComment.set(c.id); }
  toggleEditTag(t: string) { this.editTags.update((ts) => (ts.includes(t) ? ts.filter((x) => x !== t) : [...ts, t])); }
  async saveOwn(id: string) {
    await this.run(this.api.updateComment(this.ref(), id, { body: this.editBody(), tags: this.editTags() }));
    if (!this.error()) this.editingComment.set(null);
  }
  removeComment(id: string) { void this.run(this.api.removeComment(this.ref(), id)); }

  private readonly dialog = viewChild(StartDialog);

  rerun() {
    const r = this.record();
    if (r) void this.dialog()?.open([r]);
  }

  cap(s: string) { return s.charAt(0).toUpperCase() + s.slice(1); }
  claimClass(s: string) { return s === 'implemented' ? 'ok' : s === 'missing' ? 'bad' : s === 'partial' ? 'warn' : 'neutral'; }
  acClass(s: string) { return s === 'covered' ? 'ok' : s === 'not_covered' ? 'bad' : s === 'partial' ? 'warn' : 'neutral'; }
  acLabel(s: string) { return s === 'not_covered' ? 'Not covered' : this.cap(s); }
}
