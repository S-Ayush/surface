/**
 * PLAN-021 S5, the sync property suite for view preferences, read side (not held, plans README
 * §6), against the real server: every tab shows exactly its own user's preferences, through
 * bootstrap, catch-up and resync under every fault, and each stored preference is in its owner's
 * user group only. NOT RUN (M2 test pause), and it needs the `view_preferences` migration (M6 060
 * S3a). `viewPreference.set` and `.reset` join the steps, and with them the deterministic 500-row
 * cap sweep, once S7a's scope-check loader lets `set` save.
 *
 * Mutation to check (NOBODY HAS RUN THIS TEST): make `ViewPreference.groupsOf`
 * (apps/server/src/sync/models.ts) return `['workspace']`. The stored-groups check and every
 * tab's comparison fail.
 */
import fc from 'fast-check';
import { describe, inject, it } from 'vitest';
import { simParameters } from '../src/context.js';
import { viewPreferenceConvergence } from '../src/properties.js';
import { startRealServer, type RealServer } from '../src/real-server.js';
import type { SimServer } from '../src/server.js';
import { simulate } from '../src/simulate.js';
import { viewPreferenceCase, type Case } from '../src/steps.js';

function servers() {
  const server = async (users: number): Promise<SimServer> => {
    const started: RealServer = await startRealServer({
      adminUrl: inject('pgAdminUrl'),
      template: inject('pgTemplateDb'),
      users,
    });
    await started.seedViewPreferences();
    return started;
  };
  return { server };
}

const example: Case = {
  seed: 215,
  users: 3,
  lateUsers: 1,
  webLocks: true,
  steps: [
    { t: 'open', user: 0 },
    { t: 'wait', ms: 1_000 },
    { t: 'create', tab: 0, item: 0, title: 'Alpha' },
    { t: 'offline', tab: 1, ms: 3_000 },
    { t: 'create', tab: 2, item: 1, title: 'Beta' },
    { t: 'wait', ms: 6_000 },
  ],
};

describe('view preferences against the real server', () => {
  it('each tab shows only its own user’s preferences', async () => {
    const { server } = servers();
    await simulate(
      example,
      { ...viewPreferenceConvergence.options, server },
      viewPreferenceConvergence.check,
    );
  });

  it('every tab converges on its user’s preferences after any faults (SPEC-021 §5.3)', async () => {
    const { server } = servers();
    await fc.assert(
      fc.asyncProperty(viewPreferenceCase(), (simCase) =>
        simulate(
          simCase,
          { ...viewPreferenceConvergence.options, server },
          viewPreferenceConvergence.check,
        ),
      ),
      simParameters(),
    );
  });
});
