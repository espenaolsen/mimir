import { run } from './exec.js';
import type { JiraIssue } from './types.js';

/** Jira project keys are upper-case letters, digits and underscores, starting with a letter. */
export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,19}$/;

/**
 * Builds a key finder for exact project keys: "TKFLYT" matches TKFLYT-499,
 * but not TKFLY-1, UTF-8 or HTTP-429. The first match in the first text wins.
 */
export function createKeyFinder(projects: string[]): (texts: string[]) => string | null {
  const keys = projects.map((p) => p.toUpperCase()).filter((p) => PROJECT_KEY.test(p));
  if (keys.length === 0) return () => null;
  const re = new RegExp(`(?<![A-Z0-9_])((?:${keys.join('|')})-\\d+)\\b`, 'i');
  return (texts) => {
    for (const text of texts) {
      const m = re.exec(text ?? '');
      if (m) return m[1].toUpperCase();
    }
    return null;
  };
}

export interface JiraProject {
  key: string;
  name: string;
}

/** Lists projects for the Settings picker. Accepts the common JSON shapes acli/Jira return. */
export async function listJiraProjects(command: string[]): Promise<JiraProject[]> {
  const [cmd, ...args] = command;
  const json = JSON.parse(await run(cmd, args)) as unknown;
  const items: unknown[] = Array.isArray(json)
    ? json
    : ((json as { values?: unknown[]; projects?: unknown[] }).values ?? (json as { projects?: unknown[] }).projects ?? []);
  return items
    .map((p) => p as { key?: unknown; name?: unknown })
    .filter((p): p is { key: string; name?: unknown } => typeof p.key === 'string')
    .map((p) => ({ key: p.key.toUpperCase(), name: typeof p.name === 'string' ? p.name : '' }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Fetches a work item with acli (or whatever jiraViewCommand is configured to). */
export async function fetchJiraIssue(key: string, command: string[]): Promise<JiraIssue> {
  const [cmd, ...args] = command.map((part) => part.replace('{key}', key));
  const out = await run(cmd, args);
  let json: any;
  try {
    json = JSON.parse(out);
  } catch {
    // Not JSON: still useful to the model as plain text.
    return { key, summary: key, status: '', type: '', description: out.slice(0, 8000), raw: out.slice(0, 12000) };
  }
  const fields = json.fields ?? json;
  return {
    key: json.key ?? key,
    summary: str(fields.summary) ?? key,
    status: str(fields.status?.name ?? fields.status) ?? '',
    type: str(fields.issuetype?.name ?? fields.type) ?? '',
    description: adfToText(fields.description).slice(0, 8000),
    raw: JSON.stringify(json).slice(0, 12000),
  };
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/** Jira descriptions are often Atlassian Document Format; flatten it to plain text. */
function adfToText(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  if (typeof node === 'object') {
    const n = node as { type?: string; text?: string; content?: unknown[] };
    if (n.type === 'text') return n.text ?? '';
    if (n.type === 'hardBreak') return '\n';
    const inner = adfToText(n.content ?? []);
    const block = ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(n.type ?? '');
    return n.type === 'listItem' ? `- ${inner}\n` : block ? `${inner}\n` : inner;
  }
  return '';
}
