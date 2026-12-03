import { join } from 'node:path';
import { serve } from '@hono/node-server';
import open from 'open';
import { analyse, listModels, stopAgent } from './core/agent.js';
import { ensurePromptFiles, PROMPTS_DIR } from './core/prompts.js';
import { configPath, loadConfig } from './core/config.js';
import { demoServices } from './core/demo.js';
import { getPrDetails, getRepoInstructions, listMyPrs, listReviewedPrs, publishReview } from './core/github.js';
import { fetchJiraIssue, listJiraProjects } from './core/jira.js';
import { ReviewService, type Services } from './core/reviews.js';
import { createApp } from './http.js';

const args = process.argv.slice(2);
const dev = args.includes('--dev');
const demo = args.includes('--demo') || process.env.MIMIR_DEMO === '1';
const config = loadConfig();
ensurePromptFiles();

const realServices: Services = {
  listMyPrs,
  listReviewedPrs,
  getPrDetails,
  fetchJira: (key) => fetchJiraIssue(key, config.jiraViewCommand),
  listJiraProjects: () => listJiraProjects(config.jiraProjectListCommand),
  listModels,
  getRepoInstructions,
  analyse: (input) => analyse(input, config),
  publishReview,
};

const service = new ReviewService(demo ? demoServices : realServices, config);

const port = config.port;
const uiPort = dev ? 4200 : port;
const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
if (dev) allowedHosts.push('127.0.0.1:4200', 'localhost:4200');

const app = createApp(service, {
  allowedHosts,
  webDist: dev ? null : join(import.meta.dirname, '../../web/dist/web/browser'),
});

serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () => {
  const url = `http://localhost:${uiPort}`;
  console.log(`\nMímir${demo ? ' (DEMO MODE: fake data, nothing is posted)' : ''}`);
  console.log(`Config: ${configPath}`);
  console.log(`Prompts: ${PROMPTS_DIR}`);
  console.log(`Open:   ${url}\n`);
  if (!dev) open(url).then((cp) => cp.on('error', () => {})).catch(() => {}); // best effort
});

const shutdown = async () => {
  await stopAgent().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
