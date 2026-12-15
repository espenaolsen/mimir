// Shapes shared by the core and the HTTP layer. web/src/app/api.ts mirrors the API-facing ones.

export type Severity = 'high' | 'medium' | 'low' | 'info';
export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

export interface InboxPr extends PrRef {
  title: string;
  author: string;
  url: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  headSha: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  jiraKey: string | null;
  reasons: ('review-requested' | 'assigned' | 'authored')[];
}

/** A PR you have reviewed before (from GitHub's reviewed-by search, or a locally published review). */
export interface ReviewedPr extends PrRef {
  title: string;
  author: string;
  url: string;
  /** null when only known from a local review and GitHub didn't list it. */
  state: 'open' | 'closed' | 'merged' | null;
  updatedAt: string;
}

export interface ChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string | null;
}

export interface PrDetails extends PrRef {
  title: string;
  body: string;
  author: string;
  url: string;
  headSha: string;
  headRef: string;
  baseRef: string;
  files: ChangedFile[];
}

export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  type: string;
  description: string;
  /** Raw JSON from acli, trimmed, for the model. */
  raw: string;
}

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx';
  old: number | null;
  new: number | null;
  text: string;
}

export interface Hunk {
  /** "h1", "h2", … in prompt order; "x1", … for hunks not sent to the model. */
  id: string;
  path: string;
  header: string;
  lines: DiffLine[];
}

export type ChunkKind = 'behaviour' | 'tests' | 'config' | 'docs' | 'mechanical' | 'not-analysed';

/** A group of related hunks, reviewed together. */
export interface Chunk {
  id: string;
  title: string;
  why: string;
  kind: ChunkKind;
  hunkIds: string[];
}

export interface Finding {
  id: string;
  title: string;
  severity: Severity;
  tags: string[];
  path: string | null;
  line: number | null;
  /** Only on reviews made before the comment became self-contained; new reviews have just suggestedComment. */
  explanation?: string;
  /** The one comment: what the reviewer reads in Mímir and what is posted on GitHub. */
  suggestedComment: string;
  /** True when path/line is a line GitHub accepts an inline comment on. */
  inline: boolean;
}

export interface Claim {
  claim: string;
  status: 'implemented' | 'partial' | 'missing' | 'unclear';
  evidence: string;
  /** Comment to the author when partial/missing; becomes a finding. Absent in reviews made before this existed. */
  suggestedComment?: string | null;
}

export interface CriterionCoverage {
  criterion: string;
  status: 'covered' | 'partial' | 'not_covered' | 'unclear';
  evidence: string;
  /** Comment to the author when partial/not covered; becomes a finding. Absent in older reviews. */
  suggestedComment?: string | null;
}

/** Before/after control-flow diagrams as Mermaid source. Null in AnalysisResult when the flow doesn't meaningfully change. */
export interface FlowDiagrams {
  caption: string;
  /** Null when the flow is new. */
  before: string | null;
  /** Null when the flow was removed. */
  after: string | null;
}

export interface AnalysisResult {
  summary: string;
  descriptionClaims: Claim[];
  acceptanceCriteria: CriterionCoverage[];
  findings: Finding[];
  hunks: Hunk[];
  chunks: Chunk[];
  /** Missing on reviews made before the Flow tab existed. */
  flow?: FlowDiagrams | null;
}

/** Your decision on a finding. Absent = untriaged. */
export interface FindingState {
  queued?: boolean;
  dismissed?: boolean;
  comment?: string;
  tags?: string[];
}

export interface OwnComment {
  id: string;
  path: string;
  line: number;
  body: string;
  tags: string[];
}

export interface PublishedReview {
  at: string;
  event: ReviewEvent;
  inlineComments: number;
  url: string;
  headSha: string;
}

/** Token usage summed over all model calls of one review, as reported by the Copilot SDK. No money: the SDK reports none. */
export interface ReviewUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Number of model calls. */
  calls: number;
  /** Models the SDK reported actually serving the calls (usually one). */
  models: string[];
}

export interface ReviewRecord extends PrRef {
  title: string;
  url: string;
  headSha: string;
  status: JobStatus;
  step: string | null;
  error: string | null;
  /** Model and reasoning effort chosen when the review was started (null = Copilot's default). */
  model: string | null;
  reasoningEffort: string | null;
  /** Absent on reviews stored before usage tracking, and null when the SDK reported nothing. */
  usage?: ReviewUsage | null;
  /** Why the finished review looks incomplete (model returned next to nothing), or null/absent when it looks fine. */
  incomplete?: string | null;
  /** Started by the auto-review switch: the finished review is posted to GitHub without triage. */
  autoPublish?: boolean;
  queuedAt: string;
  completedAt: string | null;
  /** Last time you opened the completed review. */
  seenAt: string | null;
  pr: PrDetails | null;
  jira: JiraIssue | null;
  jiraError: string | null;
  result: AnalysisResult | null;
  findingState: Record<string, FindingState>;
  /** Chunks you've marked as reviewed. */
  chunkState: Record<string, { reviewed?: boolean }>;
  ownComments: OwnComment[];
  published: PublishedReview[];
}

export const prKey = (r: PrRef) => `${r.owner}/${r.repo}#${r.number}`;
