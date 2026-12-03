// Helpers for GitHub's unified-diff patches.
import type { DiffLine, Hunk } from './types.js';

/** Splits one file's patch into hunks with old/new line numbers per line. */
export function parseHunks(path: string, patch: string | null): Omit<Hunk, 'id'>[] {
  if (!patch) return [];
  const hunks: Omit<Hunk, 'id'>[] = [];
  let current: Omit<Hunk, 'id'> | null = null;
  let oldLine = 0;
  let newLine = 0;
  for (const raw of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) {
      oldLine = Number(h[1]);
      newLine = Number(h[2]);
      current = { path, header: raw, lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current || raw.startsWith('\\')) continue;
    let line: DiffLine | null = null;
    if (raw.startsWith('+')) line = { kind: 'add', old: null, new: newLine++, text: raw.slice(1) };
    else if (raw.startsWith('-')) line = { kind: 'del', old: oldLine++, new: null, text: raw.slice(1) };
    else if (raw.startsWith(' ')) line = { kind: 'ctx', old: oldLine++, new: newLine++, text: raw.slice(1) };
    if (line) current.lines.push(line);
  }
  return hunks;
}

/**
 * Renders a hunk for the model with its id and new-file line numbers:
 *   @@ -72,9 +72,22 @@ [h3]
 *      72   unchanged       (line 72 in the new file)
 *      73 + added
 *         - removed         (no new-file line)
 */
export function renderHunk(h: Hunk): string {
  const lines = h.lines.map((l) =>
    l.kind === 'add' ? `${String(l.new).padStart(5)} + ${l.text}` : l.kind === 'del' ? `      - ${l.text}` : `${String(l.new).padStart(5)}   ${l.text}`,
  );
  return [`${h.header} [${h.id}]`, ...lines].join('\n');
}

/** New-file line numbers that GitHub accepts an inline comment on (added or context lines, RIGHT side). */
export function commentableLines(patch: string | null): Set<number> {
  const lines = new Set<number>();
  if (!patch) return lines;
  let newLine = 0;
  for (const raw of patch.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith('-') || raw.startsWith('\\')) continue;
    if (raw.startsWith('+') || raw.startsWith(' ')) {
      lines.add(newLine);
      newLine++;
    }
  }
  return lines;
}

/** Minimal glob: "**" any path segments, "*" anything but "/". */
export function matchesGlob(path: string, glob: string): boolean {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(`^${re}$`).test(path);
}
