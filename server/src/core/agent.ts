import { CopilotClient, approveAll } from '@github/copilot-sdk';

type ReasoningEffort = NonNullable<Parameters<CopilotClient['createSession']>[0]['reasoningEffort']>;
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { matchesGlob, numberPatch } from './diff.js';
import type { AnalysisResult, JiraIssue, PrDetails } from './types.js';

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

/** Output schema. Strict mode: every property required, nullable instead of optional. */
function analysisSchema(tags: string[]) {
  return z.strictObject({
    summary: z.string().describe('2-4 sentences: what the PR does and the overall verdict.'),
    descriptionClaims: z.array(
      z.strictObject({
        claim: z.string().describe('One concrete claim from the PR description, short.'),
        status: z.enum(['implemented', 'partial', 'missing', 'unclear']),
        evidence: z.string().describe('Where in the diff, or why not.'),
      }),
    ),
    acceptanceCriteria: z.array(
      z.strictObject({
        criterion: z.string(),
        status: z.enum(['covered', 'partial', 'not_covered', 'unclear']),
        evidence: z.string(),
      }),
    ),
    findings: z.array(
      z.strictObject({
        title: z.string(),
        severity: z.enum(['high', 'medium', 'low', 'info']),
        tags: z.array(z.enum(tags as [string, ...string[]])).describe('At least one tag.'),
        path: z.string().nullable().describe('File path exactly as in the diff, or null if not tied to a file.'),
        line: z.number().nullable().describe('New-file line number shown in the left column of the numbered diff, or null.'),
        explanation: z.string().describe('Why this matters, for the reviewer.'),
        suggestedComment: z.string().describe('Comment to post on the PR, addressed to the author. Polite, specific, actionable.'),
      }),
    ),
  });
}

/** Fixed rules the app depends on. Everything else comes from the editable files in ~/.mimir/prompts. */
const FIXED_RULES = `Only cite line numbers that appear in the numbered diff. Never invent code that is not in the diff.
Use only the allowed tags. Give every finding at least one tag.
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

type RawAnalysis = Omit<AnalysisResult, 'findings'> & { findings: Omit<AnalysisResult['findings'][number], 'id' | 'inline'>[] };

/** The exact text sent to the model, for the "Show prompt" view. */
export function renderPrompt(input: AnalysisInput, config: AppConfig): { system: string; user: string } {
  return { system: `${input.instructions}\n\n${FIXED_RULES}`, user: buildPrompt(input, config) };
}

export async function analyse(input: AnalysisInput, config: AppConfig): Promise<RawAnalysis> {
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
    const schema = analysisSchema(config.tags);
    return await session.sendAndWait(user, schema, 15 * 60_000);
  } finally {
    await session.disconnect().catch(() => {});
    await c.deleteSession(session.sessionId).catch(() => {});
  }
}

function buildPrompt({ pr, jira }: Pick<AnalysisInput, 'pr' | 'jira'>, config: AppConfig): string {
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
      '## Numbered diff\nLeft column = line number in the new file. "+" added, "-" removed, blank = unchanged.',
  );

  let budget = config.maxDiffChars;
  const skipped: string[] = [];
  for (const f of pr.files) {
    if (config.ignoreFiles.some((g) => matchesGlob(f.path, g))) {
      skipped.push(`${f.path} (ignored by config)`);
      continue;
    }
    if (!f.patch) {
      skipped.push(`${f.path} (${f.status}, no textual diff)`);
      continue;
    }
    const block = `### ${f.path} (${f.status}, +${f.additions} -${f.deletions})\n${numberPatch(f.patch)}`;
    if (block.length > budget) {
      skipped.push(`${f.path} (left out: diff budget reached)`);
      continue;
    }
    budget -= block.length;
    parts.push(block);
  }
  if (skipped.length) parts.push(`## Files not shown\n${skipped.join('\n')}`);
  return parts.join('\n\n');
}
