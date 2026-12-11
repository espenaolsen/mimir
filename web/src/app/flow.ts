import { Component, effect, inject, input, signal } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { FlowDiagrams } from './api';
import { Theme } from './theme';

interface Diagram {
  label: string;
  source: string | null;
  svg: SafeHtml | null;
  error: string | null;
}

type Mermaid = (typeof import('mermaid'))['default'];
let mermaidPromise: Promise<Mermaid> | null = null;
let counter = 0;

/** Loads mermaid on first use so it stays out of the initial bundle. */
function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import('mermaid').then((m) => m.default);
  mermaidPromise.catch(() => (mermaidPromise = null));
  return mermaidPromise;
}

function configure(mermaid: Mermaid, theme: 'light' | 'dark') {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict', // sanitises labels, no click handlers or raw HTML
    theme: theme === 'dark' ? 'dark' : 'neutral',
    htmlLabels: false, // plain SVG text, so no foreignObject
    flowchart: { htmlLabels: false, wrappingWidth: 400 },
    fontFamily: "'Red Hat Text', system-ui, sans-serif",
  });
}

/** Before/after control-flow diagrams. The Mermaid source is parsed first; a diagram that doesn't parse is not drawn. */
@Component({
  selector: 'app-flow',
  template: `
    @if (!flow()) {
      <div class="card pad muted">
        @if (flow() === undefined) { This review was made before the Flow tab existed. Re-run the review to get flow diagrams. }
        @else { The review found no meaningful control-flow change in this PR. }
      </div>
    } @else {
      <p class="caption">{{ flow()!.caption }}</p>
      @if (loading()) { <div class="card pad row"><span class="spinner" aria-hidden="true"></span> Drawing diagrams…</div> }
      <div class="pair">
        @for (d of diagrams(); track d.label) {
          <section class="card pad">
            <h2>{{ d.label }}</h2>
            @if (d.svg) {
              <div class="svg" [innerHTML]="d.svg"></div>
            } @else if (d.source === null) {
              <p class="muted">Nothing here: {{ d.label === 'Before' ? 'this flow is new.' : 'this flow was removed.' }}</p>
            } @else if (d.error) {
              <p class="muted">No diagram: the Mermaid source from Copilot could not be parsed.</p>
              <details>
                <summary>Show raw source and error</summary>
                <pre class="mono">{{ d.error }}</pre>
                <pre class="mono">{{ d.source }}</pre>
              </details>
            }
          </section>
        }
      </div>
    }
  `,
  styles: `
    .caption { margin: 0 0 16px; color: var(--text-2); line-height: 1.55; max-width: 90ch; }
    .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 16px; align-items: start; }
    h2 { font-size: 15px; margin-bottom: 12px; }
    .svg { overflow-x: auto; }
    .svg :is(svg) { max-width: 100%; height: auto; }
    pre { white-space: pre-wrap; background: var(--grey-bg); padding: 8px; border-radius: 6px; margin: 8px 0 0; }
    summary { cursor: pointer; font-size: 13px; }
    .spinner { width: 14px; height: 14px; border: 2px solid var(--accent); border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
})
export class Flow {
  private readonly sanitizer = inject(DomSanitizer);
  private readonly theme = inject(Theme);
  /** undefined = review predates the Flow tab, null = no flow change. */
  readonly flow = input<FlowDiagrams | null | undefined>();

  protected readonly diagrams = signal<Diagram[]>([]);
  protected readonly loading = signal(false);

  constructor() {
    effect((onCleanup) => {
      const flow = this.flow();
      const theme = this.theme.resolved(); // redraw when the theme changes
      let stale = false;
      onCleanup(() => (stale = true));
      this.diagrams.set([]);
      if (!flow) return;
      this.loading.set(true);
      void this.draw(flow, theme).then((d) => {
        if (stale) return;
        this.diagrams.set(d);
        this.loading.set(false);
      });
    });
  }

  private async draw(flow: FlowDiagrams, theme: 'light' | 'dark'): Promise<Diagram[]> {
    const items = [
      { label: 'Before', source: flow.before },
      { label: 'After', source: flow.after },
    ];
    let mermaid: Mermaid;
    try {
      mermaid = await loadMermaid();
    } catch (e) {
      return items.map((i) => ({ ...i, svg: null, error: `Could not load Mermaid: ${(e as Error).message}` }));
    }
    // One at a time: mermaid keeps global state, and a failed diagram must not affect the other.
    configure(mermaid, theme);
    const result: Diagram[] = [];
    for (const i of items) result.push(await this.drawOne(mermaid, i));
    return result;
  }

  private async drawOne(mermaid: Mermaid, i: { label: string; source: string | null }): Promise<Diagram> {
    if (!i.source?.trim()) return { ...i, source: null, svg: null, error: null };
    try {
      await mermaid.parse(i.source); // throws on invalid syntax
      const { svg } = await mermaid.render(`flow-${++counter}`, i.source);
      // Mermaid ran in strict mode, which sanitises the output.
      return { ...i, svg: this.sanitizer.bypassSecurityTrustHtml(svg), error: null };
    } catch (e) {
      document.getElementById(`dflow-${counter}`)?.remove(); // mermaid can leave an error element behind
      return { ...i, svg: null, error: (e as Error).message ?? String(e) };
    }
  }
}
