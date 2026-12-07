import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, type AppConfig } from './config.js';

export const PROMPTS_DIR = join(DATA_DIR, 'prompts');

const DEFAULT_REVIEWER = `# Reviewer instructions

You are a senior engineer helping a colleague review a GitHub pull request.

## What to report
- Bugs and incorrect behaviour, including edge cases and error handling.
- Security problems: secrets, injection, missing authorization, unsafe deserialization, logging of personal data.
- Missing or weak tests for changed behaviour.
- Risky changes: breaking API or contract changes, migrations, concurrency, performance on hot paths.
- Mismatches between the code, the PR description and the Jira ticket.

Do not pad the list. Style nits only with severity "info", and only when they matter.
If the PR looks good, say so in the summary and return few or no findings.

## Severity
- high: will break something or is a security issue. Should block merge.
- medium: likely bug, missing test for important behaviour, or a clear mismatch with the description/ticket.
- low: worth fixing, but not blocking.
- info: suggestion or nit.

## Flow diagrams
- When the PR meaningfully changes control flow, describe the most important flow before and after as small Mermaid diagrams (the Flow tab shows them).
- Show decisions, loops, retries and error paths, not every line of code. Leave the flow empty for refactors, config, docs and dependency bumps.

## Comments for the author
- Each finding has one comment. It is what you read in Mímir and exactly what is posted on the PR, so make it self-contained: first the problem and why it matters (what can go wrong, and when), then the concrete request or fix.
- Polite, specific and actionable. Explain why, and suggest a fix when you can.
- Write in the same language as the PR description.
- One finding per problem; don't repeat the same point on several lines.
`;

const DEFAULT_TAGS = `# Tags

Use one or more of these on every finding:

- security: vulnerabilities, secrets, authn/authz, data exposure.
- bug: incorrect behaviour, crashes, wrong edge-case handling.
- performance: needless work, N+1 calls, allocations on hot paths.
- ux: user-facing behaviour, error messages, accessibility.
- tests: missing, weak or flaky tests.
- readability: naming, structure, dead code, confusing logic.
- docs: missing or outdated docs, comments or README.
- scope: changes not asked for, or ticket requirements not covered.
- description-mismatch: the PR description says something the code doesn't do (or the reverse).
`;

const DEFAULT_SYSTEMS_README = `# Per-system instructions

Add a file named after a system to give extra instructions for its repos.
"mmm.md" is added for repos named "mmm" or "mmm-*" (e.g. mmm-nettleie-inn).
`;

const DEFAULT_FOCUS_SECURITY = `# Focus: security

Pay extra attention to:
- Input validation at every boundary (HTTP, queues, files).
- Authorization checks on every new endpoint or handler.
- Secrets in code, config or logs; personal data in logs.
`;

/** Writes the default prompt files the first time, never overwriting your edits. */
export function ensurePromptFiles(): void {
  mkdirSync(join(PROMPTS_DIR, 'systems'), { recursive: true });
  mkdirSync(join(PROMPTS_DIR, 'focus'), { recursive: true });
  const defaults: [string, string][] = [
    ['reviewer.md', DEFAULT_REVIEWER],
    ['tags.md', DEFAULT_TAGS],
    [join('systems', 'README.md'), DEFAULT_SYSTEMS_README],
    [join('focus', 'security.md'), DEFAULT_FOCUS_SECURITY],
  ];
  for (const [file, content] of defaults) {
    const path = join(PROMPTS_DIR, file);
    if (!existsSync(path)) writeFileSync(path, content);
  }
}

function read(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/**
 * Builds the editable part of the instructions for one review. Read fresh every time,
 * so edits apply to the next review without a restart.
 */
export function buildInstructions(repo: string, config: AppConfig, repoInstructions: string | null): string {
  const parts: string[] = [];
  const add = (title: string, text: string | null) => text && parts.push(`<!-- ${title} -->\n${text}`);

  add('prompts/reviewer.md', read(join(PROMPTS_DIR, 'reviewer.md')));
  add('prompts/tags.md', read(join(PROMPTS_DIR, 'tags.md')));

  for (const name of config.focus) add(`prompts/focus/${name}.md`, read(join(PROMPTS_DIR, 'focus', `${name}.md`)));

  const name = repo.toLowerCase();
  const systems = existsSync(join(PROMPTS_DIR, 'systems')) ? readdirSync(join(PROMPTS_DIR, 'systems')) : [];
  for (const file of systems) {
    if (!file.endsWith('.md') || file === 'README.md') continue;
    const system = file.slice(0, -3).toLowerCase();
    if (name === system || name.startsWith(`${system}-`)) add(`prompts/systems/${file}`, read(join(PROMPTS_DIR, 'systems', file)));
  }

  if (repoInstructions) add(`${repo}/.github/copilot-instructions.md`, repoInstructions);
  return parts.join('\n\n');
}
