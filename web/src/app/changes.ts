import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Api, Chunk, DiffLine, Finding, Hunk, PrRef, ReviewRecord } from './api';

interface LineView extends DiffLine {
  anchor: string;
  findings: Finding[];
}
interface HunkView extends Hunk {
  views: LineView[];
}
interface ChunkView extends Chunk {
  hunks: HunkView[];
  files: number;
  add: number;
  del: number;
  findingCount: number;
  reviewed: boolean;
  open: boolean;
}

const COLLAPSED_KINDS = new Set(['mechanical', 'docs', 'not-analysed']);

/** The diff, grouped into chunks of related changes, with findings shown on their lines. */
@Component({
  selector: 'app-changes',
  template: `
    @if (!hasChunks()) {
      <div class="card pad muted">This review was made before the Changes tab existed. Re-run the review to see the chunked diff.</div>
    } @else {
      <div class="layout">
        <nav class="card side-nav" aria-label="Chunks">
          <div class="spread" style="padding: 0 6px 10px">
            <span class="eyebrow">Grouped by intent</span>
            <span class="muted" style="font-size: 12px">{{ reviewedCount() }}/{{ chunks().length }} reviewed</span>
          </div>
          <ol>
            @for (c of chunks(); track c.id; let i = $index) {
              <li>
                <button type="button" class="nav-item" [class.active]="c.open" (click)="openOnly(c.id)">
                  <span class="num" [class.done]="c.reviewed" aria-hidden="true">{{ c.reviewed ? '✓' : i + 1 }}</span>
                  <span style="min-width: 0">
                    <span class="nav-title">{{ c.title }}</span>
                    <span class="mono muted nav-meta">
                      <span style="color: var(--green)">+{{ c.add }}</span> <span style="color: var(--red)">−{{ c.del }}</span>
                      · {{ c.files }} {{ c.files === 1 ? 'file' : 'files' }}
                      @if (c.findingCount) { · <span style="color: var(--red-fg)">{{ c.findingCount }} {{ c.findingCount === 1 ? 'finding' : 'findings' }}</span> }
                    </span>
                  </span>
                </button>
              </li>
            }
          </ol>
          <p class="muted" style="margin: 12px 6px 0; font-size: 12px; line-height: 1.5">
            Hunks are grouped by what they do, not by file. Mechanical changes start collapsed.
          </p>
        </nav>

        <div class="main stack">
          <div class="row" style="justify-content: flex-end">
            <button class="e-btn e-btn--secondary e-btn--sm" (click)="setAll(true)"><span class="e-btn__title">Expand all</span></button>
            <button class="e-btn e-btn--secondary e-btn--sm" (click)="setAll(false)"><span class="e-btn__title">Collapse all</span></button>
          </div>
          @for (c of chunks(); track c.id; let i = $index) {
            <section class="card chunk" [id]="'chunk-' + c.id">
              <header class="chunk-head">
                <button type="button" class="chunk-toggle" (click)="toggle(c.id)" [attr.aria-expanded]="c.open">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" [style.transform]="c.open ? 'rotate(90deg)' : ''"><path d="m9 6 6 6-6 6"/></svg>
                  <span>
                    <span class="chunk-title">Chunk {{ i + 1 }} · {{ c.title }}</span>
                    <span class="muted chunk-why">{{ c.why }}</span>
                  </span>
                </button>
                <div class="row">
                  <span class="pill {{ kindClass(c.kind) }}">{{ c.kind }}</span>
                  @if (c.findingCount) { <span class="pill sev-high">{{ c.findingCount }} {{ c.findingCount === 1 ? 'finding' : 'findings' }}</span> }
                  <label class="row" style="gap: 6px; font-size: 13px; cursor: pointer">
                    <input type="checkbox" [checked]="c.reviewed" (change)="markReviewed(c, $any($event.target).checked)" />
                    Reviewed
                  </label>
                </div>
              </header>
              @if (c.open) {
                @for (h of c.hunks; track h.id) {
                  <div class="hunk">
                    <div class="hunk-head mono"><span>{{ h.path }}</span><span class="muted">{{ h.header }}</span></div>
                    <div class="code">
                      @for (l of h.views; track $index) {
                        <div class="line {{ l.kind }}" [id]="l.anchor">
                          <span class="ln">{{ l.old ?? '' }}</span>
                          <span class="ln">{{ l.new ?? '' }}</span>
                          <span class="mark">{{ l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : '' }}</span>
                          <span class="text">{{ l.text }}</span>
                        </div>
                        @for (f of l.findings; track f.id) {
                          <div class="note" [class.focused]="f.id === focus()">
                            <span class="pill sev-{{ f.severity }}">{{ f.severity }}</span>
                            <div>
                              <strong>{{ f.title }}</strong>
                              <div class="muted" style="margin-top: 2px">{{ comment(f) }}</div>
                            </div>
                          </div>
                        }
                      }
                    </div>
                  </div>
                }
              }
            </section>
          }
        </div>
      </div>
    }
  `,
  styles: `
    .side-nav { flex: 1 1 260px; min-width: 0; padding: 14px; align-self: flex-start; position: sticky; top: 12px; }
    .side-nav ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
    .eyebrow { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .nav-item { width: 100%; display: flex; gap: 10px; align-items: flex-start; text-align: left; padding: 10px; border: 0; border-radius: 8px; background: none; font: inherit; color: var(--text); cursor: pointer; }
    .nav-item:hover { background: var(--surface-2); }
    .nav-item.active { background: var(--accent-soft); }
    .num { flex: none; width: 22px; height: 22px; border-radius: 11px; background: var(--grey-bg); color: var(--text-2); font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
    .num.done { background: var(--green); color: #fff; }
    .nav-title { display: block; font-size: 13px; font-weight: 600; line-height: 1.35; }
    .nav-meta { display: block; font-size: 12px; margin-top: 2px; }
    .main { flex: 999 1 680px; }
    .chunk { overflow: hidden; }
    .chunk-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 14px 18px; background: var(--surface-3); border-bottom: 1px solid var(--border-soft); }
    .chunk-toggle { display: flex; gap: 10px; align-items: center; background: none; border: 0; padding: 0; font: inherit; text-align: left; color: var(--text); cursor: pointer; }
    .chunk-title { display: block; font-size: 15px; font-weight: 700; }
    .chunk-why { display: block; font-size: 13px; margin-top: 2px; }
    .hunk { border-top: 1px solid var(--border-soft); }
    .hunk-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 8px 18px; background: var(--bg); color: var(--text-2); }
    .code { overflow-x: auto; font-family: var(--mono); font-size: 12.5px; line-height: 1.7; }
    .line { display: grid; grid-template-columns: 48px 48px 24px minmax(0, 1fr); min-width: 640px; scroll-margin-top: 120px; }
    .line.add { background: var(--add-bg); }
        .line.del { background: var(--del-bg); }
    .line.add .mark { color: var(--green-fg); }
    .line.del .mark { color: var(--red-fg); }
    .ln { text-align: right; padding-right: 8px; color: var(--line-no); user-select: none; }
    .mark { text-align: center; font-weight: 600; user-select: none; }
    .text { white-space: pre; }
    .note { margin: 6px 18px 10px 120px; display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--err-border); border-radius: 8px; background: var(--surface); font-family: 'Red Hat Text', system-ui, sans-serif; font-size: 13px; line-height: 1.5; }
    .note.focused { outline: 2px solid var(--accent); outline-offset: 2px; }
  `,
})
export class Changes {
  private readonly api = inject(Api);
  readonly record = input.required<ReviewRecord>();
  readonly ref = input.required<PrRef>();
  /** Finding to scroll to ("Show in diff"). */
  readonly focus = input<string | null>(null);
  readonly changed = output<ReviewRecord>();

  /** Chunk ids the user has opened or closed; others follow the default (first unreviewed real chunk open). */
  private readonly openState = signal<Record<string, boolean>>({});

  protected readonly hasChunks = computed(() => !!this.record().result?.chunks?.length);

  protected readonly chunks = computed<ChunkView[]>(() => {
    const r = this.record();
    const res = r.result;
    if (!res?.chunks || !res.hunks) return [];
    const byId = new Map(res.hunks.map((h) => [h.id, h]));
    const findingsAt = new Map<string, Finding[]>();
    for (const f of res.findings) {
      if (!f.path || f.line == null || r.findingState[f.id]?.dismissed) continue;
      const key = `${f.path}:${f.line}`;
      findingsAt.set(key, [...(findingsAt.get(key) ?? []), f]);
    }
    // Open the first real chunk you haven't reviewed yet; the rest start collapsed.
    const firstReal = res.chunks.find((c) => !COLLAPSED_KINDS.has(c.kind) && !r.chunkState?.[c.id]?.reviewed)?.id;
    const state = this.openState();
    return res.chunks.map((c) => {
      const hunks = c.hunkIds.map((id) => byId.get(id)).filter((h): h is Hunk => !!h).map((h) => ({
        ...h,
        views: h.lines.map((l, i) => ({
          ...l,
          anchor: `L-${h.id}-${i}`,
          findings: l.new != null && l.kind !== 'del' ? (findingsAt.get(`${h.path}:${l.new}`) ?? []) : [],
        })),
      }));
      const lines = hunks.flatMap((h) => h.views);
      return {
        ...c,
        hunks,
        files: new Set(hunks.map((h) => h.path)).size,
        add: lines.filter((l) => l.kind === 'add').length,
        del: lines.filter((l) => l.kind === 'del').length,
        findingCount: lines.reduce((n, l) => n + l.findings.length, 0),
        reviewed: !!r.chunkState?.[c.id]?.reviewed,
        open: state[c.id] ?? c.id === firstReal,
      };
    });
  });

  protected readonly reviewedCount = computed(() => this.chunks().filter((c) => c.reviewed).length);

  constructor() {
    // "Show in diff": open the chunk holding the finding and scroll to its line.
    effect(() => {
      const id = this.focus();
      if (!id) return;
      untracked(() => {
        const target = this.chunks()
          .flatMap((c) => c.hunks.flatMap((h) => h.views.map((l) => ({ c, l }))))
          .find(({ l }) => l.findings.some((f) => f.id === id));
        if (!target) return;
        this.openState.update((s) => ({ ...s, [target.c.id]: true }));
        setTimeout(() => document.getElementById(target.l.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
      });
    });
  }

  toggle(id: string) {
    const current = this.chunks().find((c) => c.id === id)?.open ?? false;
    this.openState.update((s) => ({ ...s, [id]: !current }));
  }

  openOnly(id: string) {
    this.openState.update((s) => ({ ...s, [id]: true }));
    setTimeout(() => document.getElementById(`chunk-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
  }

  setAll(open: boolean) {
    this.openState.set(Object.fromEntries(this.chunks().map((c) => [c.id, open])));
  }

  async markReviewed(c: ChunkView, reviewed: boolean) {
    const updated = await this.api.updateChunk(this.ref(), c.id, reviewed);
    // Collapse a chunk once it's reviewed, so the next one is easy to find.
    if (reviewed) this.openState.update((s) => ({ ...s, [c.id]: false }));
    this.changed.emit(updated);
  }

  comment(f: Finding) {
    return this.record().findingState[f.id]?.comment ?? f.suggestedComment;
  }

  kindClass(kind: string) {
    return kind === 'behaviour' ? 'sev-low' : kind === 'tests' ? 'ok' : kind === 'not-analysed' ? 'warn' : 'neutral';
  }
}
