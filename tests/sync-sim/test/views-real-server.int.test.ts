/**
 * PLAN-021 S4 and S7a, the sync property suite for views (not held, plans README §6), against
 * the real server: every tab shows exactly the views its user may see (workspace, team, and its
 * own personal views, never another user's, an Admin's included) through bootstrap, catch-up and
 * resync under every fault, and each stored view carries the groups its scope names. S7a adds
 * `view.create` and `view.update` steps, moves between scopes included (the `D` of the old groups
 * then the `U` of the new ones), from every tab; the fake hub is not extended to views.
 *
 * Mutation to check (NOBODY HAS RUN THIS TEST or shown it fails with the change): in
 * `customViewGroups` (packages/domain/src/model/view-models.ts) make `personal` return
 * `['workspace']`. The stored-groups check and every tab's comparison fail.
 */
import fc from 'fast-check';
import { describe, inject, it } from 'vitest';
import { simParameters } from '../src/context.js';
import { viewConvergence } from '../src/properties.js';
import { startRealServer, type RealServer } from '../src/real-server.js';
import type { SimServer } from '../src/server.js';
import { simulate } from '../src/simulate.js';
import { viewCase, type Case } from '../src/steps.js';

function viewServers() {
  const server = async (users: number): Promise<SimServer> => {
    const started: RealServer = await startRealServer({
      adminUrl: inject('pgAdminUrl'),
      template: inject('pgTemplateDb'),
      users,
    });
    await started.seedViews();
    return started;
  };
  return { server };
}

const example: Case = {
  seed: 21,
  users: 3,
  lateUsers: 1,
  webLocks: true,
  steps: [
    { t: 'open', user: 0 },
    { t: 'wait', ms: 1_000 },
    { t: 'create', tab: 0, item: 0, title: 'Alpha' },
    { t: 'offline', tab: 1, ms: 3_000 },
    { t: 'create', tab: 2, item: 1, title: 'Beta' },
    { t: 'viewCreate', tab: 0, scope: 2, title: 'Gamma' },
    { t: 'viewCreate', tab: 1, scope: 0, title: 'Delta' },
    { t: 'viewUpdate', tab: 2, view: 0, title: 'Épsilon', scope: 1 },
    { t: 'viewUpdate', tab: 0, view: 1, title: 'Alpha', scope: 2 },
    { t: 'viewUpdate', tab: 1, view: 0, title: 'Beta', scope: 0 },
    { t: 'wait', ms: 6_000 },
  ],
};

describe('views against the real server', () => {
  it('each tab shows the workspace and team views and only its user’s personal views', async () => {
    const { server } = viewServers();
    await simulate(example, { ...viewConvergence.options, server }, viewConvergence.check);
  });

  it('every tab converges on the views its user may see after any faults (SPEC-021 §5.1)', async () => {
    const { server } = viewServers();
    await fc.assert(
      fc.asyncProperty(viewCase(), (simCase) =>
        simulate(simCase, { ...viewConvergence.options, server }, viewConvergence.check),
      ),
      simParameters(),
    );
  });
});
