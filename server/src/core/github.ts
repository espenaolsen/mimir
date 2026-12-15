import { Octokit } from '@octokit/rest';
import { run } from './exec.js';
import type { ChangedFile, InboxPr, PrDetails, PrRef, ReviewEvent, ReviewedPr } from './types.js';

let client: Octokit | null = null;

/** Octokit authenticated with the token from `gh auth token` (your existing gh login). */
async function gh(): Promise<Octokit> {
  if (client) return client;
  const token = (await run('gh', ['auth', 'token'])).trim();
  if (!token) throw new Error('`gh auth token` returned nothing. Run `gh auth login` first.');
  client = new Octokit({ auth: token, userAgent: 'mimir' });
  return client;
}

function parseRepoUrl(repositoryUrl: string): { owner: string; repo: string } {
  // https://api.github.com/repos/{owner}/{repo}
  const parts = repositoryUrl.split('/');
  return { owner: parts[parts.length - 2], repo: parts[parts.length - 1] };
}

/** Open PRs where you are a requested reviewer, an assignee or the author. */
export async function listMyPrs(
  findJiraKey: (texts: string[]) => string | null,
  isHidden: (repo: string) => boolean,
): Promise<{ prs: InboxPr[]; hidden: number }> {
  const octokit = await gh();
  const queries = [
    { q: 'is:open is:pr archived:false review-requested:@me', reason: 'review-requested' as const },
    { q: 'is:open is:pr archived:false assignee:@me', reason: 'assigned' as const },
    { q: 'is:open is:pr archived:false author:@me', reason: 'authored' as const },
  ];
  const found = new Map<string, { ref: PrRef; reasons: Set<InboxPr['reasons'][number]>; body: string }>();
  for (const { q, reason } of queries) {
    const res = await octokit.rest.search.issuesAndPullRequests({ q, per_page: 100, sort: 'updated' });
    for (const item of res.data.items) {
      const { owner, repo } = parseRepoUrl(item.repository_url);
      const key = `${owner}/${repo}#${item.number}`;
      const entry = found.get(key) ?? { ref: { owner, repo, number: item.number }, reasons: new Set(), body: item.body ?? '' };
      entry.reasons.add(reason);
      found.set(key, entry);
    }
  }

  // Drop hidden systems before fetching details, so they cost no API calls.
  const visible = [...found.values()].filter((e) => !isHidden(e.ref.repo));
  const hidden = found.size - visible.length;

  // The search API has no size/head info, so fetch each PR (a handful, in parallel).
  const prs = (
    await Promise.all(
      visible.map(async ({ ref, reasons, body }) => {
        const { data: pr } = await octokit.rest.pulls.get({ owner: ref.owner, repo: ref.repo, pull_number: ref.number });
        if (isRenovate(pr.head.ref, pr.user?.login)) return null;
        return {
          ...ref,
          title: pr.title,
          author: pr.user?.login ?? 'unknown',
          url: pr.html_url,
          draft: pr.draft ?? false,
          createdAt: pr.created_at,
          updatedAt: pr.updated_at,
          headSha: pr.head.sha,
          additions: pr.additions,
          deletions: pr.deletions,
          changedFiles: pr.changed_files,
          jiraKey: findJiraKey([body, pr.title, pr.head.ref]),
          reasons: [...reasons],
        } satisfies InboxPr;
      }),
    )
  ).filter((p) => p !== null);
  return { prs: prs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), hidden };
}

/** Renovate PRs (branch renovate/*, or authored by the bot) are never worth reviewing here. */
function isRenovate(headRef: string, author?: string): boolean {
  return headRef.startsWith('renovate/') || author?.toLowerCase().startsWith('renovate') === true;
}

/** PRs (open, closed and merged) where you have submitted a review, most recently updated first. */
export async function listReviewedPrs(isHidden: (repo: string) => boolean): Promise<ReviewedPr[]> {
  const octokit = await gh();
  const res = await octokit.rest.search.issuesAndPullRequests({
    q: 'is:pr reviewed-by:@me -author:@me archived:false',
    per_page: 100,
    sort: 'updated',
  });
  return res.data.items
    .map((item): ReviewedPr => {
      const { owner, repo } = parseRepoUrl(item.repository_url);
      return {
        owner,
        repo,
        number: item.number,
        title: item.title,
        author: item.user?.login ?? 'unknown',
        url: item.html_url,
        state: item.pull_request?.merged_at ? 'merged' : item.state === 'open' ? 'open' : 'closed',
        updatedAt: item.updated_at,
      };
    })
    .filter((p) => !isHidden(p.repo) && !isRenovate('', p.author));
}

export async function getPrDetails(ref: PrRef): Promise<PrDetails> {
  const octokit = await gh();
  const { data: pr } = await octokit.rest.pulls.get({ owner: ref.owner, repo: ref.repo, pull_number: ref.number });
  const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
    owner: ref.owner,
    repo: ref.repo,
    pull_number: ref.number,
    per_page: 100,
  });
  return {
    ...ref,
    title: pr.title,
    body: pr.body ?? '',
    author: pr.user?.login ?? 'unknown',
    url: pr.html_url,
    headSha: pr.head.sha,
    headRef: pr.head.ref,
    baseRef: pr.base.ref,
    files: files.map(
      (f): ChangedFile => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch ?? null }),
    ),
  };
}

export interface InlineComment {
  path: string;
  line: number;
  body: string;
}

/** Posts one review with all inline comments in a single call. */
export async function publishReview(
  ref: PrRef,
  commitId: string,
  event: ReviewEvent,
  body: string,
  comments: InlineComment[],
): Promise<string> {
  const octokit = await gh();
  const { data } = await octokit.rest.pulls.createReview({
    owner: ref.owner,
    repo: ref.repo,
    pull_number: ref.number,
    commit_id: commitId,
    event,
    body,
    comments: comments.map((c) => ({ path: c.path, line: c.line, side: 'RIGHT' as const, body: c.body })),
  });
  return data.html_url;
}

/** The repo's .github/copilot-instructions.md at the PR head, or null. */
export async function getRepoInstructions(ref: PrRef, sha: string): Promise<string | null> {
  const octokit = await gh();
  try {
    const { data } = await octokit.rest.repos.getContent({ owner: ref.owner, repo: ref.repo, path: '.github/copilot-instructions.md', ref: sha });
    if (Array.isArray(data) || data.type !== 'file' || !('content' in data)) return null;
    return Buffer.from(data.content, 'base64').toString('utf8').slice(0, 20_000);
  } catch (err) {
    if ((err as { status?: number }).status === 404) return null;
    throw err;
  }
}
