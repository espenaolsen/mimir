import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Api, PrRef, ReviewEvent, ReviewRecord, Severity } from './api';

interface Item {
  id: string;
  source: string;
  severity: Severity | null;
  where: string;
  inline: boolean;
  tags: string[];
  text: string;
}

@Component({
  selector: 'app-publish',
  imports: [RouterLink, NgTemplateOutlet],
  template: `
    <main class="wrap" style="padding-top: 24px; padding-bottom: 48px">
      <div class="row muted" style="font-size: 13px; margin-bottom: 10px">
        <a routerLink="/">Assigned to you</a><span aria-hidden="true">/</span>
        <a [routerLink]="['..']" class="mono">{{ repo() }} #{{ number() }}</a><span aria-hidden="true">/</span><span>Publish</span>
      </div>
      <div class="spread" style="margin-bottom: 20px; align-items: flex-end">
        <div>
          <h1 style="font-size: 26px; margin-bottom: 6px">Review &amp; publish to GitHub</h1>
          <p class="muted" style="margin: 0">Only ticked comments are posted. Nothing is sent until you press Publish.</p>
        </div>
        <a class="e-btn e-btn--secondary" [routerLink]="['..']"><span class="e-btn__title">Back to review</span></a>
      </div>

      @if (error()) { <div class="error-box" style="margin-bottom: 16px">{{ error() }}</div> }
      @if (justPublished(); as url) {
        <div class="banner ok" role="status">Review published. <a [href]="url" target="_blank" rel="noopener">View on GitHub</a></div>
      }

      @if (record(); as r) {
        <div class="layout">
          <div class="main stack">
            <h2 style="font-size: 16px">Will be posted ({{ included().length }})</h2>
            @for (it of included(); track it.id) {
              <ng-container *ngTemplateOutlet="item; context: { $implicit: it, on: true }" />
            } @empty {
              <div class="card pad muted">No comments selected. You can still publish a summary-only review.</div>
            }
            <h2 style="font-size: 16px; margin-top: 12px">Not included ({{ excluded().length }})</h2>
            @for (it of excluded(); track it.id) {
              <ng-container *ngTemplateOutlet="item; context: { $implicit: it, on: false }" />
            }
          </div>

          <aside class="side stack">
            <section class="card pad">
              <fieldset style="border: 0; margin: 0; padding: 0">
                <legend style="font-size: 15px; font-weight: 700; margin-bottom: 12px; padding: 0">Review decision</legend>
                <div class="stack" style="gap: 8px">
                  @for (e of events; track e.id) {
                    <label class="choice" [class.on]="event() === e.id">
                      <input type="radio" name="event" [checked]="event() === e.id" (change)="event.set(e.id)" />
                      <span><strong>{{ e.label }}</strong><span class="muted" style="display: block; font-size: 12px">{{ e.hint }}</span></span>
                    </label>
                  }
                </div>
              </fieldset>
            </section>
            <section class="card pad">
              <label class="field">Summary comment
                <textarea rows="6" [value]="body()" (input)="body.set($any($event.target).value)" placeholder="Overall feedback for the author"></textarea>
              </label>
              @if (summaryOnly().length) {
                <p class="muted" style="font-size: 12px; margin: 8px 0 0">{{ summaryOnly().length }} selected comment(s) can't be placed on a diff line and will be added under "Other notes".</p>
              }
            </section>
            <section class="card pad">
              <h2 style="font-size: 15px; margin-bottom: 10px">What GitHub will receive</h2>
              <ul style="margin: 0 0 16px; padding-left: 18px; font-size: 13px; line-height: 1.7">
                <li>1 review: <strong>{{ eventLabel() }}</strong></li>
                <li>{{ included().length - summaryOnly().length }} inline comments</li>
                <li>Posted as you on {{ owner() }}/{{ repo() }} #{{ number() }}</li>
              </ul>
              <button class="e-btn e-btn--primary e-btn--lg e-w-100" (click)="publish()" [disabled]="publishing() || !canPublish()"><span class="e-btn__title">{{ publishing() ? 'Publishing…' : 'Publish review to GitHub' }}</span></button>
              @if (untagged()) { <p class="muted" style="font-size: 12px; margin: 8px 0 0">Every comment needs at least one tag. Add tags on the review page.</p> }
            </section>
            <section class="card pad">
              <h2 style="font-size: 15px; margin-bottom: 8px">Published earlier</h2>
              @for (p of r.published; track p.at) {
                <div style="font-size: 13px"><a [href]="p.url" target="_blank" rel="noopener">{{ date(p.at) }}</a> · {{ label(p.event) }} · {{ p.inlineComments }} inline</div>
              } @empty { <p class="muted" style="margin: 0; font-size: 13px">Nothing published from this app yet.</p> }
            </section>
          </aside>
        </div>
      }

      <ng-template #item let-it let-on="on">
        <article class="card" [class.picked]="on">
          <div class="spread itemhead">
            <label class="row mono" style="cursor: pointer">
              <input type="checkbox" [checked]="on" (change)="toggle(it.id)" />
              {{ it.where }}
            </label>
            <div class="row">
              @if (it.severity) { <span class="pill sev-{{ it.severity }}">{{ it.source }}</span> } @else { <span class="pill" style="background: var(--text); color: var(--bg)">{{ it.source }}</span> }
              @if (!it.inline) { <span class="pill neutral">In summary</span> }
            </div>
          </div>
          <div class="pad" style="font-size: 14px; line-height: 1.55">
            @if (it.tags.length) { <strong>{{ prefix(it.tags) }}</strong> } @else { <span class="pill bad">No tags</span> }
            {{ it.text }}
          </div>
        </article>
      </ng-template>
    </main>
  `,
  styles: `
    .banner { padding: 12px 16px; border-radius: 10px; margin-bottom: 16px; }
    .picked { border-color: var(--picked); }
    .itemhead { padding: 10px 16px; background: var(--surface-2); border-bottom: 1px solid var(--border-soft); border-radius: 12px 12px 0 0; }
    .choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
    .choice.on { border-color: var(--accent); background: var(--accent-soft); }
  `,
})
export class Publish {
  private readonly api = inject(Api);
  readonly owner = input.required<string>();
  readonly repo = input.required<string>();
  readonly number = input.required<string>();

  protected readonly record = signal<ReviewRecord | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly include = signal<Set<string>>(new Set());
  protected readonly event = signal<ReviewEvent>('COMMENT');
  protected readonly body = signal('');
  protected readonly publishing = signal(false);
  protected readonly justPublished = signal<string | null>(null);
  protected readonly events: { id: ReviewEvent; label: string; hint: string }[] = [
    { id: 'COMMENT', label: 'Comment', hint: 'Feedback without approving or blocking.' },
    { id: 'APPROVE', label: 'Approve', hint: 'Allow merge once checks pass.' },
    { id: 'REQUEST_CHANGES', label: 'Request changes', hint: 'Block merge until the author responds.' },
  ];

  private readonly ref = computed<PrRef>(() => ({ owner: this.owner(), repo: this.repo(), number: Number(this.number()) }));

  protected readonly items = computed<Item[]>(() => {
    const r = this.record();
    if (!r?.result) return [];
    const findings = r.result.findings
      .filter((f) => !r.findingState[f.id]?.dismissed)
      .map((f): Item => {
        const st = r.findingState[f.id] ?? {};
        return {
          id: f.id,
          source: `Finding · ${f.severity}`,
          severity: f.severity,
          where: f.path ? `${f.path}${f.line ? ':' + f.line : ''}` : 'General',
          inline: f.inline,
          tags: st.tags ?? f.tags,
          text: st.comment ?? f.suggestedComment,
        };
      });
    const own = r.ownComments.map((c): Item => ({ id: c.id, source: 'Your comment', severity: null, where: `${c.path}:${c.line}`, inline: true, tags: c.tags, text: c.body }));
    return [...findings, ...own];
  });
  protected readonly included = computed(() => this.items().filter((i) => this.include().has(i.id)));
  protected readonly excluded = computed(() => this.items().filter((i) => !this.include().has(i.id)));
  protected readonly summaryOnly = computed(() => this.included().filter((i) => !i.inline));
  protected readonly untagged = computed(() => this.included().some((i) => i.tags.length === 0));
  protected readonly eventLabel = computed(() => this.label(this.event()));
  protected readonly canPublish = computed(() => !this.untagged() && (this.event() === 'APPROVE' || this.included().length > 0 || this.body().trim().length > 0));

  constructor() {
    effect(() => {
      const ref = this.ref();
      untracked(() => void this.load(ref));
    });
  }

  private async load(ref: PrRef) {
    try {
      const r = await this.api.get(ref);
      this.record.set(r);
      // Start from what you queued on the review page.
      const picked = new Set<string>([
        ...(r.result?.findings ?? []).filter((f) => r.findingState[f.id]?.queued).map((f) => f.id),
        ...r.ownComments.map((c) => c.id),
      ]);
      this.include.set(picked);
      const highPicked = (r.result?.findings ?? []).some((f) => picked.has(f.id) && f.severity === 'high');
      this.event.set(highPicked ? 'REQUEST_CHANGES' : 'COMMENT');
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  toggle(id: string) {
    this.include.update((s) => {
      const next = new Set(s);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  async publish() {
    this.publishing.set(true);
    this.error.set(null);
    try {
      const r = await this.api.publish(this.ref(), { event: this.event(), body: this.body(), include: [...this.include()] });
      this.record.set(r);
      this.justPublished.set(r.published[r.published.length - 1]?.url ?? null);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.publishing.set(false);
    }
  }

  prefix(tags: string[]) { return tags.map((t) => `[${t}]`).join(' '); }
  label(e: ReviewEvent) { return this.events.find((x) => x.id === e)!.label; }
  date(iso: string) { return new Date(iso).toLocaleString(); }
}
