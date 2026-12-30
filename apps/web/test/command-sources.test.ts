import { parsePrefillParams, userActor, type DocNodeJSON } from '@surface/domain';
import { createRegistry, defineOperation, type OperationUi } from '@surface/operations';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Command, CommandTarget } from '../src/command-menu/model.js';
import { appSource } from '../src/command-menu/sources/app.js';
import {
  issueFastPath,
  navigationSource,
  teamsPage,
  withIssueFastPath,
} from '../src/command-menu/sources/navigation.js';
import { collect, rankCommands } from '../src/command-menu/ranking.js';
import { operationSource } from '../src/command-menu/sources/operations.js';
import { propertySource, type PropertyCommand } from '../src/command-menu/sources/properties.js';
import { CommandRegistry } from '../src/commands/registry.js';
import type { ComposerWorld } from '../src/features/issues/composer-model.js';
import {
  copyDescription,
  CREATE_URL_DESCRIPTION_NOT_LOADED,
  loadedDescriptionMarkdown,
  pageDescriptionReader,
  planCreateUrlCopy,
  prefillStore,
} from '../src/features/issues/prefill.js';
import type { ModelRow } from '@surface/domain/model';
import { descriptionOf } from '../src/features/issues/server-issue.js';
import { context, ENG, fixtureRegistry, noBoost } from './command-fixtures.js';

const available = (commands: readonly Command[], ctx = context()) =>
  commands.filter((command) => command.when?.(ctx) ?? true).map((command) => command.id);

describe('navigation commands', () => {
  it('are hidden until the shell provides navigation (S4)', () => {
    expect(available(navigationSource(context()))).toEqual([]);
  });

  it('cover the M0 pages, "Open team…" and one "Go to" per live team, with their shortcuts', () => {
    const navigate = vi.fn();
    const ctx = context({ navigate });
    const commands = navigationSource(ctx);
    expect(commands.map((command) => command.title)).toEqual([
      // SPEC-021 §3.10, SPEC-034 §3 and SPEC-023: favorites, projects, the cycle and Search.
      'Open favorite…',
      'Open view…',
      'Open project…',
      'Go to current cycle',
      // SPEC-072 §7: Admins only (`when`).
      'Open system status',
      'Search',
      'Go to My issues',
      'Go to inbox',
      // SPEC-021: the Views page.
      'Go to views',
      'Go to Drafts',
      'Go to settings',
      // SPEC-034 §3.
      'Go to projects',
      'Go to members',
      'Open team…',
      'Go to Engineering',
      'Go to Design',
      'Go to ENG issues',
      'Go to DES issues',
      // SPEC-021 §3.1: the other two built-in tabs and the team's views.
      'Go to ENG active issues',
      'Go to ENG backlog',
      'Go to ENG views',
      'Go to DES active issues',
      'Go to DES backlog',
      'Go to DES views',
      // SPEC-032: each team's cycles.
      'Go to ENG cycles',
      'Go to DES cycles',
      // SPEC-015 §7 (PLAN-015 S4): the archive page's two tabs, per team.
      'Go to archived issues in ENG',
      'Go to recently deleted issues in ENG',
      'Go to archived issues in DES',
      'Go to recently deleted issues in DES',
      // SPEC-071 §7: offered to Admins only.
      'Open audit log',
    ]);
    // SPEC-023 §3.7: "Go to members" opens the directory.
    void commands.find((c) => c.id === 'nav:members')?.run?.(ctx);
    expect(navigate).toHaveBeenCalledWith('/members');
    expect(commands.find((c) => c.id === 'nav:settings')?.shortcuts).toEqual(['Mod+,', ['G', 'S']]);
    expect(commands.find((c) => c.id === 'nav:open-team')?.shortcuts).toEqual([['O', 'T']]);
    void commands.find((c) => c.title === 'Go to Engineering')?.run?.(ctx);
    expect(navigate).toHaveBeenCalledWith('/team/ENG');
    // SPEC-012 §3.3 item 1, SPEC-021 D3: "Go to ENG issues" opens the team's All issues.
    void commands.find((c) => c.title === 'Go to ENG issues')?.run?.(ctx);
    expect(navigate).toHaveBeenCalledWith('/team/ENG/all');
  });

  it('"Open team…" is a page of teams that navigates to the chosen one', () => {
    const navigate = vi.fn();
    const page = teamsPage(context({ navigate }));
    const items = page.items();
    expect(items.map((item) => item.title)).toEqual(['Engineering', 'Design']);
    expect(items[0]?.keywords).toEqual([ENG.key]);
    void items[1]?.run();
    expect(navigate).toHaveBeenCalledWith('/team/DES');
    expect(teamsPage(context({ teams: () => [] })).empty).toBe('No teams yet');
  });
});

describe('identifier fast path (command-menu §3.1, SPEC-011 §7)', () => {
  const ranked = (query: string, ctx = context({ navigate: vi.fn() })) =>
    withIssueFastPath(
      rankCommands(collect([navigationSource], ctx), query, ctx, noBoost),
      query,
      ctx,
    );

  it('puts "Open ENG-87" first for eng-87, and opens the issue address', () => {
    const navigate = vi.fn();
    const ctx = context({ navigate });
    const sections = ranked('eng-87', ctx);
    expect(sections[0]?.section).toBe('suggested');
    const first = sections[0]?.items[0]?.command;
    expect(first?.title).toBe('Open ENG-87');
    void first?.run?.(ctx);
    expect(navigate).toHaveBeenCalledWith('/issue/ENG-87');
  });

  it('offers Open for an identifier the replica does not hold, whatever the team (E29)', () => {
    // No team has the key ZZZ and no issue is in the context: the route resolves it (issue.get).
    const navigate = vi.fn();
    const ctx = context({ navigate });
    const first = ranked('zzz-9', ctx)[0]?.items[0]?.command;
    expect(first?.title).toBe('Open ZZZ-9');
    void first?.run?.(ctx);
    expect(navigate).toHaveBeenCalledWith('/issue/ZZZ-9');
  });

  it('stays first even when another command matches the query', () => {
    // "Go to Engineering" has ENG as a keyword.
    const sections = ranked('ENG-1');
    expect(sections.flatMap((s) => s.items).map((i) => i.command.title)[0]).toBe('Open ENG-1');
  });

  it('offers nothing for other queries, or before the shell provides navigation', () => {
    expect(issueFastPath('eng')).toBeUndefined();
    expect(issueFastPath('settings')).toBeUndefined();
    const titles = (sections: ReturnType<typeof ranked>) =>
      sections.flatMap((s) => s.items).map((i) => i.command.title);
    expect(titles(ranked('eng'))).not.toContain('Open ENG');
    expect(titles(ranked('eng-87', context()))).not.toContain('Open ENG-87');
  });
});

describe('app commands', () => {
  it('are offered while their handler is registered, and run it', () => {
    const registry = new CommandRegistry(() => undefined);
    const commands = appSource(registry)(context());
    expect(available(commands)).toEqual([]);
    const toggle = vi.fn();
    registry.register('toggle:theme', { run: toggle });
    expect(available(commands)).toEqual(['toggle:theme']);
    void commands.find((c) => c.id === 'toggle:theme')?.run?.(context());
    expect(toggle).toHaveBeenCalledOnce();
    expect(commands.find((c) => c.id === 'toggle:theme')?.shortcuts).toEqual(['Alt+Shift+T']);
  });
});

describe('SPEC-012 §3.8: property commands', () => {
  const issueTarget = (ids: string[] = ['i1']): CommandTarget => ({
    kind: 'issue',
    ids,
    label: 'ENG-1',
  });
  const runAssign = vi.fn();
  const status: PropertyCommand = {
    id: 'prop:issue.status',
    title: 'Change status…',
    keywords: ['state'],
    section: 'settings',
    appliesTo: ['issue', 'issues'],
    operation: 'team.rename',
    refs: () => ({ team: { id: ENG.id } }),
    picker: () => ({ title: 'Change status', items: () => [] }),
  };
  const assignToMe: PropertyCommand = {
    id: 'prop:issue.assignToMe',
    title: 'Assign to me',
    section: 'settings',
    appliesTo: ['issue'],
    operation: 'team.rename',
    refs: () => ({ team: { id: ENG.id } }),
    run: runAssign,
  };
  const source = propertySource(fixtureRegistry, [status, assignToMe]);

  it('are offered for an issue and several issues, and hidden elsewhere', () => {
    expect(
      available(source(context({ target: issueTarget() })), context({ target: issueTarget() })),
    ).toEqual(['prop:issue.status', 'prop:issue.assignToMe']);
    const many: CommandTarget = { kind: 'issues', ids: ['i1', 'i2'], label: '2 selected issues' };
    expect(available(source(context({ target: many })), context({ target: many }))).toEqual([
      'prop:issue.status',
    ]);
    expect(available(source(context()), context())).toEqual([]);
    const team = { kind: 'team', ids: [ENG.id], label: 'ENG' } as const;
    expect(available(source(context({ target: team })), context({ target: team }))).toEqual([]);
  });

  it('use the permission pre-check of their operation and hide when it refuses', () => {
    const outsider = userActor({ userId: 'u-out', role: 'member', memberships: [] });
    const ctx = context({ target: issueTarget(), actor: outsider });
    expect(available(source(ctx), ctx)).toEqual([]);
    const noActor = context({ target: issueTarget(), actor: null });
    expect(available(source(noActor), noActor)).toEqual([]);
  });

  it('are hidden while their operation is not in the registry yet', () => {
    const missing = propertySource(fixtureRegistry, [{ ...status, operation: 'issue.update' }]);
    const ctx = context({ target: issueTarget() });
    expect(available(missing(ctx), ctx)).toEqual([]);
  });

  it('open a picker page or run at once', () => {
    const ctx = context({ target: issueTarget() });
    const [pickerCommand, runCommand] = source(ctx);
    expect(pickerCommand?.page?.(ctx).title).toBe('Change status');
    void runCommand?.run?.(ctx);
    expect(runAssign).toHaveBeenCalledWith(ctx);
  });

  it('carry destructive and keywords through to the command', () => {
    const ctx = context({ target: issueTarget() });
    const [command] = propertySource(fixtureRegistry, [{ ...status, destructive: true }])(ctx);
    expect(command).toMatchObject({ destructive: true, keywords: ['state'] });
  });
});

describe('SPEC-003 §3.1: ui.available(target, store)', () => {
  const op = (availableFn: OperationUi['available']) =>
    defineOperation({
      kind: 'mutation',
      destructive: false,
      description: 'A fixture.',
      keywords: ['fixture one', 'fixture two'],
      output: z.object({}),
      name: 'issue.fixtureEdit',
      domain: 'issue',
      summary: 'Edit an issue',
      input: z.object({ issue: z.string() }),
      permission: (p) => p.any(),
      examples: [{ issue: 'ENG-1' }],
      ui: {
        title: 'Edit issue…',
        icon: 'pencil',
        contexts: ['issue'],
        ...(availableFn === undefined ? {} : { available: availableFn }),
      },
    });
  const build = (availableFn: OperationUi['available']) => {
    const operation = op(availableFn);
    return operationSource(createRegistry([operation]), new CommandRegistry(() => undefined), {
      'issue.fixtureEdit': { run: () => undefined, refs: () => ({}) },
    });
  };
  const target: CommandTarget = { kind: 'issue', ids: ['i1'], label: 'ENG-1' };

  it('is called with the target and the store, and decides whether the command is offered', () => {
    const seen = vi.fn(() => false);
    const ctx = context({ target, store: null });
    const source = build(seen);
    expect(available(source(ctx), ctx)).toEqual([]);
    expect(seen).toHaveBeenCalledWith({ kind: 'issue', ids: ['i1'] }, null);
    const yes = build(() => true);
    expect(available(yes(ctx), ctx)).toEqual(['op:issue.fixtureEdit']);
  });

  it('means always available when absent, and hides the command when it throws', () => {
    const ctx = context({ target });
    expect(available(build(undefined)(ctx), ctx)).toEqual(['op:issue.fixtureEdit']);
    const broken = build(() => {
      throw new Error('store not ready');
    });
    expect(available(broken(ctx), ctx)).toEqual([]);
  });
});

// PLAN-023 S26 (SPEC-023 §3.9 item 6, AC-21): "Copy pre-filled create issue URL".
describe('Copy pre-filled create issue URL', () => {
  const world: ComposerWorld = {
    me: 'u1',
    homeTeamId: null,
    memberTeamIds: ['t1'],
    members: {},
    teams: [
      {
        id: 't1',
        key: 'ENG',
        name: 'Engineering',
        private: false,
        defaultStatusId: 's1',
        estimate: { scale: 'linear', extended: false, allowZero: false },
      },
    ],
    statuses: [
      {
        id: 's1',
        teamId: 't1',
        name: 'Todo',
        category: 'unstarted',
        position: 'a0',
        color: 'gray',
      },
    ],
    labels: [],
    users: [{ id: 'u1', name: 'Ada', displayName: 'ada', email: 'a@example.com', active: true }],
  };
  const facts = {
    teamId: 't1',
    title: 'Fix login',
    statusId: 's1',
    priority: 2,
    assigneeId: 'u1',
    estimate: 3,
    labelIds: [],
  };

  it('is a Mod+K command with no key, offered for an issue only while its handler is registered', () => {
    const registry = new CommandRegistry(() => undefined);
    const issueCtx = context({ target: { kind: 'issue', ids: ['i1'], label: 'ENG-1' } });
    const commands = appSource(registry)(issueCtx);
    expect(available(commands, issueCtx)).toEqual([]);
    registry.register('issue:copy-create-url', { run: () => undefined });
    expect(available(commands, issueCtx)).toEqual(['issue:copy-create-url']);
    const command = commands.find((c) => c.id === 'issue:copy-create-url');
    expect(command?.title).toBe('Copy pre-filled create issue URL');
    expect(command?.shortcuts ?? []).toEqual([]);
    expect(available(commands, context())).toEqual([]);
  });

  it('copies a link the parser reads back, and says "Copied create issue URL"', () => {
    const plan = planCreateUrlCopy(world, facts, 'Steps to **repeat**', 'https://surface.test');
    expect(plan).toMatchObject({ ok: true, message: 'Copied create issue URL' });
    if (!plan.ok) return;
    expect(plan.text.startsWith('https://surface.test/team/ENG/new?')).toBe(true);
    const parsed = parsePrefillParams(
      plan.text.slice(plan.text.indexOf('?')),
      prefillStore(world, 't1'),
      'ENG',
    );
    expect(parsed).toMatchObject({
      teamId: 't1',
      title: 'Fix login',
      description: 'Steps to **repeat**',
      statusId: 's1',
      priority: 2,
      assigneeId: 'u1',
      estimate: 3,
      dropped: [],
    });
  });

  it('leaves the description out over 8,000 characters and says so', () => {
    const plan = planCreateUrlCopy(world, facts, 'word '.repeat(3000), 'https://surface.test');
    expect(plan).toMatchObject({
      ok: true,
      message: "Copied without the description: it's too long for a link.",
    });
    if (plan.ok) expect(plan.text.length).toBeLessThanOrEqual(8000);
  });

  it('leaves out an assignee who is deactivated, so the link opens with no note', () => {
    const gone: ComposerWorld = {
      ...world,
      users: [{ id: 'u1', name: 'Ada', displayName: 'ada', email: 'a@example.com', active: false }],
    };
    const plan = planCreateUrlCopy(gone, facts, null, 'https://surface.test');
    expect(plan.ok && plan.text).not.toContain('assignee');
  });

  // SPEC-023 §3.9 item 6 (the user's decisions of 2026-11-30): the description is read only when
  // it is already on this device, and a link never carries an uploaded file.
  describe('the description it copies', () => {
    const FILE = '0192f0c1-7e5a-7b3c-9d4e-000000000001';
    const ISSUE = '0192f0c1-7e5a-7b3c-9d4e-0000000000a1';
    const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
    const AT = '2026-11-12T10:00:00.000Z';
    const ORIGIN = 'https://surface.test';
    const EMPTY = { type: 'doc', content: [{ type: 'paragraph' }] };
    const doc = (text: string) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    /** An `IssueContent` row `rowSchema` accepts: real ids and ISO dates, as the replica holds. */
    const row = (description: unknown) => ({
      id: ISSUE,
      issueId: ISSUE,
      teamId: TEAM,
      description,
      version: 1,
      createdAt: AT,
      updatedAt: AT,
    });
    const content = (
      state: 'loading' | 'ready' | 'offline',
      description: unknown,
      rows = true,
    ) => ({
      state: () => state,
      rows: (): Record<string, readonly ModelRow[]> =>
        rows ? { IssueContent: [row(description)] } : {},
    });
    const read = (c: ReturnType<typeof content>) => loadedDescriptionMarkdown(c, ISSUE, ORIGIN);

    it('the fixture is a row the app reads (otherwise every test below proves nothing)', () => {
      expect(descriptionOf([row(doc('Steps')) as never])?.doc).toEqual(doc('Steps'));
      expect(descriptionOf([row(EMPTY) as never])?.doc).toEqual(EMPTY);
      expect(descriptionOf([row('not a document') as never])).toBeUndefined();
    });

    it('reads it only when the content is ready, for each state', () => {
      expect(read(content('ready', doc('Steps')))).toBe('Steps');
      expect(read(content('loading', doc('Steps')))).toBeUndefined();
      expect(read(content('offline', doc('Steps')))).toBeUndefined();
    });

    it('a loaded empty description is not a missing one', () => {
      // A real empty document, and a ready answer with no row at all (the issue's content is gone).
      expect(read(content('ready', EMPTY))).toBe('');
      expect(read(content('ready', EMPTY, false))).toBeNull();
      for (const description of ['', null] as const) {
        expect(planCreateUrlCopy(world, facts, description, ORIGIN)).toMatchObject({
          ok: true,
          message: 'Copied create issue URL',
        });
      }
    });

    it('a row that can not be read is an error for the command to report, not an empty description', () => {
      expect(() => read(content('ready', 'not a document'))).toThrow();
      expect(() =>
        read(content('ready', { type: 'doc', content: [{ type: 'nonsense' }] })),
      ).toThrow();
    });

    it('says it was not loaded, and copies the link without the description', () => {
      const plan = planCreateUrlCopy(world, facts, undefined, ORIGIN);
      expect(plan).toMatchObject({
        ok: true,
        message: "Copied without the description: it isn't loaded.",
      });
      expect(CREATE_URL_DESCRIPTION_NOT_LOADED).toBe(
        "Copied without the description: it isn't loaded.",
      );
      if (plan.ok) expect(plan.text).not.toContain('description=');
    });

    it('reads what the replica holds, which includes edits not yet sent', () => {
      expect(read(content('ready', doc('Edited, not sent yet')))).toBe('Edited, not sent yet');
    });

    describe('with a read-only page, which holds the server answer', () => {
      const server = (state: string, description?: unknown) => ({
        state,
        rows: description === undefined ? {} : { IssueContent: [row(description) as never] },
      });
      const nothing = content('loading', EMPTY, false);
      const reader = (
        answered: Parameters<typeof pageDescriptionReader>[0],
        state: string,
        d?: unknown,
      ) => pageDescriptionReader(answered, server(state, d));

      it('has nothing before the server answers, or when the read failed', () => {
        for (const state of ['loading', 'offline', 'failed']) {
          expect(reader(undefined, state, doc('x'))()).toBeUndefined();
        }
        expect(pageDescriptionReader(undefined, undefined)()).toBeUndefined();
        expect(copyDescription(nothing, ISSUE, undefined, ORIGIN)).toBeUndefined();
        expect(
          copyDescription(nothing, ISSUE, reader(undefined, 'failed'), ORIGIN),
        ).toBeUndefined();
      });

      it('an empty answer is loaded and empty, not missing', () => {
        expect(reader(undefined, 'ready')()).toBeNull();
        expect(reader(undefined, 'ready', EMPTY)()).toEqual(EMPTY);
        expect(copyDescription(nothing, ISSUE, reader(undefined, 'ready'), ORIGIN)).toBeNull();
        expect(copyDescription(nothing, ISSUE, reader(EMPTY, 'loading'), ORIGIN)).toBe('');
      });

      it('a description in the answer is copied', () => {
        expect(reader(doc('Answered'), 'loading')()).toEqual(doc('Answered'));
        expect(reader(undefined, 'ready', doc('From rows'))()).toEqual(doc('From rows'));
        expect(copyDescription(nothing, ISSUE, reader(doc('Answered'), 'loading'), ORIGIN)).toBe(
          'Answered',
        );
      });

      it('the page answer wins when the replica says ready with no row for an issue it left', () => {
        // `content.state` stays `ready` for a parent the replica no longer holds, with no rows.
        const left = content('ready', EMPTY, false);
        expect(read(left)).toBeNull();
        expect(copyDescription(left, ISSUE, reader(doc('Seen on the page'), 'ready'), ORIGIN)).toBe(
          'Seen on the page',
        );
        // With no page answer (a live page, a list row) the replica is what is read.
        expect(copyDescription(left, ISSUE, undefined, ORIGIN)).toBeNull();
      });

      it('a live page that is not ready has no description, even when rows are held', () => {
        expect(copyDescription(content('loading', doc('Held')), ISSUE, undefined, ORIGIN)).toBe(
          undefined,
        );
        expect(copyDescription(content('ready', doc('Held')), ISSUE, undefined, ORIGIN)).toBe(
          'Held',
        );
      });

      // A row that can't be read must not break the other commands: every command builds the
      // subject (`when`, `editable`, the reasons), so building it parses nothing and can't throw.
      // Only the copy command's own call reads the row, inside its `try`, and shows the error.
      it('an unreadable row throws only when the copy command reads it, never when the subject is built', () => {
        const bad = server('ready', 'not a document');
        let built: () => DocNodeJSON | null | undefined = () => undefined;
        expect(() => {
          built = pageDescriptionReader(undefined, bad);
        }).not.toThrow();
        const subject = { id: ISSUE, title: 'T', description: null, pageDescription: built };
        // What the other commands do with the subject: read plain fields, many times.
        for (let i = 0; i < 3; i++) expect([subject.id, subject.title]).toEqual([ISSUE, 'T']);
        expect(() => copyDescription(nothing, ISSUE, subject.pageDescription, ORIGIN)).toThrow();
      });
    });

    it('leaves uploaded files out, so no file id is in the link', () => {
      const withFiles = {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'See' }] },
          { type: 'image', attrs: { src: `/files/${FILE}`, alt: 'shot' } },
          {
            type: 'paragraph',
            content: [{ type: 'file', attrs: { src: `/files/${FILE}`, name: 'secret.pdf' } }],
          },
        ],
      };
      const md = read(content('ready', withFiles));
      expect(md?.trim()).toBe('See');
      const plan = planCreateUrlCopy(world, facts, md, ORIGIN);
      expect(plan).toMatchObject({ ok: true, message: 'Copied create issue URL' });
      if (plan.ok) {
        expect(plan.text.toLowerCase()).not.toContain('files');
        expect(plan.text).not.toContain(FILE);
        expect(plan.text).not.toContain('secret');
      }
    });

    it('measures the 8,000 characters after the files are gone', () => {
      // Lots of files, little text: it fits once they are removed.
      const blocks = Array.from({ length: 50 }, (_, i) => ({
        type: 'image',
        attrs: { src: `/files/${FILE.slice(0, -2)}${String(10 + i)}`, alt: 'x'.repeat(100) },
      }));
      const mostlyFiles = { type: 'doc', content: [...blocks, ...doc('kept').content] };
      expect(
        planCreateUrlCopy(world, facts, read(content('ready', mostlyFiles)), ORIGIN),
      ).toMatchObject({ message: 'Copied create issue URL' });
      // Long text is still left out over the limit.
      expect(
        planCreateUrlCopy(world, facts, read(content('ready', doc('word '.repeat(3000)))), ORIGIN),
      ).toMatchObject({ message: "Copied without the description: it's too long for a link." });
    });
  });
});
