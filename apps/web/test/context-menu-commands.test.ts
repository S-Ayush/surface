/**
 * @vitest-environment jsdom
 */
// PLAN-022 S28, SPEC-022 AC-35 (menu half) and E37: the menu has no item of its own. Every entry
// is a Command with an id from a source; the Navigation source and every `global` command are
// left out explicitly (`matchesContext` would let a `global` command match any target). Written,
// not run (tests are paused, 2026-11-30).
import { createRegistry, defineOperation } from '@surface/operations';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  contextMenuCommands,
  countCommands,
  inContextMenu,
  toMenuEntries,
} from '../src/command-menu/context-menu-model.js';
import {
  ContextTargetRegistry,
  handleContextMenu,
  describeTarget,
} from '../src/command-menu/context-targets.js';
import type { Command, CommandSource } from '../src/command-menu/model.js';
import { navigationSource } from '../src/command-menu/sources/navigation.js';
import { operationSource, type OperationCommand } from '../src/command-menu/sources/operations.js';
import { appSource } from '../src/command-menu/sources/app.js';
import { CommandRegistry } from '../src/commands/registry.js';
import { context, fixtureRegistry, member, ENG } from './command-fixtures.js';
import { fakeCommand, sourceOf, widgetType, replica } from './context-menu-fixtures.js';

const teamRefs: OperationCommand['refs'] = (ctx) =>
  ctx.target.kind === 'team'
    ? { team: { id: ctx.target.ids[0] ?? '', name: ctx.target.label } }
    : {};

/** The real kinds of source, over the fixture operations, with the app commands registered. */
function realSources(): CommandSource[] {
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

const teamCtx = () =>
  context({
    actor: member,
    target: { kind: 'team', ids: [ENG.id], label: ENG.key },
    navigate: vi.fn(),
  });

const ids = (list: readonly Command[]) => list.map((command) => command.id);

describe('which commands a context menu lists', () => {
  it('leaves out the Navigation source and every global command, with real sources', () => {
    const ctx = teamCtx();
    const listed = contextMenuCommands(realSources(), ctx);
    const all = [...listed.regular, ...listed.destructive];
    expect(ids(all).sort()).toEqual(['op:team.rename', 'op:team.updateColor']);
    // Mod+K lists these too, so the menu leaves them out on purpose, not by accident.
    const modK = realSources().flatMap((source) => source(ctx));
    for (const id of ['op:team.create', 'op:user.exportData', 'toggle:theme', 'nav:my-issues']) {
      expect(ids(modK)).toContain(id);
      expect(ids(all)).not.toContain(id);
    }
  });

  it('leaves out a global command even when its `when` matches every target', () => {
    const ctx = teamCtx();
    const sneaky = fakeCommand('fake:global', { when: () => true, appliesTo: undefined });
    const listed = contextMenuCommands([sourceOf(sneaky)], ctx);
    expect(countCommands(listed)).toBe(0);
    expect(inContextMenu(sneaky, ctx)).toBe(false);
  });

  it('leaves out a Navigation command whatever it claims', () => {
    const ctx = teamCtx();
    const nav = fakeCommand('nav:fake', { section: 'navigation' });
    const nav2 = fakeCommand('fake:go', { section: 'navigation' });
    expect(countCommands(contextMenuCommands([sourceOf(nav, nav2)], ctx))).toBe(0);
  });

  it('leaves out a command with no id: the menu has no item of its own', () => {
    const ctx = teamCtx();
    const anonymous = fakeCommand('');
    expect(countCommands(contextMenuCommands([sourceOf(anonymous)], ctx))).toBe(0);
  });

  it('has no menu on a global target', () => {
    const ctx = context();
    expect(countCommands(contextMenuCommands([sourceOf(fakeCommand('fake:x'))], ctx))).toBe(0);
  });

  it('lists a command once however many sources offer it, and hides an unavailable one', () => {
    const ctx = teamCtx();
    const twice = fakeCommand('fake:twice');
    const hidden = fakeCommand('fake:hidden', { when: () => false });
    const broken = fakeCommand('fake:broken', {
      when: () => {
        throw new Error('boom');
      },
    });
    const listed = contextMenuCommands([sourceOf(twice, hidden), sourceOf(twice, broken)], ctx);
    expect(ids([...listed.regular, ...listed.destructive])).toEqual(['fake:twice']);
  });
});

describe('order and key hints', () => {
  it('lists the table order first, the unnamed commands after in group order, destructive last', () => {
    const ctx = teamCtx();
    const list = contextMenuCommands(
      [
        sourceOf(
          fakeCommand('c:delete', { destructive: true, section: 'settings' }),
          fakeCommand('c:unnamed-help', { section: 'help' }),
          fakeCommand('c:unnamed-create', { section: 'create' }),
          fakeCommand('c:second'),
          fakeCommand('c:first'),
          fakeCommand('c:unnamed-settings', { section: 'settings' }),
        ),
      ],
      ctx,
      ['c:first', 'c:second', 'c:delete'],
    );
    expect(ids(list.regular)).toEqual([
      'c:first',
      'c:second',
      'c:unnamed-create',
      'c:unnamed-settings',
      'c:unnamed-help',
    ]);
    expect(ids(list.destructive)).toEqual(['c:delete']);
  });

  it('puts a separator before the destructive commands only when both groups exist', () => {
    const ctx = teamCtx();
    const choose = vi.fn();
    const both = contextMenuCommands(
      [sourceOf(fakeCommand('a'), fakeCommand('d', { destructive: true }))],
      ctx,
    );
    expect(toMenuEntries('ENG', both, choose).map((entry) => entry.type)).toEqual([
      'label',
      'item',
      'separator',
      'item',
    ]);
    const only = contextMenuCommands([sourceOf(fakeCommand('d', { destructive: true }))], ctx);
    expect(toMenuEntries('ENG', only, choose).map((entry) => entry.type)).toEqual([
      'label',
      'item',
    ]);
  });

  it('shows every item with its shortcut, and each item is a command of a source', () => {
    const ctx = teamCtx();
    const choose = vi.fn();
    const list = contextMenuCommands(
      [
        sourceOf(
          fakeCommand('k:one', { title: 'One', shortcuts: ['Mod+K'] }),
          fakeCommand('k:two', { title: 'Two', shortcuts: [['G', 'S']] }),
        ),
      ],
      ctx,
    );
    const entries = toMenuEntries('ENG', list, choose);
    const items = entries.filter((entry) => entry.type === 'item');
    expect(items.map((entry) => ('shortcut' in entry ? entry.shortcut : undefined))).toEqual([
      'Mod+K',
      ['G', 'S'],
    ]);
    // Choosing an item hands back the very command it was built from.
    for (const entry of items) if (entry.type === 'item') entry.onSelect();
    expect(choose.mock.calls.map(([command]) => (command as Command).id)).toEqual([
      'k:one',
      'k:two',
    ]);
    expect(entries[0]).toEqual({ type: 'label', label: 'ENG' });
  });
});

describe('an item type the registry does not know (E37)', () => {
  it('has no menu: right-click on it opens the browser menu', () => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(replica([['w1', 'Widget']])));
    const project = document.createElement('div');
    project.setAttribute('data-context-target', 'project');
    project.setAttribute('data-context-id', 'p1');
    document.body.append(project);
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 3,
      clientY: 4,
    });
    project.dispatchEvent(event);
    expect(
      handleContextMenu(event, {
        registry,
        env: { store: null },
        hasCommands: () => true,
        claim: () => true,
      }),
    ).toBeNull();
    expect(event.defaultPrevented).toBe(false);
    project.remove();
  });

  it('takes one registry entry to add a type, and the entry refuses an unknown context', () => {
    const registry = new ContextTargetRegistry();
    const widgets = replica([['w1', 'Widget']]);
    const unregister = registry.register(widgetType(widgets));
    const entry = registry.get('widget');
    if (entry === undefined) throw new Error('not registered');
    expect(describeTarget(entry, 'w1', { store: null })).toEqual({
      kind: 'draft',
      ids: ['w1'],
      label: 'Widget',
    });
    expect(describeTarget(entry, 'gone', { store: null })).toBeNull();
    unregister();
    expect(registry.get('widget')).toBeUndefined();
  });
});

// SPEC-022 §3.11 puts "Create issue in ENG" in the team menu, and `issue.create` is declared for
// `['team', 'global']`: an explicit `team` is in the menu, `global` alone is not (matchesContext
// would let it match any target), and a command with no context is not.
describe('operations declared for team, for global, and for neither', () => {
  const base = {
    kind: 'mutation',
    destructive: false,
    description: 'A context menu test fixture.',
    keywords: ['fixture one', 'fixture two'],
    input: z.object({}),
    output: z.object({}),
    permission: (p: { any: () => boolean }) => p.any(),
    examples: [{}],
  } as const;
  const op = (name: string, contexts: ('team' | 'global')[]) =>
    defineOperation({
      ...base,
      name,
      domain: 'debug',
      // definitionChecks: a summary starts with a capital letter, so the name cannot be it.
      summary: `Fixture for ${name}`,
      ui: { title: name, icon: 'plus', contexts, shortcut: null },
    });
  const registry = createRegistry([
    op('debug.teamAndGlobal', ['team', 'global']),
    op('debug.globalOnly', ['global']),
    op('debug.teamOnly', ['team']),
  ]);
  const commands = new CommandRegistry(() => undefined);
  const sources = [
    operationSource(registry, commands, {
      'debug.teamAndGlobal': { run: vi.fn(), refs: teamRefs },
      'debug.globalOnly': { run: vi.fn() },
      'debug.teamOnly': { run: vi.fn(), refs: teamRefs },
    }),
    sourceOf(fakeCommand('fixture:no-context', { appliesTo: undefined })),
  ];

  it('lists team and team-and-global, never global alone or a command with no context', () => {
    const listed = contextMenuCommands(sources, teamCtx());
    expect(ids([...listed.regular, ...listed.destructive]).sort()).toEqual([
      'op:debug.teamAndGlobal',
      'op:debug.teamOnly',
    ]);
  });

  it('lists none of them on a target of another kind', () => {
    const issueCtx = context({
      actor: member,
      target: { kind: 'issue', ids: ['i1'], label: 'ENG-1' },
    });
    expect(countCommands(contextMenuCommands(sources, issueCtx))).toBe(0);
  });
});

describe('duplicate command ids', () => {
  it('counts the first copy that is offered, as the command menu does', () => {
    const ctx = teamCtx();
    const hidden = fakeCommand('dup', { title: 'Hidden copy', when: () => false });
    const shown = fakeCommand('dup', { title: 'Shown copy' });
    const listed = contextMenuCommands(
      [sourceOf(hidden), sourceOf(shown, fakeCommand('dup'))],
      ctx,
    );
    expect(listed.regular.map((c) => c.title)).toEqual(['Shown copy']);
  });
});
