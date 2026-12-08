# Mímir

Local web app for AI-assisted review of GitHub pull requests assigned to me. Copilot reviews in the background,
I triage findings, and nothing reaches GitHub until I press Publish. Runs on my own machine (Windows, also Mac/Linux).

## Run

```bash
pnpm install
pnpm dev:demo   # fake GitHub/Jira/Copilot, nothing is posted. UI: http://localhost:4200
pnpm dev        # real accounts (gh, acli, Copilot logins)
pnpm start      # build UI, serve everything on http://localhost:4317
pnpm typecheck
```

Data lives in `~/.mimir/` (`MIMIR_HOME` overrides): `config.json`, `prompts/*.md`, `reviews/<owner>__<repo>__<n>.json` + `.prompt.md`.

## Architecture

pnpm workspace, TypeScript everywhere.

- `server/src/core/` is the review engine and must **not** import anything HTTP-specific (keeps an Electron port cheap).
  - `github.ts`: Octokit with the token from `gh auth token`. Inbox = search `review-requested:@me` + `assignee:@me`.
  - `jira.ts`: exact project keys from config (e.g. `TKFLYT` matches `TKFLYT-499`), fetched with `acli` via `execFile` (no shell).
  - `agent.ts`: `@github/copilot-sdk`. One session per review, `availableTools: []` (no shell/file access),
    structured output via a Zod schema passed to `sendAndWait`. Schema must stay strict-mode friendly:
    `z.strictObject`, every field required, `.nullable()` instead of `.optional()`, no min/max constraints.
  - `prompts.ts`: editable instructions in `~/.mimir/prompts` (reviewer.md, tags.md, focus/, systems/<prefix>.md,
    plus the repo's `.github/copilot-instructions.md`). Read fresh on every review. A few rules stay fixed in code.
  - `diff.ts`: hunk parsing. Hunks get ids (`h1…` sent to the model, `x1…` skipped) used for chunking.
  - `reviews.ts`: `ReviewService` — queue with `maxParallelReviews`, state, triage, publish. `Services` interface
    abstracts the outside world; `demo.ts` implements it with fakes. **Keep demo.ts in sync when Services change.**
  - `store.ts`: JSON files, atomic writes (tmp + rename). No database on purpose.
- `server/src/http.ts`: thin Hono layer (REST + SSE `/api/events`). Security: 127.0.0.1 only, Host allow-list,
  every write must carry the app's own `Origin`. No tokens/cookies (removed on purpose).
- `web/`: Angular 22, standalone components, signals, zoneless. Global styles in `src/styles.css`.
  `api.ts` mirrors the server types by hand. Pages: inbox, reviewed (GitHub `reviewed-by:@me` search incl. closed/merged, plus locally published reviews), review (Findings / Changes / Flow / Jira & scope), publish, settings,
  start dialog (model + reasoning effort, remembers last choice).

## Behaviour worth knowing

- One review pass per PR (decided: no separate agents for now). The same pass returns findings, description claims,
  acceptance-criteria coverage, chunks and (nullable) before/after Mermaid flow diagrams. `buildChunks` validates chunks so no
  hunk is lost or shown twice. The Flow tab lazy-loads mermaid, runs `mermaid.parse` first and shows no diagram if it fails.
- Findings are checked against the diff; ones GitHub can't place on a line go into the review summary.
- A finding has a title and ONE comment (`suggestedComment`): what you read and edit in Mímir is exactly what is posted,
  so the model writes it self-contained (problem, why it matters, then the request). There is no separate `explanation`
  any more; it only exists on old stored reviews and is shown there if present.
- Description claims and Jira criteria marked partial/missing/not_covered become findings automatically (`gapFindings` in
  `reviews.ts`, tag `description-mismatch`, no line, so they land in the summary). The model is told not to duplicate them.
- A pass can "succeed" with an almost empty result (small models). `incompleteReason` in `reviews.ts` flags that
  (`ReviewRecord.incomplete`, `ReviewSummary.incomplete`): banner on the review page, "Incomplete" in the inbox and
  Reviewed lists, counted under "Needs attention". In demo mode PR #409 simulates it.
- Every comment needs at least one tag; published comments end with colour-coded shields.io badges per tag (`withTags` in `reviews.ts`).
- "Needs attention" = review completed (or failed) and not opened since. Shown in nav, tab title and notifications.
- `hiddenSystems`: repo-name prefixes hidden from the inbox (`convey` hides `convey` and `convey-*`).
- Windows: `execFile` without shell works for gh.exe/acli.exe; don't add `shell: true`.

## Preferences

- Pragmatic simplicity over clever abstractions. Push back on complexity without clear benefit.
- Test new UI flows in demo mode before calling them done.

## Backlog

1. First run against real Copilot; fix whatever the real responses break (model list, structured-output schema). GitHub and acli (Jira) are verified working.
2. Edit text and tags of my own comments after adding them.
3. Maybe later: Electron shell (start the server in main, load the URL in a BrowserWindow).
