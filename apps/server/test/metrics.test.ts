import { createRegistry, defineOperation } from '@surface/operations';
import { pino } from 'pino';
import { Registry } from 'prom-client';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app.js';
import type { Pool } from '../src/db/pool.js';
import { handler } from '../src/executor/context.js';
import { createExecutor } from '../src/executor/execute.js';
import { registerFileMetrics } from '../src/http/metrics.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { captureLogs, testApp, testConfig, type TestApp } from './helpers.js';

let t: TestApp;
afterEach(async () => {
  await t.app.close();
});

it('exposes Prometheus metrics labelled by route pattern when enabled', async () => {
  t = await testApp({ metricsEnabled: true });
  t.app.get('/api/things/:id', () => ({ ok: true }));
  await t.app.inject({ url: '/api/things/42' });
  await t.app.inject({ url: '/api/things/43' });

  const res = await t.app.inject({ url: '/metrics' });
  expect(res.statusCode).toBe(200);
  expect(res.headers['content-type']).toMatch(/^text\/plain/);
  expect(res.body).toContain(
    'surface_http_request_duration_seconds_count{method="GET",route="/api/things/:id",status_code="200"} 2',
  );
  expect(res.body).toContain('surface_process_cpu_user_seconds_total');
  expect(res.body).not.toContain('/api/things/42');
});

it('has no /metrics route when disabled', async () => {
  t = await testApp({ metricsEnabled: false });
  expect((await t.app.inject({ url: '/metrics' })).statusCode).toBe(404);
});

describe('file metrics (SPEC-014 §10, PLAN-014 S3)', () => {
  const quiet = { warn: () => undefined };

  it('reports stored bytes and the blob_release backlog on each scrape', async () => {
    t = await testApp({ metricsEnabled: false });
    const registry = new Registry();
    let stats = { storedBytes: 3_000_000_000, releaseBacklog: 2 };
    let reads = 0;
    registerFileMetrics(
      registry,
      () => {
        reads++;
        return Promise.resolve(stats);
      },
      quiet,
    );
    let text = await registry.metrics();
    // Both gauges from one read of the database.
    expect(reads).toBe(1);
    expect(text).toContain('surface_files_stored_bytes 3000000000');
    expect(text).toContain('surface_files_blob_release_backlog 2');
    stats = { storedBytes: 10, releaseBacklog: 0 };
    text = await registry.metrics();
    expect(reads).toBe(2);
    expect(text).toContain('surface_files_stored_bytes 10');
    expect(text).toContain('surface_files_blob_release_backlog 0');
  });

  it('keeps the last values and warns when the database can’t be read, without failing the scrape', async () => {
    t = await testApp({ metricsEnabled: false });
    const registry = new Registry();
    const warnings: string[] = [];
    let fail = false;
    registerFileMetrics(
      registry,
      () =>
        fail
          ? Promise.reject(new Error('database is down'))
          : Promise.resolve({ storedBytes: 5, releaseBacklog: 1 }),
      { warn: (_object: object, message: string) => void warnings.push(message) },
    );
    await registry.metrics();
    fail = true;
    const text = await registry.metrics();
    expect(text).toContain('surface_files_stored_bytes 5');
    expect(text).toContain('surface_files_blob_release_backlog 1');
    // One warning for the scrape, not one per gauge.
    expect(warnings).toEqual(['file metrics unavailable']);
  });

  it('is served on /metrics when the app is given the file stats', async () => {
    const config = testConfig({ metricsEnabled: true });
    const app = await buildApp({
      config,
      lifecycle: new Lifecycle(),
      logger: createLogger(config, captureLogs().stream),
      info: { version: '1.2.3', commit: 'test' },
      fileStats: () => Promise.resolve({ storedBytes: 42, releaseBacklog: 3 }),
    });
    t = { app, lifecycle: new Lifecycle(), logs: captureLogs() };
    const body = (await app.inject({ url: '/metrics' })).body;
    expect(body).toContain('surface_files_stored_bytes 42');
    expect(body).toContain('surface_files_blob_release_backlog 3');
  });
});

describe('executor retry counter (SPEC-022 §6.2 item 5, PLAN-022 S2)', () => {
  const ping = defineOperation({
    name: 'issue.pingFixture',
    kind: 'query',
    domain: 'issue',
    summary: 'Ping (fixture)',
    description: 'Test fixture: a query that does nothing.',
    keywords: ['ping fixture', 'metrics fixture'],
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    permission: () => true,
    destructive: false,
    examples: [{}],
  });

  // An app with a real executor that is handed the app's own `/metrics` registry (or none).
  async function appWithExecutor(metricsEnabled: boolean) {
    const config = testConfig({ metricsEnabled });
    const registry = createRegistry([ping]);
    const app = await buildApp({
      config,
      lifecycle: new Lifecycle(),
      logger: createLogger(config, captureLogs().stream),
      info: { version: '1.2.3', commit: 'test' },
      ops: {
        registry,
        resolveActor: () => Promise.resolve(undefined),
        createExecutor: (metrics) =>
          createExecutor({
            pool: {} as unknown as Pool,
            registry,
            handlers: [handler(ping, () => Promise.resolve({ ok: true }))],
            log: pino({ level: 'silent' }),
            allowInternal: true,
            syncedModels: [],
            ...(metrics ? { metrics } : {}),
          }),
      },
    });
    t = { app, lifecycle: new Lifecycle(), logs: captureLogs() };
    return app;
  }

  it('shows all three causes at 0 on /metrics when metrics are on', async () => {
    const app = await appWithExecutor(true);
    const body = (await app.inject({ url: '/metrics' })).body;
    for (const cause of ['serialization', 'deadlock', 'respace']) {
      expect(body).toContain(`surface_executor_retries_total{cause="${cause}"} 0`);
    }
  });

  it('has no /metrics route and no counter when metrics are off', async () => {
    const app = await appWithExecutor(false);
    const res = await app.inject({ url: '/metrics' });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('surface_executor_retries_total');
  });
});
