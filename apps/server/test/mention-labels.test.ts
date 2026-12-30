// PLAN-041 S2: the labels of a Markdown output are read once per kind, however many mentions it
// holds (SPEC-041 §6), with the reader's visibility. What Postgres answers is
// `mention-leak.int.test.ts`.
import type { DocNodeJSON } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { mentionLabels } from '../src/mentions/lookups.js';
import { actorFor } from './helpers.js';
import { recordingDb } from './support/scripted-db.js';

const id = (n: number) => `0190f3b2-7c1a-7d4e-9a1b-${String(n).padStart(12, '0')}`;
const docOf = (from: number): DocNodeJSON => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: ['user', 'issue', 'project', 'document'].flatMap((kind, k) =>
        [0, 1, 2].map((n) => ({
          type: 'mention',
          attrs: { kind, id: id(from + k * 10 + n) },
        })),
      ),
    },
  ],
});

describe('mentionLabels', () => {
  it('runs one query per kind for a whole page, and none for documents yet', async () => {
    const db = recordingDb();
    const label = await mentionLabels({ tx: db.db, actor: actorFor({ id: id(999) }) }, [
      docOf(0),
      docOf(100),
    ]);
    expect(db.statements).toHaveLength(3);
    expect(label({ kind: 'issue', id: id(10) })).toBeUndefined();
  });

  it('asks nothing for documents without mentions', async () => {
    const db = recordingDb();
    await mentionLabels({ tx: db.db, actor: actorFor({ id: id(999) }) }, []);
    expect(db.statements).toHaveLength(0);
  });
});
