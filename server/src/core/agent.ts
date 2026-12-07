import { CopilotClient, approveAll } from '@github/copilot-sdk';

type ReasoningEffort = NonNullable<Parameters<CopilotClient['createSession']>[0]['reasoningEffort']>;
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { matchesGlob, parseHunks, renderHunk } from './diff.js';
import type { AnalysisResult, Hunk, JiraIssue, PrDetails, ReviewUsage } from './types.js';

let client: CopilotClient | null = null;
let starting: Promise<CopilotClient> | null = null;

/** One Copilot runtime shared by all reviews; uses your existing Copilot / gh login. */
function copilot(): Promise<CopilotClient> {
  if (client) return Promise.resolve(client);
  starting ??= (async () => {
    const c = new CopilotClient();
    await c.start();
    client = c;
    return c;
  })().catch((err) => {
    starting = null;
    throw err;
  });
  return starting;
}

export async function stopAgent(): Promise<void> {
  await client?.stop();
  client = null;
  starting = null;
}

const SUGGESTED_COMMENT_HELP =
  'Only when status is partial, missing or not_covered: a short, polite comment to the PR author saying what is not (fully) done, in the language of the PR description. Otherwise null.';

/** Output schema. Strict mode: every property required, nullable instead of optional. */
function analysisSchema(tags: string[]) {
  return z.strictObject({
    summary: z.string().describe('2-4 sentences: what the PR does and the overall verdict.'),
    descriptionClaims: z.array(
      z.strictObject({
        claim: z.string().describe('One concrete claim from the PR description, short.'),
        status: z.enum(['implemented', 'partial', 'missing', 'unclear']),
        evidence: z.string().describe('Where in the diff, or why not.'),
        suggestedComment: z.string().nullable().describe(SUGGESTED_COMMENT_HELP),
      }),
    ),
    acceptanceCriteria: z.array(
      z.strictObject({
        criterion: z.string(),
        status: z.enum(['covered', 'partial', 'not_covered', 'unclear']),
        evidence: z.string(),
        suggestedComment: z.string().nullable().describe(SUGGESTED_COMMENT_HELP),
      }),
    ),
    findings: z.array(
      z.strictObject({
        title: z.string(),
        severity: z.enum(['high', 'medium', 'low', 'info']),
        tags: z.array(z.enum(tags as [string, ...string[]])).describe('At least one tag.'),
        path: z.string().nullable().describe('File path exactly as in the diff, or null if not tied to a file.'),
        line: z.number().nullable().describe('New-file line number shown in the left column of the numbered diff, or null.'),
        suggestedComment: z
          .string()
          .describe(
            'The one comment for this finding: what the reviewer reads and exactly what is posted on the PR, addressed to the author. Self-contained: first the problem and why it matters (what can go wrong and when), then the concrete request or fix. Polite and specific.',
          ),
      }),
    ),
    chunks: z
      .array(
        z.strictObject({
          title: z.string().describe('Short name for what this group of changes does.'),
          why: z.string().describe('One sentence: why these hunks belong together.'),
          kind: z.enum(['behaviour', 'tests', 'config', 'docs', 'mechanical']),
          hunkIds: z.array(z.string()).describe('Hunk ids like "h3", from the [hN] markers in the diff.'),
        }),
      )
      .describe('Group every hunk into chunks of related changes, most important first. Each hunk in exactly one chunk.'),
    flow: z
      .strictObject({
        caption: z.string().describe('One or two sentences: which flow changes and how.'),
        before: z.string().nullable().describe('Mermaid flowchart of the flow before the PR, or null if the flow is new.'),
        after: z.string().nullable().describe('Mermaid flowchart of the flow after the PR, or null if the flow was removed.'),
      })
      .nullable()
      .describe('Before/after diagrams of the most important control-flow change. Null when control flow does not meaningfully change.'),
  });
}

/** Fixed rules the app depends on. Everything else comes from the editable files in ~/.mimir/prompts. */
const FIXED_RULES = `Only cite line numbers that appear in the numbered diff. Never invent code that is not in the diff.
Group the hunks into chunks of related changes (by intent, not by file) so a human can review one idea at a time.
Renames, formatting, usings/imports and other changes with no behaviour change go in "mechanical" chunks.
Use only the allowed tags. Give every finding at least one tag.
A finding has a short title and one comment (suggestedComment). There is no separate explanation: the comment is what the reviewer reads and what is posted on GitHub, so it must carry the full context itself, the problem and why it matters followed by what you ask the author to do. Do not write a comment that only makes sense next to the title.
Every description claim or acceptance criterion you mark partial, missing or not_covered is turned into a finding for the reviewer automatically (using its suggestedComment). Do not add a separate finding for the same gap; use findings for problems in the code.
Flow diagrams: fill "flow" only when the PR meaningfully changes control flow (new branches, retries, reordered steps, error paths, state transitions). Otherwise return null. Pick the single most important flow.
Write "before" and "after" as Mermaid source starting with "flowchart TD". Put every node label in double quotes, e.g. A["Send request"], use only letters and digits in node ids, label decisions like B{"Status 429?"} and edges like A -->|"yes"| B. Use no other diagram types, no styling, no click handlers, no HTML. Keep each diagram under about 15 nodes and use the same wording for unchanged steps in both.
You have no tools. Answer only with the requested structured output.`;

export interface ModelChoice {
  id: string;
  name: string;
  multiplier: number | null;
  contextWindow: number | null;
  reasoningEfforts: string[];
  defaultReasoningEffort: string | null;
}

let modelCache: { at: number; models: ModelChoice[] } | null = null;

/** Models your Copilot plan allows, for the start dialog. Cached for 10 minutes. */
export async function listModels(): Promise<ModelChoice[]> {
  if (modelCache && Date.now() - modelCache.at < 10 * 60_000) return modelCache.models;
  const c = await copilot();
  const models = (await c.listModels())
    .filter((m) => m.policy?.state !== 'disabled')
    .map((m) => ({
      id: m.id,
      name: m.name,
      multiplier: m.billing?.multiplier ?? null,
      contextWindow: m.capabilities?.limits?.max_context_window_tokens ?? null,
      reasoningEfforts: m.supportedReasoningEfforts ?? [],
      defaultReasoningEffort: m.defaultReasoningEffort ?? null,
    }));
  modelCache = { at: Date.now(), models };
  return models;
}

export interface AnalysisInput {
  pr: PrDetails;
  jira: JiraIssue | null;
  /** Editable instructions (reviewer.md, tags.md, focus, system, repo). */
  instructions: string;
  model: string | null;
  reasoningEffort: string | null;
}

export type RawAnalysis = Omit<AnalysisResult, 'findings' | 'hunks' | 'chunks'> & {
  findings: Omit<AnalysisResult['findings'][number], 'id' | 'inline'>[];
  chunks: { title: string; why: string; kind: 'behaviour' | 'tests' | 'config' | 'docs' | 'mechanical'; hunkIds: string[] }[];
};

export interface RenderedPrompt {
  system: string;
  user: string;
  /** Hunks sent to the model (ids h1…), and those left out (ids x1…). */
  hunks: Hunk[];
  skipped: Hunk[];
}

/** The exact text sent to the model, for the "Show prompt" view. */
export function renderPrompt(input: AnalysisInput, config: AppConfig): RenderedPrompt {
  const { text, hunks, skipped } = buildPrompt(input, config);
  return { system: `${input.instructions}\n\n${FIXED_RULES}`, user: text, hunks, skipped };
}

export async function analyse(input: AnalysisInput, config: AppConfig): Promise<{ analysis: RawAnalysis; usage: ReviewUsage | null }> {
  const c = await copilot();
  const { system, user } = renderPrompt(input, config);
  const session = await c.createSession({
    model: input.model ?? undefined,
    reasoningEffort: (input.reasoningEffort as ReasoningEffort | null) ?? undefined,
    availableTools: [], // no shell, no file access: the model only sees what we send
    onPermissionRequest: approveAll, // nothing to approve with no tools; avoids pending requests
    systemMessage: { mode: 'append', content: system },
  });
  try {
    // Sum every model call of the session (retries, repair turns) as the SDK reports it.
    const usage: ReviewUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0, models: [] };
    session.on('assistant.usage', (e) => {
      const d = e.data;
      usage.inputTokens += d.inputTokens ?? 0;
      usage.outputTokens += d.outputTokens ?? 0;
      usage.calls++;
      const model = d.modelDisplayName ?? d.model;
      if (model && !usage.models.includes(model)) usage.models.push(model);
    });
    const schema = analysisSchema(config.tags);
    const analysis = await session.sendAndWait(user, schema, 15 * 60_000);
    usage.totalTokens = usage.inputTokens + usage.outputTokens;
    return { analysis, usage: usage.calls ? usage : null };
  } finally {
    await session.disconnect().catch(() => {});
    await c.deleteSession(session.sessionId).catch(() => {});
  }
}

function buildPrompt({ pr, jira }: Pick<AnalysisInput, 'pr' | 'jira'>, config: AppConfig): { text: string; hunks: Hunk[]; skipped: Hunk[] } {
  const parts: string[] = [];
  parts.push(`# Pull request ${pr.owner}/${pr.repo}#${pr.number}: ${pr.title}`);
  parts.push(`Branch ${pr.headRef} -> ${pr.baseRef}, author ${pr.author}.`);
  parts.push(`## PR description\n${pr.body.trim() || '(empty)'}`);

  if (jira) {
    parts.push(`## Jira ${jira.key}: ${jira.summary} [${jira.type}, ${jira.status}]\n${jira.description || '(no description)'}`);
    parts.push(`Raw Jira data (may contain acceptance criteria in custom fields):\n${jira.raw}`);
  } else {
    parts.push('## Jira\nNo ticket. Return an empty acceptanceCriteria list.');
  }

  parts.push(
    `## Allowed tags\n${config.tags.join(', ')}. Every finding needs at least one.\n` +
      '## Numbered diff\nLeft column = line number in the new file. "+" added, "-" removed, blank = unchanged.\n' +
      'Each hunk header ends with its id, e.g. [h3]. Use these ids in chunks.',
  );

  let budget = config.maxDiffChars;
  const notShown: string[] = [];
  const hunks: Hunk[] = [];
  const skipped: Hunk[] = [];
  const skip = (path: string, patch: string | null, reason: string) => {
    notShown.push(`${path} (${reason})`);
    for (const h of parseHunks(path, patch)) skipped.push({ ...h, id: `x${skipped.length + 1}` });
  };
  for (const f of pr.files) {
    if (config.ignoreFiles.some((g) => matchesGlob(f.path, g))) {
      skip(f.path, f.patch, 'ignored by config');
      continue;
    }
    if (!f.patch) {
      notShown.push(`${f.path} (${f.status}, no textual diff)`);
      continue;
    }
    const fileHunks = parseHunks(f.path, f.patch).map((h, i) => ({ ...h, id: `h${hunks.length + i + 1}` }));
    const block = `### ${f.path} (${f.status}, +${f.additions} -${f.deletions})\n${fileHunks.map(renderHunk).join('\n')}`;
    if (block.length > budget) {
      skip(f.path, f.patch, 'left out: diff budget reached');
      continue;
    }
    budget -= block.length;
    hunks.push(...fileHunks);
    parts.push(block);
  }
  if (notShown.length) parts.push(`## Files not shown\n${notShown.join('\n')}`);
  return { text: parts.join('\n\n'), hunks, skipped };
}
