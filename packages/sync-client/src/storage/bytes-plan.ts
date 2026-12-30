/**
 * Replica sizes (SPEC-021 §5.4 item 3, ADR-0028): the bytes of the stored rows, per team and in
 * total, kept in `meta` so the plan of a multi-team view can tell what a stored team costs and
 * what room is left. Shared by the storage backends, so IndexedDB and memory count alike.
 *
 * A row counts as its UTF-8 JSON (`groups` included), the form `issue-size.test.ts` measures.
 * Only live rows of non-content models count: a tombstone is 0 bytes, and content rows are a cache
 * with its own eviction (SPEC-011 §5.4), not part of what SPEC-021 §5.4 plans against.
 *
 * `teamBytes[team]` holds the Issue rows and the eager children of the team whose `groups` name
 * `team:<id>`; every other eager model counts only in the total. A row is attributed from its own
 * fields, so a recount of the stored rows (`countBytes`) gives exactly what the writers kept.
 * An entry that reaches 0 is dropped from `meta`, so the saved entries alone can't tell a loaded
 * team with no rows from a team that is not stored. `bytesOf` answers that from `meta.teamThrough`.
 */
import { utf8Length } from '@surface/domain';
import type { ModelRow } from '@surface/domain/model';
import { encodeStored } from './row-storage.js';
import type { IssueShape, ReplicaBytes, StoredMeta, StoredRecord } from './types.js';
import { teamOf } from './types.js';

export interface ByteRules {
  /** False without an issue shape: team sizes can't be kept, so no sizes are reported at all. */
  readonly sized: boolean;
  readonly content: ReadonlySet<string>;
  /** The Issue model and its eager children: the models `teamBytes` attributes to a team. */
  readonly teamModels: ReadonlySet<string>;
}

export function byteRules(
  content: readonly { readonly model: string }[],
  shape: IssueShape | undefined,
): ByteRules {
  return {
    sized: shape !== undefined,
    content: new Set(content.map((ref) => ref.model)),
    teamModels:
      shape === undefined
        ? new Set()
        : new Set([shape.issue, ...shape.children.map((child) => child.model)]),
  };
}

/** The size of a stored row: its compact JSON in UTF-8. */
export function rowBytes(row: ModelRow): number {
  return utf8Length(JSON.stringify(row));
}

/** The team whose bytes a row counts in, if any. */
function teamOfRow(model: string, row: ModelRow, rules: ByteRules): string | undefined {
  if (!rules.teamModels.has(model)) return undefined;
  const team = teamOf(row);
  if (team === undefined) return undefined;
  const groups = row['groups'];
  // A row held only through `user:` groups (SPEC-011 §5.7) is not part of the team's size.
  if (Array.isArray(groups) && !groups.includes(`team:${team}`)) return undefined;
  return team;
}

interface Measure {
  readonly bytes: number;
  readonly team: string | undefined;
}

function measure(model: string, record: StoredRecord | undefined, rules: ByteRules): Measure {
  if (record?.row == null || rules.content.has(model)) return { bytes: 0, team: undefined };
  // As stored (ADR-0050), so a writer that holds the decoded row counts the same bytes.
  return {
    bytes: rowBytes(encodeStored(model, record.row)),
    team: teamOfRow(model, record.row, rules),
  };
}

/** The sizes a freshly cleared replica starts with. */
export function emptyBytes(): Pick<StoredMeta, 'bytesBuilt' | 'storedBytes' | 'teamBytes'> {
  return { bytesBuilt: true, storedBytes: 0, teamBytes: {} };
}

/** `meta` with the sizes `counts` and the marker. */
export function withBytes(
  meta: StoredMeta,
  counts: { readonly storedBytes: number; readonly teamBytes: Readonly<Record<string, number>> },
): StoredMeta {
  return {
    ...meta,
    bytesBuilt: true,
    storedBytes: counts.storedBytes,
    teamBytes: counts.teamBytes,
  };
}

/** Sizes counted from scratch over `records`: what a writer's running totals must equal. */
export function countBytes(
  records: Iterable<{ readonly model: string; readonly record: StoredRecord }>,
  rules: ByteRules,
): { storedBytes: number; teamBytes: Record<string, number> } {
  const ledger = new ByteLedger(emptyBytes(), rules);
  for (const { model, record } of records) ledger.replace(model, undefined, record);
  return ledger.counts();
}

/** Whether sizes are kept at all: without an issue shape they can't be (no team attribution). */
export function keepsBytes(rules: ByteRules): boolean {
  return rules.sized;
}

/**
 * The running totals of one write. Create it from the `meta` read inside the transaction, call
 * `replace` for every record the write changes (with the record it replaces, read in the same
 * transaction), then store `into(meta)` with the rows. A `meta` without the marker is left alone:
 * its rows are not counted yet and `buildBytes` counts them (PLAN-021 S10).
 */
export class ByteLedger {
  readonly #rules: ByteRules;
  readonly #active: boolean;
  #stored: number;
  readonly #teams: Record<string, number>;

  constructor(
    meta: Pick<StoredMeta, 'bytesBuilt' | 'storedBytes' | 'teamBytes'>,
    rules: ByteRules,
  ) {
    this.#rules = rules;
    this.#active = meta.bytesBuilt === true && rules.sized;
    this.#stored = meta.storedBytes ?? 0;
    this.#teams = { ...meta.teamBytes };
  }

  /** Whether this write keeps sizes (the replica has the marker and an issue shape). */
  get active(): boolean {
    return this.#active;
  }

  /** `after` replaces `before` (`undefined`: no record). */
  replace(model: string, before: StoredRecord | undefined, after: StoredRecord | undefined): void {
    if (!this.#active) return;
    this.#add(measure(model, before, this.#rules), -1);
    this.#add(measure(model, after, this.#rules), 1);
  }

  /**
   * The totals, never below zero. A negative figure means rows changed without their sizes (an
   * older app version in another tab writes rows and leaves `meta` alone); the saved figure is
   * clamped to 0 rather than reported, and the next recount after a bootstrap or a missing marker
   * puts it right. Clamping can hide that drift: it doesn't fix it.
   */
  counts(): { storedBytes: number; teamBytes: Record<string, number> } {
    const teamBytes: Record<string, number> = {};
    for (const [team, bytes] of Object.entries(this.#teams)) if (bytes > 0) teamBytes[team] = bytes;
    return { storedBytes: Math.max(0, this.#stored), teamBytes };
  }

  into(meta: StoredMeta): StoredMeta {
    return this.#active ? withBytes(meta, this.counts()) : meta;
  }

  #add({ bytes, team }: Measure, sign: 1 | -1): void {
    this.#stored += sign * bytes;
    if (team !== undefined) this.#teams[team] = (this.#teams[team] ?? 0) + sign * bytes;
  }
}

/**
 * The records of a write's models as read in its transaction, updated as the write plans changes,
 * so a record replaced twice in one write is counted once (`ByteLedger.replace` needs the record
 * it replaces).
 */
export class RecordView {
  readonly #byModel = new Map<string, Map<string, StoredRecord>>();
  readonly #read: (model: string) => readonly StoredRecord[];

  constructor(read: (model: string) => readonly StoredRecord[]) {
    this.#read = read;
  }

  get(model: string, id: string): StoredRecord | undefined {
    return this.#table(model).get(id);
  }

  set(model: string, record: StoredRecord): void {
    this.#table(model).set(record.id, record);
  }

  delete(model: string, id: string): void {
    this.#table(model).delete(id);
  }

  #table(model: string): Map<string, StoredRecord> {
    let table = this.#byModel.get(model);
    if (table === undefined) {
      table = new Map(this.#read(model).map((record) => [record.id, record]));
      this.#byModel.set(model, table);
    }
    return table;
  }
}

/** The sizes in `meta`, or `undefined` until they are built. */
/**
 * What a replica reports, from one read of `meta` (SPEC-021 §5.4 item 3, the user's decision of
 * 2026-11-30). A team's size is reported only while `meta.teamThrough` has it: its rows are then
 * complete and were saved with that cursor in one transaction, and removal drops both together.
 * A team that is loaded with no rows is reported as 0. Rows of a team held only through `user:`
 * (a kept issue) count in `storedBytes` but give that team no size. While a full bootstrap runs
 * (`state` is not `ready`) its teams have a cursor before their rows are saved, so none is reported.
 */
export function bytesOf(meta: StoredMeta | undefined, rules: ByteRules): ReplicaBytes | undefined {
  if (!rules.sized || meta?.bytesBuilt !== true) return undefined;
  const teamBytes: Record<string, number> = {};
  if (meta.state === 'ready') {
    for (const team of Object.keys(meta.teamThrough ?? {})) {
      teamBytes[team] = meta.teamBytes?.[team] ?? 0;
    }
  }
  return { storedBytes: meta.storedBytes ?? 0, teamBytes };
}
