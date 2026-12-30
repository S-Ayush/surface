// PLAN-043 S3, SPEC-043 §6 and SPEC-022 §4.3: what the document and link operations show before
// the server answers, and what undo sends.
import { DOCUMENT_MESSAGES, RESOURCE_LINK_LIMIT } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import { documentCreate, documentDelete, documentRestore, documentUpdate } from './document.js';
import { resourceLinkCreate, resourceLinkDelete, resourceLinkUpdate } from './resource-link.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const EARLIER = '2026-12-01T00:00:00.000Z';
const ID = '01930000-0000-7000-8000-000000004301';

function world(rows: Record<string, StoreRow[]> = {}) {
  const tables = new Map<string, Map<string, StoreRow>>();
  const table = (model: string) => {
    let found = tables.get(model);
    if (!found) tables.set(model, (found = new Map<string, StoreRow>()));
    return found;
  };
  const all = { User: [{ id: 'me' }], ...rows };
  for (const [model, list] of Object.entries(all)) {
    for (const row of list) table(model).set(String(row['id']), row);
  }
  const store = {
    now: NOW,
    get: (model: string, ref: string) => table(model).get(ref),
    find: (model: string, fields: StoreRow) =>
      [...table(model).values()].filter((row) =>
        Object.entries(fields).every(([key, value]) => row[key] === value),
      ),
    patch: (model: string, id: string, changes: StoreRow) => {
      table(model).set(id, { ...table(model).get(id), ...changes });
    },
    insert: (model: string, row: StoreRow) => {
      table(model).set(String(row['id']), row);
    },
    remove: (model: string, id: string) => {
      table(model).delete(id);
    },
  } as unknown as OptimisticStore;
  return { store, row: (model: string, id = ID) => table(model).get(id) };
}

const doc = (over: StoreRow = {}): StoreRow => ({
  id: ID,
  title: 'Plan',
  icon: null,
  color: 'gray',
  teamId: 'eng',
  projectId: null,
  pinnedAt: null,
  deletedAt: null,
  updatedAt: EARLIER,
  ...over,
});

describe('a document before the server answers', () => {
  it('appears with its parent’s groups', () => {
    const w = world({ Team: [{ id: 'sec', private: true }] });
    documentCreate.optimistic?.(w.store, { id: ID, team: 'sec', title: 'Secret' });
    expect(w.row('Document')).toMatchObject({
      title: 'Secret',
      teamId: 'sec',
      groups: ['team:sec'],
      creatorId: 'me',
    });
  });

  it('is renamed, pinned, deleted and restored', () => {
    const w = world({ Document: [doc()] });
    documentUpdate.optimistic?.(w.store, { document: ID, title: 'Next', pinned: true });
    expect(w.row('Document')).toMatchObject({
      title: 'Next',
      pinnedAt: NOW.toISOString(),
      updatedById: 'me',
    });
    documentDelete.optimistic?.(w.store, { document: ID });
    expect(w.row('Document')?.['deletedAt']).toBe(NOW.toISOString());
    documentRestore.optimistic?.(w.store, { document: ID });
    expect(w.row('Document')?.['deletedAt']).toBeNull();
  });

  it('stays untouched when nothing changes, and refuses what the server would', () => {
    const w = world({ Document: [doc()] });
    documentUpdate.optimistic?.(w.store, { document: ID, title: 'Plan' });
    expect(w.row('Document')?.['updatedAt']).toBe(EARLIER);
    const deleted = world({ Document: [doc({ deletedAt: EARLIER })] });
    expect(() => documentUpdate.optimistic?.(deleted.store, { document: ID, title: 'x' })).toThrow(
      new OptimisticRefusal(DOCUMENT_MESSAGES.deleted),
    );
    const gone = world({ Project: [{ id: 'p', deletedAt: EARLIER }] });
    expect(() => documentCreate.optimistic?.(gone.store, { id: ID, project: 'p' })).toThrow(
      DOCUMENT_MESSAGES.projectDeleted,
    );
  });
});

describe('undoing a document change', () => {
  const read = (over: StoreRow = {}) => world({ Document: [doc(over)] }).store;

  it('puts back only what changed', () => {
    const input = { document: ID, title: 'Next', color: 'gray' as const, pinned: true };
    expect(documentUpdate.inverse?.(input, read())).toEqual([
      { op: 'document.update', input: { document: ID, title: 'Plan', pinned: false } },
    ]);
    expect(documentUpdate.inverse?.({ document: ID, title: 'Plan' }, read())).toBeNull();
  });

  it('restores what was deleted and deletes what was restored, and nothing for a no-op', () => {
    const deleted = { deletedAt: EARLIER };
    expect(documentDelete.inverse?.({ document: ID }, read())).toEqual([
      { op: 'document.restore', input: { document: ID } },
    ]);
    expect(documentDelete.inverse?.({ document: ID }, read(deleted))).toBeNull();
    expect(documentRestore.inverse?.({ document: ID }, read(deleted))).toEqual([
      { op: 'document.delete', input: { document: ID } },
    ]);
    expect(documentRestore.inverse?.({ document: ID }, read())).toBeNull();
  });
});

const link: StoreRow = {
  id: ID,
  teamId: 'eng',
  url: 'https://example.com/a',
  title: 'example.com/a',
};

describe('a link before the server answers, and undone', () => {
  it('is added with a title from its address, up to the limit', () => {
    const team = { id: 'eng', private: false };
    const w = world({ Team: [team] });
    resourceLinkCreate.optimistic?.(w.store, {
      id: ID,
      team: 'eng',
      url: 'https://example.com/a',
    });
    expect(w.row('ResourceLink')).toMatchObject({ title: 'example.com/a', groups: ['workspace'] });
    const full = world({
      Team: [team],
      ResourceLink: Array.from({ length: RESOURCE_LINK_LIMIT }, (_, i) => ({
        id: `l${i}`,
        teamId: 'eng',
      })),
    });
    expect(() =>
      resourceLinkCreate.optimistic?.(full.store, {
        id: ID,
        team: 'eng',
        url: 'https://example.com',
      }),
    ).toThrow(OptimisticRefusal);
  });

  it('follows its new address unless it has a title of its own', () => {
    const url = 'https://example.com/b';
    for (const [title, shown] of [
      ['example.com/a', 'example.com/b'],
      ['Guide', 'Guide'],
    ]) {
      const w = world({ ResourceLink: [{ ...link, title }] });
      resourceLinkUpdate.optimistic?.(w.store, { link: ID, url });
      expect(w.row('ResourceLink')).toMatchObject({ url, title: shown });
    }
  });

  it('is removed, and undo puts back its address and title', () => {
    const w = world({ ResourceLink: [link] });
    expect(resourceLinkUpdate.inverse?.({ link: ID, title: 'x' }, w.store)).toEqual([
      {
        op: 'resourceLink.update',
        input: { link: ID, url: link['url'], title: link['title'] },
      },
    ]);
    expect(resourceLinkDelete.inverse?.({ link: ID }, w.store)).toEqual([
      {
        op: 'resourceLink.create',
        input: { team: 'eng', url: link['url'], title: link['title'] },
        freshId: 'id',
      },
    ]);
    resourceLinkDelete.optimistic?.(w.store, { link: ID });
    expect(w.row('ResourceLink')).toBeUndefined();
  });
});
