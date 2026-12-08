# Mímir

*Named after the wise head Odin consults: a reviewer you ask for advice, not one that decides.*

Local web app for AI-assisted review of the GitHub pull requests assigned to you.
Copilot reviews in the background, you triage the findings, and nothing reaches GitHub until you press Publish.

## Prerequisites

- Node.js 22.12 or later, and pnpm (`npm i -g pnpm` or `corepack enable`)
- `gh` signed in: `gh auth login`
- `acli` signed in to Jira: `acli jira auth login`
- A GitHub Copilot subscription. The Copilot runtime ships with the npm package. It uses your existing
  Copilot CLI login or your `gh` login, so no separate install is needed.

## Run

```bash
pnpm install
pnpm start          # builds the UI, starts the server and opens your browser
```

For development, with hot reload (UI on http://localhost:4200):

```bash
pnpm dev            # then open http://localhost:4200
```

Try the UI without any logins (fake PRs, fake Copilot, nothing is posted):

```bash
pnpm dev:demo       # or: pnpm start:demo
```

## Configuration

Created on first run at `~/.mimir/config.json` (Windows: `%USERPROFILE%\.mimir\config.json`):

| Key | Default | Meaning |
|---|---|---|
| `jiraProjects` | `[]` | Jira project keys, e.g. `["TKFLYT"]` (matches `TKFLYT-499`). Pick them under **Settings** in the app. Searched in PR description, then title, then branch. |
| `jiraProjectListCommand` | `acli jira project list --json` | Lists projects for the picker in Settings. If it fails you can still type the key. |
| `jiraViewCommand` | `acli jira workitem view {key} --json` | Command that prints a Jira item. Change it if your acli version differs. |
| `hiddenSystems` | `[]` | Repo-name prefixes to hide, e.g. `["convey"]` hides `convey` and every `convey-*` repo. Also editable under **Settings**. |
| `tags` | security, bug, performance, ux, tests, readability, docs, scope, description-mismatch | Allowed tags. Every comment needs at least one. |
| `maxParallelReviews` | `3` | Reviews running at once. |
| `model`, `reasoningEffort` | `null` | Last choice in the start dialog; the dialog defaults to it. |
| `focus` | `[]` | Extra checklists from `prompts/focus/<name>.md` added to every review, e.g. `["security"]`. |
| `useRepoInstructions` | `true` | Include the repo's `.github/copilot-instructions.md`. |
| `port` | `4317` | Local port (127.0.0.1 only). |
| `ignoreFiles` | lock files, migrations, … | Globs left out of the analysis. |
| `maxDiffChars` | `200000` | Diff budget sent to the model; larger PRs list the left-out files. |

Review state lives in `~/.mimir/reviews/*.json`, one file per PR. Delete a file to forget that review.

## Tuning the reviewer

Starting a review opens a dialog where you pick the Copilot model (and reasoning effort, if the model has it).
The list comes from your Copilot plan and shows each model's premium-request multiplier.

The instructions are Markdown files in `~/.mimir/prompts/`, created on first run and never overwritten:

| File | Used |
|---|---|
| `reviewer.md` | Always: role, what to report, severity rules, comment style and language |
| `tags.md` | Always: what each tag means |
| `focus/<name>.md` | When listed in `focus` in config.json |
| `systems/<system>.md` | For repos named `<system>` or `<system>-*`, e.g. `systems/mmm.md` for `mmm-nettleie-inn` |
| repo's `.github/copilot-instructions.md` | When `useRepoInstructions` is true and the file exists |

They are read at the start of every review, so edits apply to the next review without a restart.
On a review page, **Show prompt** opens the exact text that was sent to the model.

## How it works

```
server/src/core/   review engine, no HTTP code (ready for an Electron shell later)
  github.ts        Octokit with the token from `gh auth token`
  jira.ts          key finder from config + acli
  agent.ts         Copilot SDK session with no tools; structured output via a Zod schema
  prompts.ts       editable instruction files in ~/.mimir/prompts
  reviews.ts       queue (parallel limit), state, triage, publish
  store.ts         JSON files
server/src/http.ts Hono: REST + server-sent events, localhost-only security
web/               Angular: inbox, review (findings + Jira), publish
```

- **Parallel reviews:** select several PRs and press *Review selected*. Progress streams live.
  A finished review is marked *Ready for you* (red dot, count in the nav and the tab title) until you open it.
  You also get a desktop notification when the tab is in the background.
- **Line numbers:** the diff sent to Copilot has new-file line numbers, and every finding is checked against
  the diff. Findings GitHub can't place on a line go into the review summary under "Other notes".
- **Publishing:** one GitHub review with all the inline comments, posted in a single call.
  Each comment ends with colour-coded [shields.io](https://shields.io) badges for its tags (same tag, same colour).
- **Security:** listens on 127.0.0.1 only, rejects other Host headers (DNS rebinding), and every write must
  carry the app's own Origin, so other websites can't publish reviews through it.

## Changes tab

Copilot groups the diff hunks into chunks of related changes (by intent, not by file) in the same pass as the review.
The grouping is validated: unknown hunk ids are dropped, a hunk is never shown twice, and anything left ungrouped
gets a chunk per file. Files the model didn't see (ignored or over budget) are listed under "Not analysed".
Findings appear on their lines, and **Show in diff** on a finding jumps there. Mark chunks as reviewed as you go.

## Not yet built

Mermaid flow tab, "Reviewed" page, editing your own comments after adding them.
