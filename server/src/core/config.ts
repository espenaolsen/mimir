import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface AppConfig {
  /** Jira project keys to look for, e.g. ["TKFLYT"] matches TKFLYT-499. Chosen in Settings. */
  jiraProjects: string[];
  /** Command used to fetch a Jira work item as JSON. "{key}" is replaced. */
  jiraViewCommand: string[];
  /** Command that lists Jira projects as JSON, for the picker in Settings. */
  jiraProjectListCommand: string[];
  /** Systems to hide: "convey" hides every repo named convey or convey-*. */
  hiddenSystems: string[];
  /** Tags the agent may put on findings. Every comment gets at least one. */
  tags: string[];
  /** How many reviews may run at the same time. */
  maxParallelReviews: number;
  /** Last model chosen in the start dialog (null = Copilot's default). */
  model: string | null;
  /** Last reasoning effort chosen, for models that support it (null = the model's default). */
  reasoningEffort: string | null;
  /** Extra checklists from prompts/focus/<name>.md added to every review, e.g. ["security"]. */
  focus: string[];
  /** Include the repo's .github/copilot-instructions.md in the instructions. */
  useRepoInstructions: boolean;
  /** Review every new PR automatically (checked every 10 minutes) and post the result to GitHub. */
  autoReview: boolean;
  /** PRs created before this are not auto-reviewed. Set when the switch is turned on. */
  autoReviewSince: string | null;
  /** Port for the local server. */
  port: number;
  /** Files whose diffs are left out of the analysis (simple glob: * and **). */
  ignoreFiles: string[];
  /** Upper bound on diff characters sent to the model. */
  maxDiffChars: number;
}

export const DATA_DIR = process.env.MIMIR_HOME ?? join(homedir(), '.mimir');

// The app used to be called "pr-review": move its data folder over once, so config and reviews are kept.
const LEGACY_DIR = join(homedir(), '.pr-review');
if (!process.env.MIMIR_HOME && !existsSync(DATA_DIR) && existsSync(LEGACY_DIR)) {
  try {
    renameSync(LEGACY_DIR, DATA_DIR);
    console.log(`Moved ${LEGACY_DIR} to ${DATA_DIR}`);
  } catch (err) {
    console.warn(`Could not move ${LEGACY_DIR} to ${DATA_DIR}: ${(err as Error).message}. Starting with a fresh folder.`);
  }
}
const CONFIG_PATH = join(DATA_DIR, 'config.json');

const DEFAULTS: AppConfig = {
  jiraProjects: [],
  jiraViewCommand: ['acli', 'jira', 'workitem', 'view', '{key}', '--json'],
  jiraProjectListCommand: ['acli', 'jira', 'project', 'list', '--json'],
  hiddenSystems: [],
  tags: ['security', 'bug', 'performance', 'ux', 'tests', 'readability', 'docs', 'scope', 'description-mismatch'],
  maxParallelReviews: 3,
  model: null,
  reasoningEffort: null,
  focus: [],
  useRepoInstructions: true,
  autoReview: false,
  autoReviewSince: null,
  port: 4317,
  ignoreFiles: ['**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock', '**/packages.lock.json', '**/*.min.js', '**/Migrations/**', '**/*.Designer.cs', '**/*.snap'],
  maxDiffChars: 200_000,
};

/** Reads ~/.mimir/config.json, creating it with defaults on first run. */
export function loadConfig(): AppConfig {
  mkdirSync(DATA_DIR, { recursive: true });
  if (!existsSync(CONFIG_PATH)) {
    writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULTS, null, 2));
    return { ...DEFAULTS };
  }
  const user = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as Partial<AppConfig> & { jiraKeyPrefixes?: string[] };
  const config: AppConfig = { ...DEFAULTS, ...user };
  // Older config files used "jiraKeyPrefixes".
  if (!user.jiraProjects && user.jiraKeyPrefixes) config.jiraProjects = user.jiraKeyPrefixes;
  delete (config as { jiraKeyPrefixes?: unknown }).jiraKeyPrefixes;
  if (config.tags.length === 0) throw new Error(`${CONFIG_PATH}: "tags" must not be empty`);
  return config;
}

/** Writes the config back, keeping the file readable for hand edits. */
export function saveConfig(config: AppConfig): void {
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

export const configPath = CONFIG_PATH;
