import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import { HttpError, type ReviewService, type ReviewSummary } from './core/reviews.js';
import type { PrRef, ReviewEvent } from './core/types.js';

export interface HttpOptions {
  allowedHosts: string[];
  webDist: string | null;
}

/**
 * Thin HTTP layer over ReviewService. Everything here is translation; logic lives in core/.
 * Security: the server listens on 127.0.0.1 only, accepts only our own Host header (blocks
 * DNS rebinding), and every write must carry our own Origin. Browsers always send Origin on
 * POST/PUT/PATCH/DELETE, so other websites get a 403 and so do requests without one.
 */
export function createApp(service: ReviewService, opts: HttpOptions): Hono {
  const app = new Hono();

  app.use('*', async (c, next) => {
    const host = c.req.header('host') ?? '';
    if (!opts.allowedHosts.includes(host)) return c.text('Forbidden host', 403);
    await next();
  });

  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin') ?? '';
      if (!opts.allowedHosts.some((h) => origin === `http://${h}`)) return c.json({ error: 'Writes must come from the app itself' }, 403);
    }
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: err.message }, 500);
  });

  const ref = (c: Context): PrRef => ({
    owner: c.req.param('owner')!,
    repo: c.req.param('repo')!,
    number: Number(c.req.param('number')),
  });

  app.get('/api/config', (c) =>
    c.json({ tags: service.config.tags, jiraProjects: service.config.jiraProjects, hiddenSystems: service.config.hiddenSystems, autoReview: service.config.autoReview }),
  );
  app.put('/api/config/auto-review', async (c) => {
    const { enabled } = await c.req.json<{ enabled: boolean }>();
    return c.json({ autoReview: service.setAutoReview(enabled === true) });
  });
  app.put('/api/config/hidden-systems', async (c) => {
    const { systems } = await c.req.json<{ systems: string[] }>();
    return c.json({ hiddenSystems: service.setHiddenSystems(Array.isArray(systems) ? systems : []) });
  });
  app.put('/api/config/jira-projects', async (c) => {
    const { keys } = await c.req.json<{ keys: string[] }>();
    return c.json({ jiraProjects: service.setJiraProjects(Array.isArray(keys) ? keys : []) });
  });
  app.get('/api/jira/projects', async (c) => {
    try {
      return c.json({ projects: await service.listJiraProjects(), error: null });
    } catch (err) {
      // Picker is a convenience; typing a key still works when acli can't list projects.
      return c.json({ projects: [], error: (err as Error).message });
    }
  });

  app.get('/api/inbox', async (c) => c.json(await service.inbox()));
  app.get('/api/reviewed', async (c) => c.json(await service.reviewed()));

  app.get('/api/models', async (c) => {
    try {
      const models = await service.listModels();
      return c.json({ models, last: { model: service.config.model, reasoningEffort: service.config.reasoningEffort }, error: null });
    } catch (err) {
      // The dialog falls back to "Copilot's default" when models can't be listed.
      return c.json({ models: [], last: { model: service.config.model, reasoningEffort: service.config.reasoningEffort }, error: (err as Error).message });
    }
  });

  app.post('/api/reviews', async (c) => {
    const body = await c.req.json<{
      prs: { owner: string; repo: string; number: number; title?: string; url?: string; headSha?: string }[];
      model: string | null;
      reasoningEffort: string | null;
    }>();
    const model = body.model || null;
    const effort = body.reasoningEffort || null;
    service.rememberModel(model, effort);
    return c.json(body.prs.map((p) => service.enqueue({ owner: p.owner, repo: p.repo, number: p.number }, p.title, p.url, p.headSha, model, effort)));
  });

  const base = '/api/reviews/:owner/:repo/:number';
  app.get(base, (c) => c.json(service.get(ref(c))));
  app.get(`${base}/prompt`, (c) => c.text(service.prompt(ref(c))));
  app.post(`${base}/seen`, (c) => c.json(service.markSeen(ref(c))));
  app.patch(`${base}/findings/:id`, async (c) => c.json(service.updateFinding(ref(c), c.req.param('id'), await c.req.json())));
  app.patch(`${base}/chunks/:id`, async (c) => c.json(service.updateChunk(ref(c), c.req.param('id'), await c.req.json())));
  app.post(`${base}/comments`, async (c) => c.json(service.addComment(ref(c), await c.req.json())));
  app.patch(`${base}/comments/:id`, async (c) => c.json(service.updateComment(ref(c), c.req.param('id'), await c.req.json())));
  app.delete(`${base}/comments/:id`, (c) => c.json(service.removeComment(ref(c), c.req.param('id'))));
  app.post(`${base}/publish`, async (c) => {
    const body = await c.req.json<{ event: ReviewEvent; body: string; include: string[] }>();
    return c.json(await service.publish(ref(c), body));
  });

  /** Live status for all reviews. */
  app.get('/api/events', (c) =>
    streamSSE(c, async (stream) => {
      const onSummary = (s: ReviewSummary) => void stream.writeSSE({ event: 'summary', data: JSON.stringify(s) });
      service.events.on('summary', onSummary);
      const ping = setInterval(() => void stream.writeSSE({ event: 'ping', data: '' }), 25_000);
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      clearInterval(ping);
      service.events.off('summary', onSummary);
    }),
  );

  if (opts.webDist && existsSync(opts.webDist)) {
    const root = opts.webDist;
    app.use('/*', serveStatic({ root }));
    const index = readFileSync(join(root, 'index.html'), 'utf8');
    app.get('*', (c) => c.html(index)); // Angular routes
  }

  return app;
}
