/**
 * `ViewRef` on the client (PLAN-021 S7a), as the server's `lookupView` resolves it: an id, or an
 * exact name (case included); two views with one name are ambiguous. The replica holds only the
 * views the user may see, so one it doesn't hold is not found.
 *
 * NOT RUN (M2 testing hold). Mutation to catch: match the name case-insensitively like labels do.
 */
import { defineModel, str } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import { ObjectPool } from '../src/pool.js';
import { createClientRefResolver, poolRefSource } from '../src/refs.js';
import { id } from './support/models.js';

const CustomView = defineModel('CustomView', { load: 'eager', fields: { name: str() } });

function resolver() {
  const pool = new ObjectPool([CustomView]);
  pool.loadBase('CustomView', [
    { row: { id: id(1), name: 'Open bugs' }, archived: false },
    { row: { id: id(2), name: 'Roadmap' }, archived: false },
    { row: { id: id(3), name: 'Roadmap' }, archived: false },
  ]);
  const refs = createClientRefResolver(poolRefSource(pool), () => undefined);
  return (value: string) => refs.resolve('ViewRef', value);
}

describe('client ViewRef resolution', () => {
  it('finds a view by id, in any case', () => {
    const find = resolver();
    expect(find(id(1))).toMatchObject({ status: 'found', entity: { id: id(1) } });
    expect(find(id(1).toUpperCase())).toMatchObject({ status: 'found' });
  });

  it('finds a view by its exact name only', () => {
    const find = resolver();
    expect(find('Open bugs')).toMatchObject({ status: 'found', entity: { id: id(1) } });
    expect(find('open bugs')).toEqual({ status: 'notFound' });
  });

  it('is ambiguous when two views share a name, ordered by id', () => {
    const found = resolver()('Roadmap');
    expect(found.status).toBe('ambiguous');
    expect(found.status === 'ambiguous' && found.candidates.map((c) => c.id)).toEqual([
      id(2),
      id(3),
    ]);
  });

  it('finds nothing for an unknown id or an empty name', () => {
    const find = resolver();
    expect(find(id(9))).toEqual({ status: 'notFound' });
    expect(find('  ')).toEqual({ status: 'notFound' });
  });
});
