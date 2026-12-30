/**
 * The sync registry (PLAN-002 S3): which models sync, how a server row becomes the row the
 * client holds, and the schema hash. Built from the shared model definitions in
 * `@surface/domain/model`, the same ones the client store uses, so the two can't drift: the
 * server's `schemaHash` is `computeSchemaHash` over the same definitions (sync-protocol §8).
 */
import { encodeRow, type ModelDef } from '@surface/domain/model';
import { computeSchemaHash } from '@surface/sync-protocol';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { toSnakeCase } from 'drizzle-orm/casing';
import {
  groupsOfIssueChild,
  isIssueChild,
  isModelName,
  SYNCED_MODELS,
  type ModelName,
} from './models.js';

/**
 * The client field a row's sync groups travel in. They go out cut to the groups of the
 * connection receiving them (SPEC-002 Q6), so a client never sees the id of a private team it
 * isn't in. A model that doesn't declare the field gets no groups.
 */
export const GROUPS_FIELD = 'groups';

export interface SyncModel {
  readonly name: ModelName;
  readonly def: ModelDef;
  /** The SQL table name. */
  readonly table: string;
  /** Client field → SQL column, for every declared field except `groups`. */
  readonly columns: ReadonlyMap<string, string>;
  /** Whether the table has `archived_at`; archived rows go out with `archived: true`. */
  readonly archivable: boolean;
  /**
   * `issue` for Issue, `child` for an **eager** issue child (SPEC-011 §5.1; SPEC-014's
   * Attachment): a bootstrap leaves out archived and deleted issues and their eager children, and a
   * partial bootstrap streams only these (§5.7). Content children (IssueContent, IssueHistory) are
   * not marked: `/sync/content` returns an archived or deleted issue's content (SPEC-015 §3.4).
   * `relation` for IssueRelation (SPEC-030 §5.1): a partial bootstrap streams it too, and it is
   * chosen by its groups alone, which name only teams whose audience may see both ends.
   */
  readonly issueRows?: 'issue' | 'child' | 'relation';
}

export interface SyncRegistry {
  readonly models: readonly SyncModel[];
  /** Models in the bootstrap (sync-protocol §2). */
  readonly eager: readonly SyncModel[];
  /** Content models, loaded per parent by `GET /sync/content` (sync-protocol §4.2). */
  readonly content: readonly SyncModel[];
  readonly schemaHash: string;
}

export interface RegistryOptions {
  /** Include engine fixtures (`DebugItem`): only for sync-engine tests (SPEC-002 Q8). */
  readonly includeFixtures: boolean;
}

/** Builds the registry and checks every declared field has a column. Throws naming the model. */
export function syncRegistry({ includeFixtures }: RegistryOptions): SyncRegistry {
  const models: SyncModel[] = [];
  for (const name of Object.keys(SYNCED_MODELS)) {
    if (!isModelName(name)) continue;
    const entry = SYNCED_MODELS[name];
    const problem = issueChildProblem(name, entry);
    if (problem !== undefined) throw new Error(problem);
    if (entry.fixture && !includeFixtures) continue;
    models.push(syncModel(name, entry.def, entry.table));
  }
  const parentProblem = contentParentProblem(models);
  if (parentProblem !== undefined) throw new Error(parentProblem);
  return {
    models,
    eager: models.filter((m) => m.def.load === 'eager'),
    content: models.filter((m) => m.def.load === 'content'),
    schemaHash: computeSchemaHash(models.map((m) => m.def)),
  };
}

/**
 * Why a `SYNCED_MODELS` entry is a malformed issue child, or `undefined` (SPEC-011 §5.1). The
 * repo trusts `issueChild: true` to take a child's team from its issue, and `groupsOfIssueChild`
 * trusts the repo to have done so, so an entry declares both or neither. A child also lists
 * `issueId` and `teamId` in `groupFields`, so `updateWhere` can't move it to another team.
 * Exported for tests.
 */
export function issueChildProblem(
  name: string,
  entry: Readonly<Record<string, unknown>>,
): string | undefined {
  const marked = entry['issueChild'] === true;
  if (marked !== (entry['groupsOf'] === groupsOfIssueChild)) {
    return marked
      ? `Synced model ${name} has issueChild: true, so its groupsOf must be groupsOfIssueChild.`
      : `Synced model ${name} uses groupsOfIssueChild, so it must declare issueChild: true, or its teamId would come from input.`;
  }
  const fields = entry['groupFields'];
  if (
    marked &&
    !(Array.isArray(fields) && fields.includes('issueId') && fields.includes('teamId'))
  ) {
    return `Issue child ${name} must list issueId and teamId in groupFields, so updateWhere can't move it to another team.`;
  }
  return undefined;
}

/**
 * Why a content model's parent can't be loaded from, or `undefined` (sync-protocol §2): the
 * parent must be a synced eager model of the same registry, since clients drop the content of a
 * parent they don't hold. `defineModel` has already checked the field is a uuid of the model.
 * Exported for tests.
 */
export function contentParentProblem(models: readonly SyncModel[]): string | undefined {
  for (const model of models) {
    const parent = model.def.parent;
    if (parent === undefined) continue;
    const owner = models.find((m) => m.name === parent.model);
    if (owner?.def.load !== 'eager') {
      return `Content model ${model.name} names parent ${parent.model}, which is not a synced eager model.`;
    }
  }
  return undefined;
}

/**
 * The models a server syncs: the production ones, plus the engine fixtures only when a test asks
 * (`startServer`'s `syncFixtures`), in every `NODE_ENV`; the web app syncs the production models
 * only (SPEC-002 Q8).
 */
export function serverSyncRegistry(options: { readonly syncFixtures?: boolean }): SyncRegistry {
  return syncRegistry({ includeFixtures: options.syncFixtures ?? false });
}

/** One model's registry entry. Exported for tests. */
export function syncModel(
  name: ModelName,
  def: ModelDef,
  table: (typeof SYNCED_MODELS)[ModelName]['table'],
): SyncModel {
  if (def.name !== name) {
    throw new Error(`Synced model ${name} has the definition of ${def.name}.`);
  }
  const tableColumns: Record<string, { name: string; keyAsName: boolean }> = getTableColumns(table);
  const columns = new Map<string, string>();
  for (const field of Object.keys(def.fields)) {
    if (field === GROUPS_FIELD) continue;
    const column = tableColumns[field];
    if (!column) {
      throw new Error(
        `${name}.${field} is declared in @surface/domain/model but ${getTableName(table)} has no such column.`,
      );
    }
    // Columns declared without a name are named by `casing: 'snake_case'` when Drizzle builds
    // SQL (drizzle.config.ts, the executor); `column.name` is then still the camelCase key.
    columns.set(field, column.keyAsName ? toSnakeCase(column.name) : column.name);
  }
  const issueRows =
    name === 'Issue'
      ? 'issue'
      : name === 'IssueRelation'
        ? 'relation'
        : isIssueChild(name) && def.load === 'eager'
          ? 'child'
          : undefined;
  return {
    name,
    def,
    table: getTableName(table),
    columns,
    archivable: Object.hasOwn(tableColumns, 'archivedAt'),
    ...(issueRows === undefined ? {} : { issueRows }),
  };
}

/**
 * The row a client receives, from values keyed by client field (as `bootstrap.ts` selects them,
 * or a `sync_log.data` row) and the row's sync groups. Declared fields only; instants as ISO
 * strings with milliseconds; `groups` = `rowGroups` cut to `visible`. Encoded for the wire: the
 * fields a model omits when null are left out (ADR-0050).
 */
export function clientRow(
  model: SyncModel,
  row: Readonly<Record<string, unknown>>,
  rowGroups: unknown,
  visible: ReadonlySet<string>,
): { readonly id: string; readonly [field: string]: unknown } {
  const id = row['id'];
  if (typeof id !== 'string') throw new Error(`${model.name} row without an id`);
  const out: Record<string, unknown> = {};
  for (const field of Object.keys(model.def.fields)) {
    if (field === GROUPS_FIELD) {
      out[field] = Array.isArray(rowGroups) ? rowGroups.filter((g) => visible.has(String(g))) : [];
    } else {
      const value = row[field];
      out[field] = value instanceof Date ? value.toISOString() : value;
    }
  }
  return { ...encodeRow(model.def, out), id };
}
