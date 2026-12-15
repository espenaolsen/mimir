import { Injectable, computed, signal } from '@angular/core';

// Mirrors server/src/core/types.ts (API-facing parts).
export type Severity = 'high' | 'medium' | 'low' | 'info';
export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface PrRef { owner: string; repo: string; number: number; }

export interface InboxPr extends PrRef {
  title: string; author: string; url: string; draft: boolean; createdAt?: string; updatedAt: string; headSha: string;
  additions: number; deletions: number; changedFiles: number; jiraKey: string | null;
  reasons: ('review-requested' | 'assigned' | 'authored')[];
}

export interface ReviewedPr extends PrRef {
  title: string; author: string; url: string; state: 'open' | 'closed' | 'merged' | null; updatedAt: string;
}

export interface ModelChoice {
  id: string; name: string; multiplier: number | null; contextWindow: number | null;
  reasoningEfforts: string[]; defaultReasoningEffort: string | null;
}

/** What the start dialog needs to queue a review. */
export interface StartTarget extends PrRef { title: string; url: string; headSha: string; }

export interface ReviewSummary extends PrRef {
  title: string; url: string;
  status: JobStatus; step: string | null; error: string | null; needsAttention: boolean;
  incomplete: boolean;
  high: number; findings: number; queued: number; publishedAt: string | null; reviewedSha: string;
}

export interface DiffLine { kind: 'add' | 'del' | 'ctx'; old: number | null; new: number | null; text: string; }
export interface Hunk { id: string; path: string; header: string; lines: DiffLine[]; }
export type ChunkKind = 'behaviour' | 'tests' | 'config' | 'docs' | 'mechanical' | 'not-analysed';
export interface Chunk { id: string; title: string; why: string; kind: ChunkKind; hunkIds: string[]; }

/** Mermaid source. before is null for a new flow, after for a removed one. */
export interface FlowDiagrams { caption: string; before: string | null; after: string | null; }

export interface ChangedFile { path: string; status: string; additions: number; deletions: number; patch: string | null; }
export interface Finding {
  id: string; title: string; severity: Severity; tags: string[]; path: string | null; line: number | null;
  /** Only on reviews made before the comment became self-contained. */
  explanation?: string; suggestedComment: string; inline: boolean;
}
export interface FindingState { queued?: boolean; dismissed?: boolean; comment?: string; tags?: string[]; }
/** Stable hue (0-359) per tag name, used for coloured tag chips. */
export function tagHue(tag: string): number {
  let h = 0;
  for (const ch of tag) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

export interface OwnComment { id: string; path: string; line: number; body: string; tags: string[]; }

export interface ReviewRecord extends PrRef {
  title: string; url: string; headSha: string; status: JobStatus; step: string | null; error: string | null;
  model: string | null; reasoningEffort: string | null;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number; calls: number; models: string[] } | null;
  /** Why the review looks incomplete (model returned next to nothing); null/absent when it looks fine. */
  incomplete?: string | null;
  queuedAt: string; completedAt: string | null; seenAt: string | null;
  pr: { title: string; body: string; author: string; url: string; headSha: string; headRef: string; baseRef: string; files: ChangedFile[] } | null;
  jira: { key: string; summary: string; status: string; type: string; description: string } | null;
  jiraError: string | null;
  result: {
    summary: string;
    descriptionClaims: { claim: string; status: 'implemented' | 'partial' | 'missing' | 'unclear'; evidence: string }[];
    acceptanceCriteria: { criterion: string; status: 'covered' | 'partial' | 'not_covered' | 'unclear'; evidence: string }[];
    findings: Finding[];
    /** Missing on reviews made before the Changes tab existed. */
    hunks?: Hunk[];
    chunks?: Chunk[];
    /** Missing on reviews made before the Flow tab existed; null when control flow doesn't change. */
    flow?: FlowDiagrams | null;
  } | null;
  findingState: Record<string, FindingState>;
  chunkState?: Record<string, { reviewed?: boolean }>;
  ownComments: OwnComment[];
  published: { at: string; event: ReviewEvent; inlineComments: number; url: string; headSha: string }[];
}

export const keyOf = (r: PrRef) => `${r.owner}/${r.repo}#${r.number}`;
const path = (r: PrRef) => `/api/reviews/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}/${r.number}`;

@Injectable({ providedIn: 'root' })
export class Api {
  /** Latest summary per PR, kept live by the server's event stream. */
  readonly summaries = signal<Record<string, ReviewSummary>>({});
  readonly tags = signal<string[]>([]);
  /** Jira project keys, e.g. ["TKFLYT"]. null until loaded. */
  readonly jiraProjects = signal<string[] | null>(null);
  /** Repo-name prefixes hidden from the app, e.g. ["convey"]. */
  readonly hiddenSystems = signal<string[]>([]);
  readonly autoReview = signal(false);
  readonly attentionCount = computed(() => Object.values(this.summaries()).filter((s) => s.needsAttention).length);
  private lastStatus = new Map<string, JobStatus>();

  constructor() {
    this.request<{ tags: string[]; jiraProjects: string[]; hiddenSystems: string[]; autoReview: boolean }>('GET', '/api/config')
      .then((c) => {
        this.tags.set(c.tags);
        this.jiraProjects.set(c.jiraProjects);
        this.hiddenSystems.set(c.hiddenSystems);
        this.autoReview.set(c.autoReview);
      })
      .catch(() => {});
    this.listen();
  }

  async inbox() {
    const res = await this.request<{ prs: InboxPr[]; reviews: ReviewSummary[]; hidden: number }>('GET', '/api/inbox');
    // Replace, not merge: reviews of PRs that are now hidden or closed drop out of the counts.
    const fresh: Record<string, ReviewSummary> = {};
    for (const s of res.reviews) fresh[keyOf(s)] = s;
    this.summaries.set(fresh);
    return res;
  }

  /** PRs you have reviewed before. Does not touch the live summaries the inbox uses. */
  reviewed() {
    return this.request<{ prs: ReviewedPr[]; reviews: ReviewSummary[]; error: string | null }>('GET', '/api/reviewed');
  }

  models() {
    return this.request<{ models: ModelChoice[]; last: { model: string | null; reasoningEffort: string | null }; error: string | null }>('GET', '/api/models');
  }

  start(prs: StartTarget[], model: string | null, reasoningEffort: string | null) {
    return this.request<ReviewSummary[]>('POST', '/api/reviews', {
      prs: prs.map((p) => ({ owner: p.owner, repo: p.repo, number: p.number, title: p.title, url: p.url, headSha: p.headSha })),
      model,
      reasoningEffort,
    }).then((list) => list.forEach((s) => this.upsert(s, false)));
  }

  promptUrl(ref: PrRef) { return `${path(ref)}/prompt`; }

  get(ref: PrRef) { return this.request<ReviewRecord>('GET', path(ref)); }
  markSeen(ref: PrRef) { return this.request<ReviewRecord>('POST', `${path(ref)}/seen`); }
  updateFinding(ref: PrRef, id: string, patch: FindingState) {
    return this.request<ReviewRecord>('PATCH', `${path(ref)}/findings/${id}`, patch);
  }
  updateChunk(ref: PrRef, id: string, reviewed: boolean) {
    return this.request<ReviewRecord>('PATCH', `${path(ref)}/chunks/${id}`, { reviewed });
  }
  addComment(ref: PrRef, c: Omit<OwnComment, 'id'>) { return this.request<ReviewRecord>('POST', `${path(ref)}/comments`, c); }
  updateComment(ref: PrRef, id: string, patch: { body?: string; tags?: string[] }) { return this.request<ReviewRecord>('PATCH', `/comments/${id}`, patch); }
  removeComment(ref: PrRef, id: string) { return this.request<ReviewRecord>('DELETE', `${path(ref)}/comments/${id}`); }
  publish(ref: PrRef, body: { event: ReviewEvent; body: string; include: string[] }) {
    return this.request<ReviewRecord>('POST', `${path(ref)}/publish`, body);
  }

  listJiraProjects() {
    return this.request<{ projects: { key: string; name: string }[]; error: string | null }>('GET', '/api/jira/projects');
  }
  async saveJiraProjects(keys: string[]) {
    const res = await this.request<{ jiraProjects: string[] }>('PUT', '/api/config/jira-projects', { keys });
    this.jiraProjects.set(res.jiraProjects);
  }

  async saveAutoReview(enabled: boolean) {
    const res = await this.request<{ autoReview: boolean }>('PUT', '/api/config/auto-review', { enabled });
    this.autoReview.set(res.autoReview);
  }

  async saveHiddenSystems(systems: string[]) {
    const res = await this.request<{ hiddenSystems: string[] }>('PUT', '/api/config/hidden-systems', { systems });
    this.hiddenSystems.set(res.hiddenSystems);
  }

  /** Ask once, from a click, so the browser allows it. */
  enableNotifications() {
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
  }

  private async request<T>(method: string, url: string, body?: unknown): Promise<T> {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error ?? res.statusText);
    }
    return res.json() as Promise<T>;
  }

  private listen() {
    const es = new EventSource('/api/events');
    es.addEventListener('summary', (e) => this.upsert(JSON.parse((e as MessageEvent).data), true));
  }

  private upsert(s: ReviewSummary, live: boolean) {
    const key = keyOf(s);
    const before = this.lastStatus.get(key);
    this.lastStatus.set(key, s.status);
    this.summaries.update((all) => ({ ...all, [key]: s }));
    const finished = (s.status === 'completed' || s.status === 'failed') && before && before !== s.status;
    if (live && finished && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      const text = s.status === 'failed' ? 'Review failed' : `${s.findings} findings, ${s.high} high`;
      new Notification(`${s.repo} #${s.number} is ready`, { body: text });
    }
  }
}
