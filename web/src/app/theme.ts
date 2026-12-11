import { Injectable, computed, effect, signal } from '@angular/core';

export type ThemeMode = 'system' | 'light' | 'dark';
const KEY = 'mimir.theme';

/** Light/dark theme (Elvia themes). "system" follows the OS and updates live. */
@Injectable({ providedIn: 'root' })
export class Theme {
  private readonly media = window.matchMedia('(prefers-color-scheme: dark)');
  private readonly systemDark = signal(this.media.matches);

  readonly mode = signal<ThemeMode>(readMode());
  readonly resolved = computed<'light' | 'dark'>(() => (this.mode() === 'system' ? (this.systemDark() ? 'dark' : 'light') : (this.mode() as 'light' | 'dark')));

  constructor() {
    this.media.addEventListener('change', (e) => this.systemDark.set(e.matches));
    effect(() => applyTheme(this.resolved()));
  }

  set(mode: ThemeMode) {
    this.mode.set(mode);
    localStorage.setItem(KEY, mode);
  }
}

function readMode(): ThemeMode {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}


function applyTheme(t: 'light' | 'dark') {
  const el = document.documentElement;
  el.setAttribute('data-theme', t);
  el.classList.toggle('e-theme-dark', t === 'dark');
  el.classList.toggle('e-theme-light', t === 'light');
}
