// PLAN-043 S1, SPEC-043 §5.1: the sync groups of documents, their bodies and links, as
// SYNCED_MODELS computes them, for each place they can live.
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it } from 'vitest';
import { SYNCED_MODELS } from '../src/sync/models.js';

const PUB = '0190f0c0-0000-7000-8000-0000000000a1';
const PRIV = '0190f0c0-0000-7000-8000-0000000000c1';
const PUBLIC_PROJECT = '0190f0c0-0000-7000-8000-0000000000f1';
const PRIVATE_PROJECT = '0190f0c0-0000-7000-8000-0000000000f2';
const DOC = '0190f0c0-0000-7000-8000-0000000000d1';
const PRIVATE: Readonly<Record<string, boolean>> = { [PUB]: false, [PRIV]: true };
const LEAD: Readonly<Record<string, string>> = { [PUBLIC_PROJECT]: PUB, [PRIVATE_PROJECT]: PRIV };

/** Answers the group builders' reads; `document` is the row a content write reads. */
function fakeDb(document?: { teamId: string | null; projectId: string | null }) {
  const client = {
    query(query: { text: string }, values: unknown[]) {
      const id = values.find((v): v is string => typeof v === 'string') ?? '';
      if (query.text.includes('from "documents"')) {
        return Promise.resolve({
          rows: document ? [[document.teamId, document.projectId]] : [],
        });
      }
      if (query.text.includes('from "projects"')) {
        return Promise.resolve({ rows: LEAD[id] ? [[LEAD[id]]] : [] });
      }
      return Promise.resolve({ rows: id in PRIVATE ? [[id, PRIVATE[id]]] : [] });
    },
  };
  const db: NodePgDatabase = drizzle(client as never, { casing: 'snake_case' });
  return db;
}

const none = { teamId: null, projectId: null };
const cases: [string, { teamId: string | null; projectId: string | null }, string[]][] = [
  ['a public team', { ...none, teamId: PUB }, ['workspace']],
  ['a private team', { ...none, teamId: PRIV }, [`team:${PRIV}`]],
  ['a public project', { ...none, projectId: PUBLIC_PROJECT }, ['workspace']],
  ['a private project', { ...none, projectId: PRIVATE_PROJECT }, [`team:${PRIV}`]],
  ['a missing team', { ...none, teamId: DOC }, []],
  ['a missing project', { ...none, projectId: DOC }, []],
];

describe('document sync groups (SPEC-043 §5.1)', () => {
  it.each(cases)('%s: the document, its body and a link', async (_name, scope, expected) => {
    expect(await SYNCED_MODELS.Document.groupsOf(scope, fakeDb())).toEqual(expected);
    expect(await SYNCED_MODELS.ResourceLink.groupsOf(scope, fakeDb())).toEqual(expected);
    expect(
      await SYNCED_MODELS.DocumentContent.groupsOf({ documentId: DOC }, fakeDb(scope)),
    ).toEqual(expected);
  });

  it('gives a workspace document and its body to everyone, and a link with no parent to nobody', async () => {
    expect(await SYNCED_MODELS.Document.groupsOf(none, fakeDb())).toEqual(['workspace']);
    expect(await SYNCED_MODELS.DocumentContent.groupsOf({ documentId: DOC }, fakeDb(none))).toEqual(
      ['workspace'],
    );
    expect(await SYNCED_MODELS.ResourceLink.groupsOf(none, fakeDb())).toEqual([]);
  });

  it('gives the body of a missing document to nobody', async () => {
    expect(await SYNCED_MODELS.DocumentContent.groupsOf({ documentId: DOC }, fakeDb())).toEqual([]);
  });
});
