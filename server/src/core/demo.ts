// Demo mode (`pnpm dev --demo` / MIMIR_DEMO=1): fake GitHub, Jira and Copilot,
// so the UI can be tried without any logins and nothing is ever posted.
import type { Services } from './reviews.js';
import type { InboxPr, PrDetails, ReviewedPr } from './types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PATCH = `@@ -1,6 +1,7 @@
 using System.Net;
+using System.Net.Http.Headers;
 using Microsoft.Extensions.Logging;
 using Microsoft.Extensions.Options;
-using ElhubExchange.Common;
+using ElhubExchange.Common.Http;
 
 namespace ElhubExchange.Settlement;
@@ -72,9 +73,22 @@ public sealed class SettlementClient : ISettlementClient
     public async Task<SubmitResult> SubmitAsync(SettlementBatch batch, CancellationToken ct)
     {
         using var request = BuildRequest(batch);
-        var response = await _http.SendAsync(request, ct);
-        response.EnsureSuccessStatusCode();
-        return await ReadResultAsync(response, ct);
+        for (var attempt = 1; ; attempt++)
+        {
+            var response = await _http.SendAsync(request, ct);
+            if (response.StatusCode != HttpStatusCode.TooManyRequests
+                || attempt >= _options.MaxRetries)
+            {
+                response.EnsureSuccessStatusCode();
+                return await ReadResultAsync(response, ct);
+            }
+
+            var delay = TimeSpan.FromSeconds(Math.Pow(2, attempt));
+            _logger.LogWarning("Elhub returned 429, retry {Attempt} in {Delay}", attempt, delay);
+            await Task.Delay(delay, ct);
+        }
     }`;

const OPTIONS_PATCH = `@@ -1,6 +1,9 @@
 public sealed class SettlementOptions
 {
     public required Uri BaseAddress { get; init; }
+
+    [Range(1, 10)]
+    public int MaxRetries { get; init; } = 3;
 }`;

const TEST_PATCH = `@@ -40,6 +40,24 @@ public class SettlementClientTests
         Assert.Equal(SubmitStatus.Accepted, result.Status);
     }
+
+    [Fact]
+    public async Task Retries_once_then_succeeds()
+    {
+        var handler = new FakeHandler(HttpStatusCode.TooManyRequests, HttpStatusCode.OK);
+        var client = CreateClient(handler, maxRetries: 3);
+
+        var result = await client.SubmitAsync(Batch(), CancellationToken.None);
+
+        Assert.Equal(SubmitStatus.Accepted, result.Status);
+        Assert.Equal(2, handler.Calls);
+    }
 }`;

const LOCK_PATCH = `@@ -10,7 +10,7 @@
       "Microsoft.Extensions.Http": {
         "type": "Direct",
-        "requested": "[9.0.0, )",
-        "resolved": "9.0.0",
+        "requested": "[10.0.0, )",
+        "resolved": "10.0.0",
         "contentHash": "abc"
       },`;

const PRS: InboxPr[] = [
  { owner: 'demo', repo: 'elhub-exchange', number: 412, title: 'Retry Elhub settlement submissions on HTTP 429', author: 'kari-n', url: 'https://github.com/demo/elhub-exchange/pull/412', draft: false, createdAt: new Date(Date.now() - 2 * 3600e3).toISOString(), updatedAt: new Date(Date.now() - 2 * 3600e3).toISOString(), headSha: 'a1b2c3d', additions: 184, deletions: 42, changedFiles: 7, jiraKey: 'TKFLYT-499', reasons: ['review-requested'] },
  { owner: 'demo', repo: 'mmm-api', number: 388, title: 'Cache metering point lookups', author: 'jonas-h', url: 'https://github.com/demo/mmm-api/pull/388', draft: false, createdAt: new Date(Date.now() - 5 * 3600e3).toISOString(), updatedAt: new Date(Date.now() - 5 * 3600e3).toISOString(), headSha: 'e4f5a6b', additions: 312, deletions: 88, changedFiles: 12, jiraKey: 'TKFLYT-512', reasons: ['review-requested', 'assigned'] },
  { owner: 'demo', repo: 'convey-gateway', number: 77, title: 'Update gateway routes', author: 'ola-b', url: 'https://github.com/demo/convey-gateway/pull/77', draft: false, createdAt: new Date(Date.now() - 30 * 3600e3).toISOString(), updatedAt: new Date(Date.now() - 30 * 3600e3).toISOString(), headSha: 'f0e1d2c', additions: 20, deletions: 6, changedFiles: 2, jiraKey: null, reasons: ['review-requested'] },
  { owner: 'demo', repo: 'elhub-exchange', number: 409, title: 'Bump Azure.Identity to 1.14.0', author: 'dependabot', url: 'https://github.com/demo/elhub-exchange/pull/409', draft: false, createdAt: new Date(Date.now() - 26 * 3600e3).toISOString(), updatedAt: new Date(Date.now() - 26 * 3600e3).toISOString(), headSha: 'c7d8e9f', additions: 4, deletions: 4, changedFiles: 1, jiraKey: null, reasons: ['assigned'] },
  { owner: 'demo', repo: 'mmm-api', number: 401, title: 'Add health endpoint for metering lookups', author: 'me', url: 'https://github.com/demo/mmm-api/pull/401', draft: false, createdAt: new Date(Date.now() - 8 * 3600e3).toISOString(), updatedAt: new Date(Date.now() - 8 * 3600e3).toISOString(), headSha: 'b1c2d3e', additions: 45, deletions: 3, changedFiles: 3, jiraKey: 'TKFLYT-520', reasons: ['authored'] },
];

const REVIEWED: ReviewedPr[] = [
  { owner: 'demo', repo: 'elhub-exchange', number: 398, title: 'Add idempotency key to settlement batches', author: 'kari-n', url: 'https://github.com/demo/elhub-exchange/pull/398', state: 'merged', updatedAt: new Date(Date.now() - 3 * 86400e3).toISOString() },
  { owner: 'demo', repo: 'mmm-api', number: 371, title: 'Try a read-through cache for tariffs', author: 'jonas-h', url: 'https://github.com/demo/mmm-api/pull/371', state: 'closed', updatedAt: new Date(Date.now() - 9 * 86400e3).toISOString() },
  { owner: 'demo', repo: 'elhub-exchange', number: 412, title: 'Retry Elhub settlement submissions on HTTP 429', author: 'kari-n', url: 'https://github.com/demo/elhub-exchange/pull/412', state: 'open', updatedAt: new Date(Date.now() - 4 * 3600e3).toISOString() },
  { owner: 'demo', repo: 'convey-gateway', number: 61, title: 'Rename gateway health endpoint', author: 'ola-b', url: 'https://github.com/demo/convey-gateway/pull/61', state: 'merged', updatedAt: new Date(Date.now() - 12 * 86400e3).toISOString() },
];

export const demoServices: Services = {
  async listReviewedPrs(isHidden) {
    await sleep(300);
    return REVIEWED.filter((p) => !isHidden(p.repo));
  },
  async listMyPrs(findJiraKey, isHidden) {
    await sleep(300);
    const visible = PRS.filter((p) => !isHidden(p.repo));
    return {
      prs: visible.map((p) => ({ ...p, jiraKey: findJiraKey([`Fixes ${p.jiraKey ?? ''}`, p.title]) })),
      hidden: PRS.length - visible.length,
    };
  },
  async getPrDetails(ref) {
    await sleep(500);
    const p = PRS.find((x) => x.repo === ref.repo && x.number === ref.number) ?? PRS[0];
    return {
      ...ref,
      title: p.title,
      body: `Retries settlement submissions when Elhub answers 429.\n\n- Respects the Retry-After header\n- Max retries configurable\n\nFixes ${PRS.find((x) => x.number === p.number)?.jiraKey ?? 'nothing'}`,
      author: p.author,
      url: p.url,
      headSha: p.headSha,
      headRef: 'feature/settlement-retry',
      baseRef: 'main',
      files: [
        { path: 'src/ElhubExchange/Settlement/SettlementClient.cs', status: 'modified', additions: 16, deletions: 4, patch: PATCH },
        { path: 'src/ElhubExchange/Settlement/SettlementOptions.cs', status: 'modified', additions: 3, deletions: 0, patch: OPTIONS_PATCH },
        { path: 'tests/ElhubExchange.Tests/SettlementClientTests.cs', status: 'modified', additions: 12, deletions: 0, patch: TEST_PATCH },
        { path: 'src/ElhubExchange/packages.lock.json', status: 'modified', additions: 2, deletions: 2, patch: LOCK_PATCH },
      ],
    } satisfies PrDetails;
  },
  async fetchJira(key) {
    await sleep(400);
    return { key, summary: 'Settlement submission fails when Elhub rate-limits', status: 'In Progress', type: 'Story', description: 'AC1: 429 is retried\nAC2: Retry-After is respected\nAC3: Alert when retries are exhausted', raw: '{}' };
  },
  async listJiraProjects() {
    await sleep(300);
    return [
      { key: 'MMM', name: 'Målerverdier' },
      { key: 'PLAT', name: 'Platform' },
      { key: 'TKFLYT', name: 'Teknisk flyt' },
    ];
  },
  async listModels() {
    await sleep(200);
    return [
      { id: 'demo-fast', name: 'Demo Fast', multiplier: 0.33, contextWindow: 128000, reasoningEfforts: [], defaultReasoningEffort: null },
      { id: 'demo-balanced', name: 'Demo Balanced', multiplier: 1, contextWindow: 200000, reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium' },
      { id: 'demo-deep', name: 'Demo Deep', multiplier: 3, contextWindow: 400000, reasoningEfforts: ['medium', 'high', 'xhigh'], defaultReasoningEffort: 'high' },
    ];
  },
  async getRepoInstructions() {
    return null;
  },
  async analyse(input) {
    await sleep(4000 + Math.random() * 4000);
    if (input.pr.number === 409) {
      // Simulates a too-small model that hands back next to nothing, to try the "incomplete review" banner.
      const usage = { inputTokens: 21000, outputTokens: 163, totalTokens: 21163, calls: 1, models: [input.model ?? 'demo-fast'] };
      return { usage, analysis: { summary: 'The review could not be completed in this response.', descriptionClaims: [], acceptanceCriteria: [], findings: [], chunks: [], flow: null } };
    }
    const inputTokens = 18000 + Math.floor(Math.random() * 6000);
    const outputTokens = 2500 + Math.floor(Math.random() * 1500);
    const usage = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, calls: 1, models: [input.model ?? 'demo-balanced'] };
    return { usage, analysis: {
      summary: 'Adds a retry loop for 429 responses. The approach is right, but the request message is reused across attempts, which throws on the first retry.',
      descriptionClaims: [
        { claim: 'Retries submissions that get 429', status: 'implemented', evidence: 'SettlementClient.cs:75-88' },
        { claim: 'Respects the Retry-After header', status: 'missing', evidence: 'Fixed 2^attempt backoff', suggestedComment: 'The description says Retry-After is respected, but the delay is always 2^attempt seconds. Could we read response.Headers.RetryAfter and fall back to the backoff only when it is missing?' },
        { claim: 'Max retries configurable', status: 'implemented', evidence: '_options.MaxRetries', suggestedComment: null },
      ],
      acceptanceCriteria: [
        { criterion: '429 is retried', status: 'covered', evidence: 'Retry loop', suggestedComment: null },
        { criterion: 'Retry-After is respected', status: 'not_covered', evidence: 'Header never read', suggestedComment: null },
        { criterion: 'Alert when retries are exhausted', status: 'partial', evidence: 'Only a log line per attempt', suggestedComment: 'AC3 asks for an alert when retries are exhausted, but only a warning is logged per attempt. Is the alert planned for a follow-up PR?' },
      ],
      findings: [
        { title: 'The same HttpRequestMessage is sent on every retry', severity: 'high', tags: ['bug'], path: 'src/ElhubExchange/Settlement/SettlementClient.cs', line: 78, suggestedComment: 'The same HttpRequestMessage is reused on every attempt, and HttpClient refuses to send a request message twice. The first retry therefore throws InvalidOperationException ("The request message was already sent") instead of retrying. Could you build the request inside the loop (or clone it per attempt)?' },
        { title: 'No test for exhausting all retries', severity: 'medium', tags: ['tests'], path: 'tests/ElhubExchange.Tests/SettlementClientTests.cs', line: 52, suggestedComment: 'Only the happy path (one 429, then success) is tested, so nothing verifies what happens when every attempt returns 429. Could you add a test where all attempts fail and assert that SubmitAsync throws after MaxRetries?' },
      ],
      chunks: [
        { title: 'Retry loop in SubmitAsync', why: 'The core behaviour change: retry the Elhub call when it answers 429.', kind: 'behaviour', hunkIds: ['h2'] },
        { title: 'Configurable retry count', why: 'MaxRetries option used by the retry loop.', kind: 'config', hunkIds: ['h3'] },
        { title: 'Tests for 429 handling', why: 'Covers the new retry behaviour.', kind: 'tests', hunkIds: ['h4'] },
        { title: 'Usings', why: 'Import changes only, no behaviour change.', kind: 'mechanical', hunkIds: ['h1'] },
      ],
      flow: {
        caption: 'SubmitAsync used to fail on the first error response. It now loops: a 429 is retried with exponential backoff until MaxRetries is reached.',
        before: `flowchart TD
  A["SubmitAsync(batch)"] --> B["Build request"]
  B --> C["Send request to Elhub"]
  C --> D["EnsureSuccessStatusCode"]
  D -->|"error status"| E["Throw HttpRequestException"]
  D -->|"success"| F["Read and return result"]`,
        after: `flowchart TD
  A["SubmitAsync(batch)"] --> B["Build request"]
  B --> C["Send request to Elhub"]
  C --> D{"Status 429 and attempts left?"}
  D -->|"yes"| G["Log warning"]
  G --> H["Wait 2^attempt seconds"]
  H --> C
  D -->|"no"| I["EnsureSuccessStatusCode"]
  I -->|"error status"| E["Throw HttpRequestException"]
  I -->|"success"| F["Read and return result"]`,
      },
    } };
  },
  async publishReview(ref) {
    await sleep(600);
    return `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}#demo-review`;
  },
};
