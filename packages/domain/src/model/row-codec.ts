/**
 * Fields left off a row while they are null (ADR-0050; sync-protocol §2): they cost no bytes on
 * the wire, in `sync_log` or in client storage. A model declares them with `omittedWhenNull()`.
 * `encodeRow` is the one encode step and `fillOmitted` the one decode step, so nothing outside
 * them ever reads such a field as `undefined`. A row always travels whole, so an absent field
 * means null, never "unchanged".
 */
export interface OmittingModel {
  readonly omittedWhenNull: readonly string[];
}

/** `row` without the model's omitted fields that are null. */
export function encodeRow<R extends Readonly<Record<string, unknown>>>(
  model: OmittingModel,
  row: R,
): R {
  const drop = model.omittedWhenNull.filter((field) => field in row && row[field] == null);
  if (drop.length === 0) return row;
  const out = { ...row };
  for (const field of drop) Reflect.deleteProperty(out, field);
  return out;
}

/** `row` with every omitted field present, null where it was left out. */
export function fillOmitted<R extends Readonly<Record<string, unknown>>>(
  model: OmittingModel,
  row: R,
): R {
  const missing = model.omittedWhenNull.filter((field) => row[field] === undefined);
  if (missing.length === 0) return row;
  return { ...row, ...Object.fromEntries(missing.map((field) => [field, null])) };
}
