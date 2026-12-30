/**
 * A recording connection that answers each `select` from small tables of camelCase rows, and a
 * repo that records its writes, for the notification checks' unit tests. It applies no `where`:
 * the tests give the rows the database would return, and read the SQL for the conditions.
 */
import type { TransactionRepo } from '../../src/sync/repo.js';
import { recordingDb } from './scripted-db.js';

export function notificationDb(tables: Record<string, Record<string, unknown>[]> = {}) {
  const { db, statements } = recordingDb((text) => {
    const match = /^select ([\s\S]+?) from "(\w+)"/.exec(text);
    if (match?.[1] === undefined || match[2] === undefined) return [];
    const columns = match[1].split(', ').map((column) => {
      const name = [...column.matchAll(/"(\w+)"/g)].at(-1)?.[1] ?? column;
      return name.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
    });
    return (tables[match[2]] ?? []).map((row) => columns.map((column) => row[column] ?? null));
  });
  const writes: [string, ...unknown[]][] = [];
  const record =
    (action: string) =>
    (...args: unknown[]) => {
      writes.push([action, ...args]);
      return Promise.resolve([]);
    };
  const repo = {
    insert: record('insert'),
    update: record('update'),
    updateWhere: record('updateWhere'),
    deleteWhere: record('deleteWhere'),
  } as unknown as TransactionRepo;
  return { db, repo, statements, writes };
}
