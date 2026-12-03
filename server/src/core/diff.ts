// Helpers for GitHub's unified-diff patches.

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

/**
 * Prefixes each line of a patch with its new-file line number, so the model
 * can cite exact line numbers instead of counting hunk offsets itself.
 *   "  42 + code"  added (line 42 in the new file)
 *   "  43   code"  unchanged context
 *   "     - code"  removed (no new-file line)
 */
export function numberPatch(patch: string): string {
  const out: string[] = [];
  let newLine = 0;
  for (const raw of patch.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      newLine = Number(hunk[1]);
      out.push(raw);
    } else if (raw.startsWith('+')) {
      out.push(`${String(newLine++).padStart(5)} + ${raw.slice(1)}`);
    } else if (raw.startsWith('-')) {
      out.push(`      - ${raw.slice(1)}`);
    } else if (raw.startsWith(' ')) {
      out.push(`${String(newLine++).padStart(5)}   ${raw.slice(1)}`);
    }
  }
  return out.join('\n');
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
