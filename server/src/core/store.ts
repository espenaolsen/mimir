import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './config.js';
import type { PrRef, ReviewRecord } from './types.js';

const REVIEWS_DIR = join(DATA_DIR, 'reviews');
mkdirSync(REVIEWS_DIR, { recursive: true });

const fileFor = (r: PrRef) => join(REVIEWS_DIR, `${r.owner}__${r.repo}__${r.number}.json`);

/** One JSON file per PR under ~/.mimir/reviews. Small data, no database needed. */
export const store = {
  get(ref: PrRef): ReviewRecord | null {
    try {
      return JSON.parse(readFileSync(fileFor(ref), 'utf8')) as ReviewRecord;
    } catch {
      return null;
    }
  },

  save(record: ReviewRecord): void {
    const path = fileFor(record);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(record, null, 2));
    renameSync(tmp, path); // atomic replace, so a crash never leaves half a file
  },

  /** The exact prompt of the last run, for the "Show prompt" view. */
  savePrompt(ref: PrRef, text: string): void {
    writeFileSync(fileFor(ref).replace(/\.json$/, '.prompt.md'), text);
  },

  getPrompt(ref: PrRef): string | null {
    try {
      return readFileSync(fileFor(ref).replace(/\.json$/, '.prompt.md'), 'utf8');
    } catch {
      return null;
    }
  },

  all(): ReviewRecord[] {
    return readdirSync(REVIEWS_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          return JSON.parse(readFileSync(join(REVIEWS_DIR, f), 'utf8')) as ReviewRecord;
        } catch {
          return null;
        }
      })
      .filter((r): r is ReviewRecord => r !== null);
  },
};
