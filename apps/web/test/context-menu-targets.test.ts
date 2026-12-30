/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.11 (AC-31, AC-33, AC-35): what each item's menu lists with the app's own command
// sources, per target and role, and that `Mod+K` lists the same commands for the same target.
import { userActor, type Actor } from '@surface/domain';
import { registry } from '@surface/operations';
import { describe, expect, it, vi } from 'vitest';
import { contextMenuCommands } from '../src/command-menu/context-menu-model.js';
import { contextTargets } from '../src/command-menu/context-targets.js';
import type { CommandContext, CommandTarget } from '../src/command-menu/model.js';
import { collect, rankCommands } from '../src/command-menu/ranking.js';
import { appSource } from '../src/command-menu/sources/app.js';
import { navigationSource } from '../src/command-menu/sources/navigation.js';
import { operationSource } from '../src/command-menu/sources/operations.js';
import { propertySource } from '../src/command-menu/sources/properties.js';
import { COMMANDS, type CommandId } from '../src/commands/catalog.js';
import { CommandRegistry } from '../src/commands/registry.js';
import { OPERATION_COMMANDS, PROPERTY_COMMANDS } from '../src/features/commands.js';
import { targeted } from '../src/features/context-menu/command-target.js';
import {
  rowSource,
  setRowTarget,
  type RowAction,
} from '../src/features/context-menu/row-commands.js';
import { context, noBoost } from './command-fixtures.js';
import { ENG, ME } from './issue-list-fixtures.js';
import { IssueApp, issue } from './issue-list-harness.js';

const a = issue();
const b = issue();
const app = new IssueApp([a, b]);
const store = app.readyStore;

const commands = new CommandRegistry(() => undefined);
for (const id of Object.keys(COMMANDS)) commands.register(id as CommandId, { run: vi.fn() });

const sources = [
  operationSource(registry, commands, OPERATION_COMMANDS),
  propertySource(registry, PROPERTY_COMMANDS),
  navigationSource,
  appSource(commands),
  rowSource,
].map(targeted);

const actions = (...ids: string[]): RowAction[] =>
  ids.map((id) => ({
    id,
    title: id,
    run: vi.fn(),
    ...(/delete|remove|discard/.test(id) ? { destructive: true } : {}),
  }));
setRowTarget('draft', 'd1', 'Draft', actions('draft:open', 'draft:discard'));
setRowTarget('status', 's1', 'Todo', actions('status:edit', 'status:delete'));
setRowTarget('group', 'g1', 'Todo', actions('group:toggle'));

const member = userActor({
  userId: ME,
  role: 'member',
  memberships: [{ teamId: ENG, private: false }],
});
const admin = userActor({
  userId: ME,
  role: 'admin',
  memberships: [{ teamId: ENG, private: false }],
});

function listed(target: CommandTarget, actor: Actor) {
  const ctx: CommandContext = context({ target, actor, store, navigate: vi.fn() });
  const order = contextTargets.get(target.kind === 'issues' ? 'issue' : target.kind)?.order;
  const menu = contextMenuCommands(sources, ctx, order);
  const ids = [...menu.regular, ...menu.destructive].map((command) => command.id);
  const modK = rankCommands(collect(sources, ctx), '', ctx, noBoost).flatMap((section) =>
    section.items.map((item) => item.command.id),
  );
  return { ids, modK };
}

const issues = (...ids: string[]): CommandTarget =>
  ids.length === 1
    ? { kind: 'issue', ids, label: 'ENG-1' }
    : { kind: 'issues', ids, label: `${String(ids.length)} issues` };
const item = (kind: 'draft' | 'status' | 'group' | 'comment', id: string): CommandTarget => ({
  kind,
  ids: [id],
  label: kind,
});

const ONE = [
  'prop:issue.status',
  'prop:issue.priority',
  'prop:issue.assignee',
  'prop:issue.labels',
  'prop:issue.assign-to-me',
  'issue:rename',
  'issue:add-sub-issue',
  'prop:issue.parent',
  'prop:issue.moveTeam',
  'issue:copy-id',
  'issue:copy-branch',
  'op:issue.delete',
];
const ONE_ONLY = ['issue:rename', 'prop:issue.moveTeam', 'prop:issue.related'];

const TABLE: readonly {
  name: string;
  target: CommandTarget;
  actor: Actor;
  includes: readonly string[];
  excludes: readonly string[];
}[] = [
  {
    name: 'an issue, for a member',
    target: issues(a.id),
    actor: member,
    includes: ONE,
    excludes: ['issue:copy-everything', 'op:issue.purge', 'draft:open'],
  },
  {
    name: 'an issue, for an Admin',
    target: issues(a.id),
    actor: admin,
    includes: ONE,
    excludes: ['issue:copy-everything'],
  },
  {
    name: 'a selection',
    target: issues(a.id, b.id),
    actor: member,
    includes: [
      'prop:issue.status',
      'prop:issue.project',
      'prop:issue.parent',
      'issue:copy-id',
      'issue:copy-everything',
      'op:issue.delete',
    ],
    excludes: ONE_ONLY,
  },
  {
    name: 'a draft',
    target: item('draft', 'd1'),
    actor: member,
    includes: ['draft:open', 'draft:discard'],
    excludes: ['issue:copy-id', 'status:edit'],
  },
  {
    name: 'a status row',
    target: item('status', 's1'),
    actor: admin,
    includes: ['status:edit', 'status:delete'],
    excludes: ['draft:open'],
  },
  {
    name: 'a group header',
    target: item('group', 'g1'),
    actor: member,
    includes: ['group:toggle'],
    excludes: ['status:edit'],
  },
  {
    name: 'a comment',
    target: item('comment', 'c1'),
    actor: member,
    includes: ['comment:copy-link', 'comment:copy-markdown', 'comment:new-issue'],
    excludes: ['issue:copy-id', 'attachment:open'],
  },
];

it('lists no command twice under one title', () => {
  const ctx: CommandContext = context({
    target: issues(a.id),
    actor: admin,
    store,
    navigate: vi.fn(),
  });
  const titles = contextMenuCommands(sources, ctx).regular.map((command) => command.title);
  expect(titles).toEqual([...new Set(titles)]);
});

describe('each item’s menu, with the app’s own sources (AC-31, AC-35)', () => {
  for (const row of TABLE) {
    it(`${row.name}: its own commands, all of them in Mod+K, destructive last`, () => {
      const { ids, modK } = listed(row.target, row.actor);
      expect(ids).toEqual(expect.arrayContaining([...row.includes]));
      for (const id of row.excludes) expect(ids).not.toContain(id);
      for (const id of ids) expect(modK).toContain(id);
      expect(ids.filter((id) => id.startsWith('nav:'))).toEqual([]);
      const destructive = ids.findIndex((id) => /delete|discard/.test(id));
      if (destructive >= 0) {
        expect(ids.slice(destructive).every((id) => /delete|discard|purge/.test(id))).toBe(true);
      }
    });
  }

  it('lists nothing for a signed-out reader but what needs no permission', () => {
    const ctx = context({ target: issues(a.id), actor: null, store });
    const menu = contextMenuCommands(sources, ctx);
    expect(menu.destructive.map((command) => command.id)).toEqual([]);
  });
});
