// SPEC-041 §4.5: both ways a signed-in app writes carry its document version to the executor.
import { DOC_VERSION_HEADER, MUTATE_PATH } from '@surface/sync-protocol';
import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { ExecuteOptions, Executor, SyncOrigin } from '../src/executor/execute.js';
import { registerOpsRoutes } from '../src/http/ops.js';
import { Lifecycle } from '../src/lifecycle.js';
import { registerMutateRoute } from '../src/sync/mutate.js';
import { actorFor } from './helpers.js';

const ADA = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';

function app() {
  const seen: (number | undefined)[] = [];
  const executor = {
    execute: (_name: string, _input: unknown, _actor: unknown, options?: ExecuteOptions) => {
      seen.push(options?.clientDocVersion);
      return Promise.resolve({ ok: true, result: {} });
    },
    executeSynced: (_name: string, _input: unknown, _actor: unknown, origin: SyncOrigin) => {
      seen.push(origin.docVersion);
      return Promise.resolve({
        kind: 'result',
        result: { seq: origin.seq, status: 'ok', lastSyncId: 1 },
      });
    },
  } as unknown as Executor;
  const lifecycle = new Lifecycle();
  lifecycle.markReady();
  const server = fastify();
  const resolveActor = () => Promise.resolve(actorFor({ id: ADA }));
  registerOpsRoutes(server, {
    executor,
    registry: { get: () => undefined, list: () => [] } as never,
    resolveActor,
    lifecycle,
    version: '0',
  });
  registerMutateRoute(server, { executor, resolveActor, lifecycle, schemaHash: 'a'.repeat(64) });
  return { server, seen };
}

describe('the document version a request says', () => {
  it.each([
    [{ [DOC_VERSION_HEADER]: '2' }, 2],
    [{}, undefined],
    [{ [DOC_VERSION_HEADER]: 'two' }, undefined],
    [{ [DOC_VERSION_HEADER]: '99999' }, undefined],
  ])('reads %j from POST /api/ops as %j', async (headers: Record<string, string>, version) => {
    const { server, seen } = app();
    const response = await server.inject({
      method: 'POST',
      url: '/api/ops/comment.update',
      headers,
      payload: { input: {} },
    });
    expect(response.statusCode).toBe(200);
    expect(seen).toEqual([version]);
  });

  it('is taken per queued mutation on /sync/mutate, absent on an old one', async () => {
    const { server, seen } = app();
    const response = await server.inject({
      method: 'POST',
      url: MUTATE_PATH,
      payload: {
        clientId: '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7c',
        userId: ADA,
        schemaHash: 'a'.repeat(64),
        mutations: [
          { seq: 1, op: 'draft.save', input: {} },
          { seq: 2, op: 'draft.save', input: {}, docVersion: 2 },
        ],
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(seen).toEqual([undefined, 2]);
  });
});
