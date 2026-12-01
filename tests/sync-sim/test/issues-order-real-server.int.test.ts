/**
 * PLAN-020 S12, the sync property suite for the manual order (SPEC-020 D22, AC-13), against the
 * real server and Postgres with the key limit injected at 12: drops between issues from every
 * tab, under the harness's network faults, reach re-space mode, and every replica still holds the
 * server's rows and keys, with distinct keys in the numbering order. Written, not run: it needs
 * Docker and takes long (PLAN-020 S12 "Done when"; the coordinator runs it).
 *
 * `scripts/sim-deep-plan.mjs` picks the file up because it contains `fc.assert(`.
 */
import fc from 'fast-check';
import { describe, expect, inject, it } from 'vitest';
import { simParameters } from '../src/context.js';
import { issueConvergence } from '../src/properties.js';
import type { RealServer } from '../src/real-server.js';
import { startRealServer } from '../src/real-server.js';
import type { SimServer } from '../src/server.js';
import { simulate } from '../src/simulate.js';
import type { Case } from '../src/steps.js';
import { orderCase } from '../src/steps.js';

/** SPEC-020 §4.3 item 6 test option: the limit that makes a few drops into one gap re-space. */
const KEY_LIMIT = 12;

function orderServers() {
  let latest: RealServer | undefined;
  const server = async (users: number): Promise<SimServer> => {
    latest = await startRealServer({
      adminUrl: inject('pgAdminUrl'),
      template: inject('pgTemplateDb'),
      users,
      orderKeyMaxLength: KEY_LIMIT,
    });
    await latest.seedIssueFixtures();
    return latest;
  };
  return { server, last: () => latest };
}

/** Twelve issues, then each of the later ones dropped directly after issue 0: one gap, many drops. */
const example: Case = {
  seed: 11,
  users: 3,
  lateUsers: 0,
  webLocks: true,
  steps: [
    ...Array.from({ length: 12 }, (_, n): Case['steps'][number] => ({
      t: 'issueCreate',
      tab: n,
      title: 'Alpha',
      status: 'default',
      labels: [],
    })),
    { t: 'wait', ms: 3_000 },
    ...Array.from({ length: 11 }, (_, n): Case['steps'][number] => ({
      t: 'issueMove',
      tab: n,
      issue: n + 1,
      after: 0,
      before: undefined,
      status: 'keep',
    })),
    { t: 'wait', ms: 3_000 },
  ],
};

describe('the manual order against the real server', () => {
  it('repeated drops into one gap re-space, keep every key within the limit and leave the replicas equal to the server (AC-15)', async () => {
    const servers = orderServers();
    const result = await simulate(
      example,
      { ...issueConvergence.options, server: servers.server },
      async (outcome) => {
        await issueConvergence.check(outcome);
        const rows = (await servers.last()?.issueRows()) ?? [];
        return { count: rows.length, longest: Math.max(0, ...rows.map((r) => r.sortOrder.length)) };
      },
    );
    expect(result.count).toBe(12);
    expect(result.longest).toBeLessThanOrEqual(KEY_LIMIT);
  });

  it('every tab converges on the issues and their order after any drops and faults, with the limit at 12 (AC-13)', async () => {
    const { server } = orderServers();
    await fc.assert(
      fc.asyncProperty(orderCase(), (simCase) =>
        simulate(simCase, { ...issueConvergence.options, server }, issueConvergence.check),
      ),
      simParameters(),
    );
  });
});
