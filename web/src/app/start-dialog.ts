import { Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { Api, ModelChoice, StartTarget } from './api';

/** Asks which model to use, then queues the reviews. Defaults to the model you used last time. */
@Component({
  selector: 'app-start-dialog',
  template: `
    <dialog #dlg (close)="onClose()" aria-labelledby="start-title">
      <form method="dialog" class="stack" (submit)="$event.preventDefault(); start()">
        <h2 id="start-title" style="font-size: 18px">
          Start {{ targets().length === 1 ? 'review' : targets().length + ' reviews' }}
        </h2>
        <ul class="targets">
          @for (t of targets(); track t.owner + t.repo + t.number) {
            <li><span class="mono muted">{{ t.repo }} #{{ t.number }}</span> {{ t.title }}</li>
          }
        </ul>

        <label class="field">
          Model
          <select (change)="pickModel($any($event.target).value)" [disabled]="loading()">
            <option value="" [selected]="model() === ''">Copilot's default</option>
            @for (m of models(); track m.id) {
              <option [value]="m.id" [selected]="m.id === model()">{{ label(m) }}</option>
            }
          </select>
        </label>
        @if (loading()) { <span class="muted" style="font-size: 12px">Loading models from Copilot…</span> }
        @if (error()) { <span class="muted" style="font-size: 12px">Couldn't list models ({{ error() }}). Copilot's default will be used.</span> }

        @if (selected()?.reasoningEfforts?.length) {
          <label class="field">
            Reasoning effort
            <select (change)="effort.set($any($event.target).value)">
              @for (e of selected()!.reasoningEfforts; track e) {
                <option [value]="e" [selected]="e === effort()">{{ e }}{{ e === selected()!.defaultReasoningEffort ? ' (default)' : '' }}</option>
              }
            </select>
          </label>
        }

        <p class="muted" style="font-size: 12px; margin: 0">Your choice is remembered for next time.</p>
        <div class="row" style="justify-content: flex-end">
          <button type="button" class="e-btn e-btn--secondary" (click)="dlg.close()"><span class="e-btn__title">Cancel</span></button>
          <button type="submit" class="e-btn e-btn--primary" [disabled]="busy() || loading()"><span class="e-btn__title">{{ busy() ? 'Starting…' : 'Start' }}</span></button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    dialog { border: 1px solid var(--border); border-radius: 12px; padding: 20px 22px; width: min(520px, calc(100vw - 32px)); }
    dialog::backdrop { background: var(--backdrop); }
    .targets { margin: 0; padding: 0 0 0 18px; max-height: 160px; overflow: auto; font-size: 13px; line-height: 1.6; }
  `,
})
export class StartDialog {
  private readonly api = inject(Api);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');
  readonly started = output<void>();

  protected readonly targets = signal<StartTarget[]>([]);
  protected readonly models = signal<ModelChoice[]>([]);
  protected readonly model = signal('');
  protected readonly effort = signal('');
  protected readonly loading = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly selected = computed(() => this.models().find((m) => m.id === this.model()) ?? null);

  async open(targets: StartTarget[]) {
    if (targets.length === 0) return;
    this.targets.set(targets);
    this.api.enableNotifications();
    this.dlg().nativeElement.showModal();
    this.loading.set(true);
    try {
      const res = await this.api.models();
      this.models.set(res.models);
      this.error.set(res.error);
      const last = res.models.some((m) => m.id === res.last.model) ? res.last.model! : '';
      this.pickModel(last, res.last.reasoningEffort);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.loading.set(false);
    }
  }

  pickModel(id: string, preferredEffort: string | null = null) {
    this.model.set(id);
    const m = this.models().find((x) => x.id === id);
    const efforts = m?.reasoningEfforts ?? [];
    this.effort.set(preferredEffort && efforts.includes(preferredEffort) ? preferredEffort : (m?.defaultReasoningEffort ?? ''));
  }

  async start() {
    this.busy.set(true);
    try {
      const effort = this.selected()?.reasoningEfforts.length ? this.effort() || null : null;
      await this.api.start(this.targets(), this.model() || null, effort);
      this.dlg().nativeElement.close();
      this.started.emit();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  label(m: ModelChoice) {
    const parts = [m.name];
    if (m.multiplier != null) parts.push(`${m.multiplier}×`);
    if (m.contextWindow) parts.push(`${Math.round(m.contextWindow / 1000)}k context`);
    return parts.join(' · ');
  }

  onClose() { this.busy.set(false); }
}
