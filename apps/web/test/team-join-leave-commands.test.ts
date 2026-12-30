// SPEC-022 §3.11 rule 4: a team's menu and `Mod+K` offer Join or Leave, whichever applies.
import { userActor } from '@surface/domain';
import { registry } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import type { CommandContext } from '../src/command-menu/model.js';
import { operationSource } from '../src/command-menu/sources/operations.js';
import { CommandRegistry } from '../src/commands/registry.js';
import { TEAM_COMMANDS } from '../src/features/teams/commands.js';

const store = {
  pool: {
    all: () => [{ id: 'm1', teamId: 'mine', userId: 'me' }],
    get: () => undefined,
  },
} as unknown as SyncStore;

const offered = (teamId: string): string[] => {
  const ctx: CommandContext = {
    route: '/',
    target: { kind: 'team', ids: [teamId], label: 'Team' },
    actor: userActor({ userId: 'me', role: 'admin', memberships: [] }),
    store,
    teams: () => [],
  };
  return operationSource(
    registry,
    new CommandRegistry(() => undefined),
    TEAM_COMMANDS,
  )(ctx)
    .filter((command) => /^op:team\.(join|leave)$/.test(command.id) && command.when?.(ctx) === true)
    .map((command) => command.id);
};

describe('Join and Leave team', () => {
  it('offers Leave to a member and Join to everyone else', () => {
    expect(offered('mine')).toEqual(['op:team.leave']);
    expect(offered('other')).toEqual(['op:team.join']);
  });
});
