// PLAN-011 S6, SPEC-011 §4.4 and D9: the activity line of each history entry (AC-25).
import { describe, expect, it } from 'vitest';
import { activityLines, type ActivityEntry } from './activity-line.js';

const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const BOB = '0192f0c1-7e5a-7b3c-9d4e-0000000000b0';
const todo = { id: 's-todo', name: 'Todo', category: 'unstarted' };
const progress = { id: 's-prog', name: 'In Progress', category: 'started' };
const canceled = { id: 's-canc', name: 'Canceled', category: 'canceled' };

const byAda = (fields: Partial<ActivityEntry> & Pick<ActivityEntry, 'kind'>): ActivityEntry => ({
  actorKind: 'user',
  actorId: ADA,
  changes: {},
  ...fields,
});

describe('activity lines (§4.4 table)', () => {
  it('created, deleted and restored', () => {
    expect(
      activityLines(byAda({ kind: 'created', changes: { title: { to: 'X' } } }), 'Ada'),
    ).toEqual(['Ada created the issue']);
    expect(activityLines(byAda({ kind: 'deleted' }), 'Ada')).toEqual(['Ada deleted the issue']);
    expect(activityLines(byAda({ kind: 'restored' }), 'Ada')).toEqual(['Ada restored the issue']);
  });

  it('a status change: moved from A to B', () => {
    const entry = byAda({ kind: 'updated', changes: { status: { from: todo, to: progress } } });
    expect(activityLines(entry, 'Ada')).toEqual(['Ada moved from Todo to In Progress']);
  });

  it('assignee set to the actor, to someone else, and cleared', () => {
    const to = (assignee: unknown) =>
      activityLines(byAda({ kind: 'updated', changes: { assignee } }), 'Ada');
    expect(to({ from: null, to: { id: ADA, name: 'Ada' } })).toEqual([
      'Ada self-assigned the issue',
    ]);
    expect(to({ from: null, to: { id: BOB, name: 'Bob' } })).toEqual([
      'Ada assigned the issue to Bob',
    ]);
    expect(to({ from: { id: BOB, name: 'Bob' }, to: null })).toEqual(['Ada removed assignee']);
  });

  it('the auto-archive and auto-close jobs (actor system)', () => {
    const system = { actorKind: 'system', actorId: null } as const;
    expect(activityLines({ ...system, kind: 'archived', changes: {} }, 'Surface')).toEqual([
      'Issue was automatically archived',
    ]);
    expect(
      activityLines(
        { ...system, kind: 'updated', changes: { status: { from: todo, to: canceled } } },
        'Surface',
      ),
    ).toEqual(['Issue was automatically closed']);
  });

  it('cycle, project, milestone and parent changes say what was set, changed or removed', () => {
    const lines = (changes: unknown) => activityLines(byAda({ kind: 'updated', changes }), 'Ada');
    expect(lines({ cycle: { from: null, to: { id: 'c1' } } })).toEqual(['Ada set the cycle']);
    expect(lines({ project: { from: { id: 'p1' }, to: { id: 'p2' } } })).toEqual([
      'Ada changed the project',
    ]);
    expect(lines({ milestone: { from: { id: 'm1' }, to: null } })).toEqual([
      'Ada removed the milestone',
    ]);
    expect(lines({ parent: { from: null, to: { id: 'i1' } } })).toEqual([
      'Ada set the parent issue',
    ]);
  });

  it('a parent completed by its automation says so', () => {
    const done = { id: 's-done', name: 'Done', category: 'completed' };
    const entry: ActivityEntry = {
      kind: 'updated',
      actorKind: 'system',
      actorId: null,
      changes: { status: { from: todo, to: done } },
    };
    expect(activityLines(entry, 'Surface')).toEqual(['Issue was automatically completed']);
  });

  it('"via API" and "via MCP" after the name', () => {
    const viaApi = byAda({ kind: 'created', actorKind: 'api' });
    const viaMcp = byAda({
      kind: 'updated',
      actorKind: 'mcp',
      changes: { status: { from: todo, to: progress } },
    });
    expect(activityLines(viaApi, 'Ada')).toEqual(['Ada via API created the issue']);
    expect(activityLines(viaMcp, 'Ada')).toEqual(['Ada via MCP moved from Todo to In Progress']);
  });

  it('attachments added and removed, by their stored titles (SPEC-014 §6.3, AC-11)', () => {
    const shot = { id: 'a-1', kind: 'file', title: 'login.png' };
    const doc = { id: 'a-2', kind: 'link', title: 'Login flow' };
    const lines = (added: unknown[], removed: unknown[]) =>
      activityLines(
        byAda({ kind: 'updated', changes: { attachments: { added, removed } } }),
        'Ada',
      );
    expect(lines([shot], [])).toEqual(['Ada added attachment login.png']);
    expect(lines([shot, doc], [])).toEqual(['Ada added attachments login.png, Login flow']);
    expect(lines([], [doc])).toEqual(['Ada removed attachment Login flow']);
    expect(lines([shot], [doc])).toEqual([
      'Ada added attachment login.png',
      'Ada removed attachment Login flow',
    ]);
  });

  it('the description: "updated the description" (Q18), never its text', () => {
    const entry = byAda({ kind: 'updated', changes: { description: true } });
    expect(activityLines(entry, 'Ada')).toEqual(['Ada updated the description']);
  });

  it('one line per changed field, in field order', () => {
    const entry = byAda({
      kind: 'updated',
      changes: {
        description: true,
        status: { from: todo, to: progress },
        priority: { from: 0, to: 2 },
        labels: { added: [{ id: 'l1', name: 'Bug', color: 'red' }], removed: [] },
      },
    });
    expect(activityLines(entry, 'Ada')).toEqual([
      'Ada moved from Todo to In Progress',
      'Ada set priority to High',
      'Ada added label Bug',
      'Ada updated the description',
    ]);
  });

  it('shows the stored names even after a rename (E16), and reads unknown shapes safely', () => {
    const entry = byAda({
      kind: 'updated',
      changes: { status: { from: { ...todo, name: 'To do (old name)' }, to: progress } },
    });
    expect(activityLines(entry, 'Ada')).toEqual(['Ada moved from To do (old name) to In Progress']);
    expect(activityLines(byAda({ kind: 'updated', changes: { status: 'x' } }), 'Ada')).toEqual([
      'Ada updated the issue',
    ]);
  });
});

describe('M3 entries name what the viewer can see (SPEC-030 §6, SPEC-031 §7)', () => {
  const names = {
    issue: (id: string) => (id === 'i4' ? 'ENG-4' : undefined),
    cycle: () => 'Cycle 3',
    project: (id: string) => (id === 'p' ? 'Checkout' : undefined),
    milestone: () => undefined,
    team: (id: string) => (id === 'eng' ? 'ENG' : undefined),
  };
  const line = (kind: ActivityEntry['kind'], changes: unknown) =>
    activityLines(byAda({ kind, changes }), 'Ada', names);

  it('names a relation by its other issue, from either side', () => {
    const rel = { type: 'blocks', issue: { id: 'i4' } };
    expect(line('relation_added', { ...rel, side: 'target' })).toEqual([
      'Ada added blocked by ENG-4',
    ]);
    expect(line('relation_removed', { ...rel, side: 'source' })).toEqual([
      'Ada removed blocking ENG-4',
    ]);
  });

  it('says nothing about a target the viewer cannot see', () => {
    const hidden = { type: 'blocks', side: 'source', issue: { id: 'secret' } };
    expect(line('relation_added', hidden)).toEqual(['Ada added a relation']);
    expect(line('updated', { project: { from: null, to: { id: 'secret' } } })).toEqual([
      'Ada set the project',
    ]);
    expect(line('moved_team', { team: { from: { id: 'sec' }, to: { id: 'eng' } } })).toEqual([
      'Ada moved the issue from another team',
    ]);
  });

  it('names cycle and project changes', () => {
    expect(
      line('updated', {
        cycle: { from: null, to: { id: 'c' } },
        project: { from: null, to: { id: 'p' } },
      }),
    ).toEqual(['Ada moved to Cycle 3', 'Ada added to project Checkout']);
  });
});
