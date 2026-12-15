import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { saveConfig, type AppConfig } from './config.js';
import { commentableLines } from './diff.js';
import { createKeyFinder, PROJECT_KEY, type JiraProject } from './jira.js';
import { store } from './store.js';
import type {
  Chunk,
  Hunk,
  FindingState,
  InboxPr,
  JiraIssue,
  PrDetails,
  PrRef,
  ReviewEvent,
  ReviewRecord,
  ReviewedPr,
} from './types.js';
import { prKey, type ReviewUsage } from './types.js';
import { renderPrompt, type AnalysisInput, type ModelChoice, type RawAnalysis } from './agent.js';
import { buildInstructions } from './prompts.js';
import type { InlineComment } from './github.js';

const AUTO_REVIEW_INTERVAL_MS = 10 * 60_000;

/** Everything that talks to the outside world. Swapped for fakes in demo mode. */
export interface Services {
  listMyPrs(findJiraKey: (texts: string[]) => string | null, isHidden: (repo: string) => boolean): Promise<{ prs: InboxPr[]; hidden: number }>;
  listReviewedPrs(isHidden: (repo: string) => boolean): Promise<ReviewedPr[]>;
  getPrDetails(ref: PrRef): Promise<PrDetails>;
  fetchJira(key: string): Promise<JiraIssue>;
  listJiraProjects(): Promise<JiraProject[]>;
  listModels(): Promise<ModelChoice[]>;
  getRepoInstructions(ref: PrRef, sha: string): Promise<string | null>;
  analyse(input: AnalysisInput): Promise<{ analysis: RawAnalysis; usage: ReviewUsage | null }>;
  publishReview(ref: PrRef, commitId: string, event: ReviewEvent, body: string, comments: InlineComment[]): Promise<string>;
}

/** What the inbox shows per PR. */
export interface ReviewSummary extends PrRef {
  title: string;
  url: string;
  status: ReviewRecord['status'];
  step: string | null;
  error: string | null;
  needsAttention: boolean;
  /** The model returned next to nothing; the review should be re-run, probably with a stronger model. */
  incomplete: boolean;
  high: number;
  findings: number;
  queued: number;
  publishedAt: string | null;
  reviewedSha: string;
}

export class HttpError extends Error {
  constructor(public status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

export class ReviewService {
  /** Emits 'summary' (ReviewSummary) whenever a review changes. */
  readonly events = new EventEmitter();
  private findKey: (texts: string[]) => string | null;
  private running = 0;
  private readonly queue: PrRef[] = [];

  constructor(private readonly services: Services, readonly config: AppConfig) {
    this.findKey = createKeyFinder(config.jiraProjects);
    this.events.setMaxListeners(100);
    // Resume work that was interrupted by a restart.
    for (const r of store.all()) {
      if (r.status === 'queued' || r.status === 'running') {
        r.status = 'queued';
        r.step = 'Waiting (resumed after restart)';
        store.save(r);
        this.queue.push({ owner: r.owner, repo: r.repo, number: r.number });
      }
    }
    this.pump();
    if (config.autoReview) this.startAutoReview();
  }

  private autoTimer: NodeJS.Timeout | null = null;
  private autoPolling = false;

  private startAutoReview() {
    if (this.autoTimer) return;
    this.autoTimer = setInterval(() => void this.autoReviewNow(), AUTO_REVIEW_INTERVAL_MS);
    this.autoTimer.unref();
    void this.autoReviewNow();
  }

  /** Turns the auto-review switch on or off. Only PRs created after it was turned on are reviewed. */
  setAutoReview(enabled: boolean): boolean {
    if (enabled === this.config.autoReview) return enabled;
    this.config.autoReview = enabled;
    if (enabled) {
      this.config.autoReviewSince = new Date().toISOString();
      this.startAutoReview();
    } else if (this.autoTimer) {
      clearInterval(this.autoTimer);
      this.autoTimer = null;
    }
    saveConfig(this.config);
    return enabled;
  }

  /** Queues a review for every new PR (review requested or assigned, not draft) that has none yet. */
  async autoReviewNow(): Promise<void> {
    if (this.autoPolling || !this.config.autoReview) return;
    this.autoPolling = true;
    try {
      const since = this.config.autoReviewSince ?? '';
      const { prs } = await this.services.listMyPrs(this.findKey, (repo) => this.isHidden(repo));
      for (const pr of prs) {
        if (pr.draft || pr.createdAt <= since || store.get(pr)) continue;
        if (!pr.reasons.some((r) => r === 'review-requested' || r === 'assigned')) continue;
        this.enqueue(pr, pr.title, pr.url, pr.headSha, this.config.model, this.config.reasoningEffort);
        const queued = store.get(pr);
        if (queued) {
          queued.autoPublish = true;
          this.save(queued);
        }
      }
    } catch (err) {
      console.warn(`Auto-review check failed: ${(err as Error).message}`);
    } finally {
      this.autoPolling = false;
    }
  }

  private async autoPublish(r: ReviewRecord): Promise<void> {
    if (!r.autoPublish || !r.result || r.incomplete) return;
    try {
      await this.publish(r, { event: 'COMMENT', body: r.result.summary, include: r.result.findings.map((f) => f.id) });
    } catch (err) {
      r.error = `Auto-publish failed: ${(err as Error).message}`;
      this.save(r);
    }
  }

  async inbox(): Promise<{ prs: InboxPr[]; reviews: ReviewSummary[]; hidden: number }> {
    const { prs, hidden } = await this.services.listMyPrs(this.findKey, (repo) => this.isHidden(repo));
    const wanted = new Set(prs.map(prKey));
    const reviews = store
      .all()
      .filter((r) => !this.isHidden(r.repo))
      .filter((r) => wanted.has(prKey(r)) || r.status === 'running' || r.status === 'queued');
    return { prs, reviews: reviews.map(summarise), hidden };
  }

  /**
   * PRs you have reviewed before: GitHub's reviewed-by search (includes closed and merged PRs) plus any
   * locally published review GitHub didn't list. Each comes with its stored review, if there is one.
   */
  async reviewed(): Promise<{ prs: ReviewedPr[]; reviews: ReviewSummary[]; error: string | null }> {
    let prs: ReviewedPr[] = [];
    let error: string | null = null;
    try {
      prs = await this.services.listReviewedPrs((repo) => this.isHidden(repo));
    } catch (err) {
      error = (err as Error).message; // local reviews are still shown
    }
    const local = store.all().filter((r) => !this.isHidden(r.repo));
    const listed = new Set(prs.map(prKey));
    for (const r of local) {
      const last = r.published[r.published.length - 1];
      if (last && !listed.has(prKey(r))) {
        prs.push({ owner: r.owner, repo: r.repo, number: r.number, title: r.title, author: r.pr?.author ?? '', url: r.url, state: null, updatedAt: last.at });
      }
    }
    prs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const shown = new Set(prs.map(prKey));
    return { prs, reviews: local.filter((r) => shown.has(prKey(r))).map(summarise), error };
  }

  /** "convey" hides the repo "convey" and every "convey-*" repo. */
  isHidden(repo: string): boolean {
    const name = repo.toLowerCase();
    return this.config.hiddenSystems.some((s) => name === s || name.startsWith(`${s}-`));
  }

  setHiddenSystems(systems: string[]): string[] {
    const clean = [...new Set(systems.map((s) => s.trim().toLowerCase().replace(/-+$/, '')).filter(Boolean))];
    const bad = clean.filter((s) => !/^[a-z0-9][a-z0-9_.-]*$/.test(s));
    if (bad.length) throw new HttpError(400, `Not a valid system prefix: ${bad.join(', ')}`);
    this.config.hiddenSystems = clean;
    saveConfig(this.config);
    return clean;
  }

  listModels(): Promise<ModelChoice[]> {
    return this.services.listModels();
  }

  /** Queues a (re-)review with the chosen model, and remembers the choice for next time. */
  enqueue(ref: PrRef, title = '', url = '', headSha = '', model: string | null = null, reasoningEffort: string | null = null): ReviewSummary {
    const existing = store.get(ref);
    if (existing && (existing.status === 'queued' || existing.status === 'running')) return summarise(existing);
    const record: ReviewRecord = {
      ...ref,
      title: title || existing?.title || '',
      url: url || existing?.url || '',
      headSha: headSha || existing?.headSha || '',
      status: 'queued',
      step: 'Waiting for a free slot',
      error: null,
      model,
      reasoningEffort,
      queuedAt: new Date().toISOString(),
      completedAt: null,
      seenAt: null,
      pr: existing?.pr ?? null,
      jira: existing?.jira ?? null,
      jiraError: null,
      result: existing?.result ?? null,
      findingState: existing?.findingState ?? {},
      chunkState: existing?.chunkState ?? {},
      ownComments: existing?.ownComments ?? [],
      published: existing?.published ?? [],
    };
    this.save(record);
    this.queue.push(ref);
    this.pump();
    return summarise(record);
  }

  listJiraProjects(): Promise<JiraProject[]> {
    return this.services.listJiraProjects();
  }

  /** Saves the chosen Jira projects and applies them to the inbox and new reviews right away. */
  setJiraProjects(keys: string[]): string[] {
    const clean = [...new Set(keys.map((k) => k.trim().toUpperCase()).filter(Boolean))];
    const bad = clean.filter((k) => !PROJECT_KEY.test(k));
    if (bad.length) throw new HttpError(400, `Not a Jira project key: ${bad.join(', ')} (letters, digits and _, starting with a letter)`);
    this.config.jiraProjects = clean;
    saveConfig(this.config);
    this.findKey = createKeyFinder(clean);
    return clean;
  }

  rememberModel(model: string | null, reasoningEffort: string | null): void {
    if (this.config.model === model && this.config.reasoningEffort === reasoningEffort) return;
    this.config.model = model;
    this.config.reasoningEffort = reasoningEffort;
    saveConfig(this.config);
  }

  prompt(ref: PrRef): string {
    const text = store.getPrompt(ref);
    if (!text) throw new HttpError(404, 'No prompt saved for this review yet');
    return text;
  }

  get(ref: PrRef): ReviewRecord {
    const r = store.get(ref);
    if (!r) throw new HttpError(404, `No review for ${prKey(ref)}`);
    return r;
  }

  markSeen(ref: PrRef): ReviewRecord {
    const r = this.get(ref);
    if (r.status === 'completed' || r.status === 'failed') {
      r.seenAt = new Date().toISOString();
      this.save(r);
    }
    return r;
  }

  updateFinding(ref: PrRef, id: string, patch: FindingState): ReviewRecord {
    const r = this.get(ref);
    if (!r.result?.findings.some((f) => f.id === id)) throw new HttpError(404, `No finding ${id}`);
    if (patch.tags) this.checkTags(patch.tags);
    const next = { ...r.findingState[id], ...patch };
    if (patch.queued) next.dismissed = false;
    if (patch.dismissed) next.queued = false;
    r.findingState[id] = next;
    this.save(r);
    return r;
  }

  updateChunk(ref: PrRef, id: string, patch: { reviewed: boolean }): ReviewRecord {
    const r = this.get(ref);
    if (!r.result?.chunks?.some((c) => c.id === id)) throw new HttpError(404, `No chunk ${id}`);
    r.chunkState = { ...(r.chunkState ?? {}), [id]: { reviewed: !!patch.reviewed } };
    this.save(r);
    return r;
  }

  addComment(ref: PrRef, c: { path: string; line: number; body: string; tags: string[] }): ReviewRecord {
    const r = this.get(ref);
    this.checkTags(c.tags);
    if (c.tags.length === 0) throw new HttpError(400, 'Pick at least one tag');
    if (!c.body.trim()) throw new HttpError(400, 'Comment is empty');
    const file = r.pr?.files.find((f) => f.path === c.path);
    if (!file || !commentableLines(file.patch).has(c.line)) {
      throw new HttpError(400, `${c.path}:${c.line} is not part of the diff, so GitHub would reject an inline comment there`);
    }
    r.ownComments.push({ id: `c-${randomUUID().slice(0, 8)}`, ...c });
    this.save(r);
    return r;
  }

  updateComment(ref: PrRef, id: string, patch: { body?: string; tags?: string[] }): ReviewRecord {
    const r = this.get(ref);
    const c = r.ownComments.find((x) => x.id === id);
    if (!c) throw new HttpError(404, `No comment ${id}`);
    const body = patch.body ?? c.body;
    const tags = patch.tags ?? c.tags;
    this.checkTags(tags);
    if (tags.length === 0) throw new HttpError(400, 'Pick at least one tag');
    if (!body.trim()) throw new HttpError(400, 'Comment is empty');
    c.body = body;
    c.tags = [...new Set(tags)];
    this.save(r);
    return r;
  }

  removeComment(ref: PrRef, id: string): ReviewRecord {
    const r = this.get(ref);
    r.ownComments = r.ownComments.filter((c) => c.id !== id);
    this.save(r);
    return r;
  }

  /** Posts the selected comments as one GitHub review. */
  async publish(ref: PrRef, req: { event: ReviewEvent; body: string; include: string[] }): Promise<ReviewRecord> {
    const r = this.get(ref);
    if (!r.result || !r.pr) throw new HttpError(409, 'Review has not completed');
    const include = new Set(req.include);
    const inline: InlineComment[] = [];
    const general: string[] = [];

    for (const f of r.result.findings) {
      if (!include.has(f.id)) continue;
      const state = r.findingState[f.id] ?? {};
      const tags = state.tags ?? f.tags;
      if (tags.length === 0) throw new HttpError(400, `Finding "${f.title}" has no tags`);
      const text = withTags(state.comment ?? f.suggestedComment, tags);
      if (f.inline && f.path && f.line) inline.push({ path: f.path, line: f.line, body: text });
      else {
        const item = text.replace(/\n/g, '\n  ');
        general.push(f.path ? `- \`${f.path}${f.line ? `:${f.line}` : ''}\` ${item}` : `- ${item}`);
      }
    }
    for (const c of r.ownComments) {
      if (include.has(c.id)) inline.push({ path: c.path, line: c.line, body: withTags(c.body, c.tags) });
    }

    const body = [req.body.trim(), general.length ? `**Other notes**\n${general.join('\n')}` : '']
      .filter(Boolean)
      .join('\n\n');
    if (req.event !== 'APPROVE' && !body && inline.length === 0) throw new HttpError(400, 'Nothing to publish');

    const url = await this.services.publishReview(ref, r.pr.headSha, req.event, body, inline);
    r.published.push({ at: new Date().toISOString(), event: req.event, inlineComments: inline.length, url, headSha: r.pr.headSha });
    this.save(r);
    return r;
  }

  private checkTags(tags: string[]) {
    const unknown = tags.filter((t) => !this.config.tags.includes(t));
    if (unknown.length) throw new HttpError(400, `Unknown tags: ${unknown.join(', ')}`);
  }

  private save(r: ReviewRecord) {
    store.save(r);
    this.events.emit('summary', summarise(r));
  }

  private pump() {
    while (this.running < this.config.maxParallelReviews && this.queue.length > 0) {
      const ref = this.queue.shift()!;
      this.running++;
      this.runJob(ref).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private async runJob(ref: PrRef): Promise<void> {
    const r = store.get(ref);
    if (!r) return;
    const step = (text: string) => {
      r.status = 'running';
      r.step = text;
      this.save(r);
    };
    try {
      step('Fetching pull request');
      const pr = await this.services.getPrDetails(ref);
      r.pr = pr;
      r.title = pr.title;
      r.url = pr.url;
      r.headSha = pr.headSha;

      const key = this.findKey([pr.body, pr.title, pr.headRef]);
      r.jira = null;
      r.jiraError = null;
      if (key) {
        step(`Fetching ${key} from Jira`);
        try {
          r.jira = await this.services.fetchJira(key);
        } catch (err) {
          r.jiraError = (err as Error).message; // review continues without Jira
        }
      }

      const repoInstructions = this.config.useRepoInstructions ? await this.services.getRepoInstructions(ref, pr.headSha).catch(() => null) : null;
      const input: AnalysisInput = {
        pr,
        jira: r.jira,
        instructions: buildInstructions(ref.repo, this.config, repoInstructions),
        model: r.model ?? null,
        reasoningEffort: r.reasoningEffort ?? null,
      };
      const { system, user, hunks, skipped } = renderPrompt(input, this.config);
      store.savePrompt(ref, `# Model\n${input.model ?? "Copilot's default"}${input.reasoningEffort ? ` (reasoning: ${input.reasoningEffort})` : ''}\n\n# System instructions\n\n${system}\n\n# Prompt\n\n${user}\n`);

      step(`Copilot is reviewing the changes${input.model ? ` (${input.model})` : ''}`);
      const { analysis: raw, usage } = await this.services.analyse(input);
      r.usage = usage;
      r.incomplete = incompleteReason(raw, usage, hunks);

      step('Checking line numbers');
      const lineSets = new Map(pr.files.map((f) => [f.path, commentableLines(f.patch)]));
      r.result = {
        ...raw,
        hunks: [...hunks, ...skipped],
        chunks: buildChunks(raw.chunks ?? [], hunks, skipped),
        findings: [...raw.findings, ...gapFindings(raw, r.jira?.key ?? null, this.config.tags)].map((f, i) => ({
          ...f,
          id: `f${i + 1}`,
          line: f.line == null ? null : Math.round(f.line),
          tags: [...new Set(f.tags)],
          inline: !!(f.path && f.line && lineSets.get(f.path)?.has(Math.round(f.line))),
        })),
      };
      // Old triage refers to old finding and chunk ids; drop it on a fresh analysis.
      r.findingState = {};
      r.chunkState = {};
      r.status = 'completed';
      r.step = null;
      r.error = null;
      r.completedAt = new Date().toISOString();
      r.seenAt = null;
      this.save(r);
      await this.autoPublish(r);
    } catch (err) {
      r.status = 'failed';
      r.step = null;
      r.seenAt = null;
      r.completedAt = new Date().toISOString();
      r.error = (err as Error).message;
      this.save(r);
    }
  }
}

/**
 * Smaller models sometimes hand back an essentially empty result (or say they couldn't finish) and the pass
 * still "succeeds". Returns why the result looks incomplete, or null when it looks fine. Heuristics, so they
 * are deliberately narrow: an empty result for a non-trivial diff, a "could not complete" summary, or a
 * tiny answer to a big prompt.
 */
export function incompleteReason(raw: RawAnalysis, usage: ReviewUsage | null, hunks: Hunk[]): string | null {
  const reasons: string[] = [];
  const changedLines = hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind !== 'ctx').length, 0);
  const nothing =
    raw.findings.length === 0 && (raw.descriptionClaims ?? []).length === 0 && (raw.acceptanceCriteria ?? []).length === 0 && (raw.chunks ?? []).length === 0;
  if (nothing && changedLines >= 5) reasons.push('The model returned no findings, claims or change groups for a non-trivial diff.');
  if (/\b(could not|couldn't|cannot|can't|unable to|was not able to)\b[^.]{0,60}\b(complete|finish|review|analy[sz]e)/i.test(raw.summary ?? '')) {
    reasons.push('The model said it could not complete the review.');
  }
  if (usage && usage.outputTokens < 300 && usage.inputTokens > 10_000) {
    reasons.push(`The model answered with only ${usage.outputTokens} tokens to a prompt of ${usage.inputTokens}.`);
  }
  return reasons.length ? reasons.join(' ') : null;
}

/**
 * Findings for description claims and Jira acceptance criteria that the code only partly meets or doesn't meet,
 * so they can be triaged and published like any other finding. They aren't tied to a line, so they go in the
 * review summary. "unclear" is not a gap.
 */
export function gapFindings(raw: Pick<RawAnalysis, 'descriptionClaims' | 'acceptanceCriteria'>, jiraKey: string | null, allowedTags: string[]): RawAnalysis['findings'] {
  const tags = allowedTags.includes('description-mismatch') ? ['description-mismatch'] : [];
  const make = (what: string, source: string, partial: boolean, comment: string | null | undefined, fallback: string): RawAnalysis['findings'][number] => ({
    title: `${source} ${partial ? 'only partly met' : 'not met'}: ${what}`,
    severity: partial ? 'low' : 'medium',
    tags,
    path: null,
    line: null,
    suggestedComment: comment?.trim() || fallback,
  });
  const out: RawAnalysis['findings'] = [];
  for (const c of raw.descriptionClaims ?? []) {
    if (c.status !== 'partial' && c.status !== 'missing') continue;
    out.push(make(c.claim, 'PR description', c.status === 'partial', c.suggestedComment,
      `The PR description says "${c.claim}", but this ${c.status === 'partial' ? 'seems to be only partly implemented' : 'does not seem to be implemented'}: ${c.evidence}`));
  }
  for (const a of raw.acceptanceCriteria ?? []) {
    if (a.status !== 'partial' && a.status !== 'not_covered') continue;
    out.push(make(a.criterion, jiraKey ?? 'Jira', a.status === 'partial', a.suggestedComment,
      `Acceptance criterion${jiraKey ? ` in ${jiraKey}` : ''} "${a.criterion}" ${a.status === 'partial' ? 'seems to be only partly covered' : 'does not seem to be covered'}: ${a.evidence}`));
  }
  return out;
}

/**
 * Trusts the model's grouping only as far as it is valid: unknown ids are dropped, a hunk
 * claimed twice stays in its first chunk, and hunks no chunk claimed are never lost.
 */
export function buildChunks(raw: RawAnalysis['chunks'], hunks: Hunk[], skipped: Hunk[]): Chunk[] {
  const known = new Set(hunks.map((h) => h.id));
  const used = new Set<string>();
  const chunks: Chunk[] = [];
  for (const c of raw) {
    const ids: string[] = [];
    for (const id of c.hunkIds) {
      if (known.has(id) && !used.has(id)) {
        used.add(id);
        ids.push(id);
      }
    }
    if (ids.length) chunks.push({ id: `c${chunks.length + 1}`, title: c.title, why: c.why, kind: c.kind, hunkIds: ids });
  }
  const leftover = hunks.filter((h) => !used.has(h.id));
  if (leftover.length) {
    // One chunk per file for anything the model didn't group (also the fallback if it returned no chunks).
    const byFile = new Map<string, string[]>();
    for (const h of leftover) byFile.set(h.path, [...(byFile.get(h.path) ?? []), h.id]);
    for (const [path, ids] of byFile) {
      chunks.push({ id: `c${chunks.length + 1}`, title: path.split('/').pop() ?? path, why: `Changes in ${path}.`, kind: 'behaviour', hunkIds: ids });
    }
  }
  if (skipped.length) {
    chunks.push({ id: `c${chunks.length + 1}`, title: 'Not analysed', why: 'Ignored by config or over the diff budget. Copilot did not see these.', kind: 'not-analysed', hunkIds: skipped.map((h) => h.id) });
  }
  return chunks;
}

const TAG_COLOURS: Record<string, string> = {
  security: 'critical',
  bug: 'red',
  performance: 'orange',
  ux: 'blueviolet',
  tests: 'green',
  readability: 'blue',
  docs: 'lightgrey',
  scope: 'yellow',
  'description-mismatch': 'yellowgreen',
};
const FALLBACK_COLOURS = ['teal', 'ff69b4', '8a2be2', '2f4f4f', 'a0522d', 'dc143c'];

/** shields.io badge for a tag; same tag always gets the same colour. */
function tagBadge(tag: string): string {
  let hash = 0;
  for (const ch of tag) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const colour = TAG_COLOURS[tag] ?? FALLBACK_COLOURS[hash % FALLBACK_COLOURS.length];
  const label = tag.replace(/-/g, '--').replace(/_/g, '__').replace(/ /g, '_');
  return `![${tag}](https://img.shields.io/badge/${encodeURIComponent(label)}-${colour}?style=flat-square)`;
}

/** Appends the tag badges as a footer on the comment. */
function withTags(body: string, tags: string[]): string {
  return `${body.trimEnd()}\n\n${tags.map(tagBadge).join(' ')}`;
}

export function summarise(r: ReviewRecord): ReviewSummary {
  const findings = r.result?.findings ?? [];
  const queued = findings.filter((f) => r.findingState[f.id]?.queued).length + r.ownComments.length;
  const last = r.published[r.published.length - 1];
  return {
    owner: r.owner,
    repo: r.repo,
    number: r.number,
    title: r.title,
    url: r.url,
    status: r.status,
    step: r.step,
    error: r.error,
    needsAttention: (r.status === 'completed' || r.status === 'failed') && !r.seenAt,
    incomplete: r.status === 'completed' && !!r.incomplete,
    high: findings.filter((f) => f.severity === 'high' && !r.findingState[f.id]?.dismissed).length,
    findings: findings.length,
    queued,
    publishedAt: last?.at ?? null,
    reviewedSha: r.headSha,
  };
}
