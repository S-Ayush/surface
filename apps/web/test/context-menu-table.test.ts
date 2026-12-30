// PLAN-022 S28, SPEC-022 AC-31 and AC-33: the per-target table harness. Each row names a target,
// a role, the sources and the table order, and what the menu must list. The harness also checks
// that `Mod+K` for the same target lists every one of them (outside Navigation and `global`), so
// the two cannot differ. S29 to S33 add their rows to TABLE; the harness does not change.
import { userActor, type Actor } from '@surface/domain';
import {
  Attachment,
  CustomView,
  Favorite,
  Label,
  Team,
  TeamMembership,
  User,
} from '@surface/domain/model';
import { registry } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it, vi } from 'vitest';
import { contextMenuCommands } from '../src/command-menu/context-menu-model.js';
import type { CommandContext, CommandSource, CommandTarget } from '../src/command-menu/model.js';
import { collect, rankCommands } from '../src/command-menu/ranking.js';
import { appSource } from '../src/command-menu/sources/app.js';
import { navigationSource } from '../src/command-menu/sources/navigation.js';
import { operationSource, type OperationCommand } from '../src/command-menu/sources/operations.js';
import { CommandRegistry } from '../src/commands/registry.js';
import { teamFavoriteSource } from '../src/command-menu/sources/team-favorites.js';
import { OPERATION_COMMANDS } from '../src/features/commands.js';
import { targeted } from '../src/features/context-menu/command-target.js';
import { ROW_COMMANDS, rowSource } from '../src/features/context-menu/row-commands.js';
import { context, fixtureRegistry, noBoost, ENG, DES } from './command-fixtures.js';
import { fakeCommand, sourceOf } from './context-menu-fixtures.js';

export type TableRow = {
  readonly name: string;
  readonly target: CommandTarget;
  readonly actor: Actor;
  readonly sources: () => CommandSource[];
  /** The command ids in the table's order (§3.11), as the menu lists them before the rest. */
  readonly order?: readonly string[];
  /** The ids the menu lists, in order, destructive last. `[]` means the browser's menu. */
  readonly expected: readonly string[];
};

const teamRefs: OperationCommand['refs'] = (ctx) =>
  ctx.target.kind === 'team'
    ? { team: { id: ctx.target.ids[0] ?? '', name: ctx.target.label } }
    : {};

function fixtureSources(): CommandSource[] {
  const commands = new CommandRegistry(() => undefined);
  commands.register('help:shortcuts', { run: vi.fn() });
  commands.register('toggle:theme', { run: vi.fn() });
  return [
    operationSource(fixtureRegistry, commands, {
      'team.create': { opens: 'help:shortcuts' },
      'team.rename': { run: vi.fn(), refs: teamRefs },
      'team.updateColor': { run: vi.fn(), refs: teamRefs },
      'user.exportData': { run: vi.fn() },
      'team.archiveMany': { run: vi.fn() },
    }),
    navigationSource,
    appSource(commands),
  ];
}

const memberOf = (teamId: string): Actor =>
  userActor({ userId: 'u', role: 'member', memberships: [{ teamId, private: false }] });
const adminIn = (teamId: string): Actor =>
  userActor({ userId: 'a', role: 'admin', memberships: [{ teamId, private: false }] });
const outsider: Actor = userActor({ userId: 'o', role: 'member', memberships: [] });

const team = (t = ENG): CommandTarget => ({ kind: 'team', ids: [t.id], label: t.key });
const draft: CommandTarget = { kind: 'draft', ids: ['d1'], label: 'Draft one' };

/** The rows S28 adds: the harness itself on the fixture team operations and a fake item type. */
export const TABLE: readonly TableRow[] = [
  {
    name: 'a team, for a member of it',
    target: team(),
    actor: memberOf(ENG.id),
    sources: fixtureSources,
    order: ['op:team.updateColor', 'op:team.rename'],
    expected: ['op:team.updateColor', 'op:team.rename'],
  },
  {
    name: 'a team, for an Admin who is a member',
    target: team(),
    actor: adminIn(ENG.id),
    sources: fixtureSources,
    expected: ['op:team.rename', 'op:team.updateColor'],
  },
  {
    // AC-33: an unavailable command is hidden, not disabled; no command left, no menu.
    name: 'a team, for a Member of another team: no command, so the browser menu',
    target: team(DES),
    actor: memberOf(ENG.id),
    sources: fixtureSources,
    expected: [],
  },
  {
    name: 'a team, for a user who is in no team',
    target: team(),
    actor: outsider,
    sources: fixtureSources,
    expected: [],
  },
  {
    name: 'a fake item type (context draft): named commands first, the rest after, destructive last',
    target: draft,
    actor: memberOf(ENG.id),
    sources: () => [
      sourceOf(
        fakeCommand('fake:discard', { destructive: true }),
        fakeCommand('fake:extra', { section: 'help' }),
        fakeCommand('fake:open'),
        fakeCommand('fake:global-only', { appliesTo: undefined }),
      ),
    ],
    order: ['fake:open', 'fake:discard'],
    expected: ['fake:open', 'fake:extra', 'fake:discard'],
  },
  {
    name: 'a fake item type whose only command is unavailable under this role',
    target: draft,
    actor: outsider,
    sources: () => [
      sourceOf(fakeCommand('fake:admin', { when: (ctx) => ctx.actor?.userId === 'a' })),
    ],
    expected: [],
  },
];

const ctxFor = (row: TableRow): CommandContext =>
  context({ target: row.target, actor: row.actor, navigate: vi.fn() });

describe('every target of the table (AC-31, AC-33)', () => {
  for (const row of TABLE) {
    describe(row.name, () => {
      it('lists exactly the expected commands, in order, destructive last', () => {
        const listed = contextMenuCommands(row.sources(), ctxFor(row), row.order);
        expect([...listed.regular, ...listed.destructive].map((c) => c.id)).toEqual(row.expected);
        for (const command of listed.destructive) expect(command.destructive).toBe(true);
        for (const command of listed.regular) expect(command.destructive).not.toBe(true);
      });

      it('is a subset of Mod+K for the same target, outside Navigation and global', () => {
        const ctx = ctxFor(row);
        const listed = contextMenuCommands(row.sources(), ctx, row.order);
        const modK = rankCommands(collect(row.sources(), ctx), '', ctx, noBoost).flatMap(
          (section) =>
            section.items.map((item) => ({ id: item.command.id, section: section.section })),
        );
        for (const command of [...listed.regular, ...listed.destructive]) {
          expect(
            modK.map((entry) => entry.id),
            command.id,
          ).toContain(command.id);
          expect(command.id.startsWith('nav:'), command.id).toBe(false);
        }
        // And everything Mod+K lists for this context that acts on the target is in the menu.
        const acting = collect(row.sources(), ctx).filter(
          (c) =>
            c.appliesTo?.(ctx) === true && c.section !== 'navigation' && !c.id.startsWith('nav:'),
        );
        const offered = new Set(modK.map((entry) => entry.id));
        const expectedIds = acting.map((c) => c.id).filter((id) => offered.has(id));
        expect([...expectedIds].sort()).toEqual([...row.expected].sort());
      });

      it('has no item that is not a command with an id', () => {
        const listed = contextMenuCommands(row.sources(), ctxFor(row), row.order);
        for (const command of [...listed.regular, ...listed.destructive]) {
          expect(command.id).not.toBe('');
          expect(command.title).not.toBe('');
        }
      });
    });
  }
});

// The same table over the sources the app uses: the real registry and command entries, the row
// commands and the team favorite, on a replica of one team, view, label, member and attachment.
const rows = new Map<unknown, readonly Record<string, unknown>[]>([
  [Team, [{ id: ENG.id, key: ENG.key, name: ENG.name, private: false, archivedAt: null }]],
  [CustomView, [{ id: 'view-1', name: 'Quiet', model: 'issue', scope: 'workspace' }]],
  [Label, [{ id: 'label-1', name: 'Bug', teamId: null }]],
  [User, [{ id: 'user-2', name: 'Bob' }]],
  [Attachment, [{ id: 'file-1', teamId: ENG.id, creatorId: 'u', title: 'a.png' }]],
  [TeamMembership, [{ teamId: ENG.id, userId: 'u' }]],
  [
    Favorite,
    [{ id: 'fav-1', userId: 'u', target: 'team', teamId: ENG.id, sortOrder: 'a' }].concat([
      { id: 'fav-1', userId: 'a', target: 'team', teamId: ENG.id, sortOrder: 'a' },
    ]),
  ],
]);
const replica = {
  pool: {
    all: (model: unknown) => rows.get(model) ?? [],
    get: (model: unknown, id: string) => rows.get(model)?.find((row) => row['id'] === id),
  },
} as unknown as SyncStore;

function realSources(): CommandSource[] {
  const commands = new CommandRegistry(() => undefined);
  commands.register('attachment:rename', { run: vi.fn() });
  commands.register('attachment:remove', { run: vi.fn() });
  commands.register('issue:create', { run: vi.fn() });
  return [
    operationSource(registry, commands, OPERATION_COMMANDS),
    teamFavoriteSource,
    rowSource,
  ].map(targeted);
}

const joinedAdmin: Actor = userActor({ userId: 'a', role: 'admin', memberships: [] });
const target = (kind: CommandTarget['kind'], id: string) =>
  ({ kind, ids: [id], label: id }) as CommandTarget;

// The team-context operations §3.11's row doesn't name: `Mod+K` lists them, the menu doesn't.
const TEAM_REST = [
  'op:status.create',
  'op:label.create',
  'op:project.create',
  'op:team.update',
  'op:team.setDefaultStatus',
  'op:team.setEstimates',
];
const teamMenu = (membershipCommand: string) => [
  'op:issue.create',
  'team:settings',
  `favorite:team:${ENG.id}`,
  membershipCommand,
];

// [name, context, id, the member's menu, the Admin's (who is in no team and made no file)].
const REAL: readonly [string, keyof typeof ROW_COMMANDS, string, string[], string[]][] = [
  ['a team', 'team', ENG.id, teamMenu('op:team.leave'), teamMenu('op:team.join')],
  [
    'a view',
    'view',
    'view-1',
    ['view:copy-url', 'op:favorite.add'],
    ['view:copy-url', 'op:favorite.add'],
  ],
  [
    'a sidebar favorite',
    'favorite',
    'fav-1',
    ['favorite:copy-url', 'op:favorite.remove'],
    ['favorite:copy-url', 'op:favorite.remove'],
  ],
  ['a built-in tab', 'teamTab', `${ENG.id}:all`, ['teamTab:favorite'], ['teamTab:favorite']],
  ['a label', 'label', 'label-1', ['op:favorite.add'], ['op:favorite.add']],
  ['a member', 'member', 'user-2', ['op:favorite.add'], ['op:favorite.add']],
  [
    'an attachment its member made',
    'attachment',
    'file-1',
    ['op:attachment.update', 'op:attachment.delete'],
    ['op:attachment.update', 'op:attachment.delete'],
  ],
];

describe('the real sources, for a member and for an Admin', () => {
  for (const [name, kind, id, forMember, forAdmin] of REAL) {
    it.each([
      ['a member', memberOf(ENG.id), forMember],
      ['an Admin', joinedAdmin, forAdmin],
    ])(`${name}, for %s, is the menu and Mod+K alike`, (_, actor, expected) => {
      const ctx = context({
        target: target(kind, id),
        actor,
        store: replica,
        navigate: vi.fn(),
        teams: () => [ENG],
      });
      const listed = contextMenuCommands(realSources(), ctx, ROW_COMMANDS[kind], kind === 'team');
      const menu = [...listed.regular, ...listed.destructive].map((c) => c.id);
      expect(menu).toEqual(expected);
      const acting = collect(realSources(), ctx)
        .filter((c) => c.appliesTo?.(ctx) === true && c.section !== 'navigation')
        .filter((c) => c.when?.(ctx) ?? true)
        .map((c) => c.id);
      // A team's `Mod+K` lists more than its menu does (AC-31).
      const extras = kind === 'team' ? [...TEAM_REST, 'op:team.removeMember'] : [];
      expect(acting.sort()).toEqual([...expected, ...extras].sort());
    });
  }
});
