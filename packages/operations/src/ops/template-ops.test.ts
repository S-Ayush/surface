// PLAN-044 S2 (SPEC-044 AC-1, AC-10, E-4): inputs, optimistic updates and undo of the template
// operations, over a fake store whose rows parse with the client model.
import { EMPTY_TEMPLATE_DATA, TEMPLATE_LIMIT, TEMPLATE_MESSAGES } from '@surface/domain';
import { Template } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import type { OperationCall } from '../define.js';
import { templateCreate, templateDelete, templateUpdate } from './template.js';

const id = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;
const ME = id(1);
const TEAM = id(2);
const STATUS = id(3);
const LABEL = id(4);
const NOW = new Date('2026-12-30T10:00:00.000Z');

function fakeStore() {
  const rows = new Map<string, StoreRow>();
  const others: Record<string, Record<string, StoreRow>> = {
    User: { me: { id: ME }, [ME]: { id: ME } },
    Team: { [TEAM]: { id: TEAM, key: 'ENG', groups: ['workspace'] } },
    WorkflowStatus: { [STATUS]: { id: STATUS } },
    Label: { [LABEL]: { id: LABEL } },
  };
  const store: OptimisticStore = {
    now: NOW,
    neighbour: () => undefined,
    get: (model, ref) => (model === 'Template' ? rows.get(ref) : others[model]?.[ref]),
    find: (model, fields) =>
      model !== 'Template'
        ? []
        : [...rows.values()].filter((row) =>
            Object.entries(fields).every(([key, value]) => row[key] === value),
          ),
    patch: (model, ref, changes) => {
      const row = rows.get(ref);
      if (model === 'Template' && row !== undefined) {
        rows.set(ref, Template.rowSchema.parse({ ...row, ...changes }));
      }
    },
    insert: (model, row) => {
      if (model === 'Template') rows.set(row.id, Template.rowSchema.parse(row));
    },
    remove: (model, ref) => {
      if (model === 'Template') rows.delete(ref);
    },
    archive: () => undefined,
    unarchive: () => undefined,
  };
  return { store, rows, others };
}

/** The calls as undo sends them: each fitted to the store by its operation's `refit`. */
const fit = (calls: readonly OperationCall[] | null | undefined, store: OptimisticStore) =>
  calls?.map((call) => {
    const op = call.op === 'template.create' ? templateCreate : templateUpdate;
    return { ...call, input: op.refit?.(call.input, store).input };
  });

const create = (store: OptimisticStore, n: number, name: string, extra = {}) =>
  templateCreate.optimistic?.(
    store,
    templateCreate.input.parse({ id: id(n), team: TEAM, name, ...extra }),
  );

describe('template operations', () => {
  it('creates a template with the ids of its values', () => {
    const { store, rows } = fakeStore();
    create(store, 10, ' Bug report ', { title: 'Bug: ', status: STATUS, labels: [LABEL] });
    expect(rows.get(id(10))).toMatchObject({
      name: 'Bug report',
      teamId: TEAM,
      data: { ...EMPTY_TEMPLATE_DATA, title: 'Bug: ', statusId: STATUS, labelIds: [LABEL] },
    });
  });

  it('refuses a name the team has, ignoring case, and a 51st template', () => {
    const { store } = fakeStore();
    create(store, 10, 'Bug');
    expect(() => create(store, 11, 'bug')).toThrow(OptimisticRefusal);
    for (let n = 1; n < TEMPLATE_LIMIT; n++) create(store, 100 + n, `T${String(n)}`);
    expect(() => create(store, 500, 'One more')).toThrow(TEMPLATE_MESSAGES.limit);
  });

  it('changes only the fields given, and null clears one', () => {
    const { store, rows } = fakeStore();
    create(store, 10, 'Bug', { title: 'Bug: ', status: STATUS, priority: 2 });
    templateUpdate.optimistic?.(
      store,
      templateUpdate.input.parse({ template: id(10), status: null, priority: 1 }),
    );
    expect(rows.get(id(10))?.['data']).toMatchObject({
      title: 'Bug: ',
      statusId: null,
      priority: 1,
    });
  });

  it('undoes an edit with the values it replaced', () => {
    const { store } = fakeStore();
    create(store, 10, 'Bug', { priority: 2 });
    const input = templateUpdate.input.parse({ template: id(10), name: 'Defect', priority: 4 });
    expect(templateUpdate.inverse?.(input, store)).toEqual([
      { op: 'template.update', input: { template: id(10), team: TEAM, priority: 2, name: 'Bug' } },
    ]);
  });

  it('undoes a delete by creating it again, leaving out what is gone', () => {
    const { store, rows, others } = fakeStore();
    create(store, 10, 'Bug', { title: 'Bug: ', status: STATUS, labels: [LABEL] });
    delete others['Label']?.[LABEL];
    const input = templateDelete.input.parse({ template: id(10) });
    const calls = fit(templateDelete.inverse?.(input, store), store);
    expect(calls).toEqual([
      {
        op: 'template.create',
        freshId: 'id',
        input: {
          team: TEAM,
          name: 'Bug',
          note: '',
          title: 'Bug: ',
          status: STATUS,
          priority: 0,
          labels: [],
        },
      },
    ]);
    templateDelete.optimistic?.(store, input);
    expect(rows.size).toBe(0);
    expect(templateCreate.input.safeParse(calls?.[0]?.input).success).toBe(true);
  });
});

describe('undo leaves out what can no longer be used (AC-10)', () => {
  const gone = (n: number) => id(900 + n);

  it('recreates a deleted template without its stale values', () => {
    const { store, rows, others } = fakeStore();
    others['Team'] = {
      [TEAM]: { id: TEAM, key: 'ENG', private: true, estimateScale: 'linear' },
    };
    others['User'] = { ...others['User'], [gone(1)]: { id: gone(1), active: true } };
    others['Label'] = {
      [LABEL]: { id: LABEL, archivedAt: null },
      [gone(2)]: { id: gone(2), archivedAt: NOW.toISOString() },
    };
    create(store, 10, 'Bug', { status: STATUS });
    const row = rows.get(id(10));
    if (row === undefined) throw new Error('no row');
    rows.set(id(10), {
      ...row,
      data: {
        ...EMPTY_TEMPLATE_DATA,
        statusId: STATUS,
        // A departed member of a private team, an archived label, an estimate off the scale.
        assigneeId: gone(1),
        labelIds: [LABEL, gone(2)],
        estimate: 40,
      },
    });
    const calls = fit(templateDelete.inverse?.({ template: id(10) }, store), store);
    expect(calls?.[0]?.input).toMatchObject({ status: STATUS, labels: [LABEL] });
    expect(calls?.[0]?.input).not.toHaveProperty('assignee');
    expect(calls?.[0]?.input).not.toHaveProperty('estimate');
  });
});

describe('undo keeps a description whose mentions can no longer be used', () => {
  const [PRIVATE, TARGET] = [id(20), id(21)];
  const text = (value: string) => ({ type: 'text', text: value });
  const doc = (inline: object) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [text('See '), inline] }],
  });
  const mentioning = (kind: string) => doc({ type: 'mention', attrs: { kind, id: TARGET } });

  const cases = [
    ['issue', 'trashed', { teamId: TEAM, deletedAt: NOW.toISOString() }, 'Inaccessible issue'],
    ['issue', 'private', { teamId: PRIVATE, deletedAt: null }, 'Inaccessible issue'],
    ['issue', 'unknown here', undefined, 'Inaccessible issue'],
    [
      'project',
      'trashed',
      { leadTeamId: TEAM, deletedAt: NOW.toISOString() },
      'Inaccessible project',
    ],
    ['project', 'private', { leadTeamId: PRIVATE, deletedAt: null }, 'Inaccessible project'],
    ['project', 'unknown here', undefined, 'Inaccessible project'],
  ] as const;

  /** A template that mentions the target, and the calls undo would send after `change`. */
  function setup(kind: string, row: object | undefined) {
    const { store, rows, others } = fakeStore();
    others['Team'] = {
      [TEAM]: { id: TEAM, key: 'ENG', private: false },
      [PRIVATE]: { id: PRIVATE, key: 'SEC', private: true },
    };
    others[kind === 'issue' ? 'Issue' : 'Project'] =
      row === undefined ? {} : { [TARGET]: { id: TARGET, ...row } };
    create(store, 10, 'Bug', { description: mentioning(kind) });
    expect(rows.size).toBe(1);
    return store;
  }

  it.each(cases)('delete then undo: a %s that is %s', (kind, _why, row, words) => {
    const store = setup(kind, row);
    const call = templateDelete.inverse?.({ template: id(10) }, store)?.[0];
    const fitted = templateCreate.refit?.(call?.input, store);
    expect(fitted?.input).toMatchObject({ description: doc(text(words)) });
    expect(fitted?.dropped).toEqual(['a mention']);
  });

  it.each(cases)('undoing a description edit: a %s that is %s', (kind, _why, row, words) => {
    const store = setup(kind, row);
    const edit = templateUpdate.input.parse({ template: id(10), description: 'New words' });
    const call = templateUpdate.inverse?.(edit, store)?.[0];
    const fitted = templateUpdate.refit?.(call?.input, store);
    expect(fitted?.input).toMatchObject({ description: doc(text(words)) });
    expect(fitted?.dropped).toEqual(['a mention']);
  });

  it('keeps a mention the team can see, and a private team’s own', () => {
    for (const [teamId, template] of [
      [TEAM, TEAM],
      [PRIVATE, PRIVATE],
    ] as const) {
      const { store, others } = fakeStore();
      others['Team'] = { [template]: { id: template, private: template === PRIVATE } };
      others['Issue'] = { [TARGET]: { id: TARGET, teamId, deletedAt: null } };
      const input = { team: template, name: 'Bug', description: mentioning('issue') };
      expect(templateCreate.refit?.(input, store)).toEqual({ input, dropped: [] });
    }
  });
});
