/**
 * The form a row rests in (ADR-0050): the fields its model omits when null are not stored, and
 * are null again on every read. Storage knows models by name; a model it doesn't know, such as a
 * test's, omits nothing.
 */
import { encodeRow, fillOmitted, PRODUCTION_MODELS, type ModelRow } from '@surface/domain/model';
import type { StoredRecord } from './types.js';

const MODELS = new Map<string, { readonly omittedWhenNull: readonly string[] }>(
  PRODUCTION_MODELS.map((model) => [model.name, model]),
);
const NONE = { omittedWhenNull: [] };

export function encodeStored(model: string, row: ModelRow): ModelRow {
  return encodeRow(MODELS.get(model) ?? NONE, row);
}

export function encodeRecord(model: string, record: StoredRecord): StoredRecord {
  return record.row === null ? record : { ...record, row: encodeStored(model, record.row) };
}

export function decodeRecord(model: string, record: StoredRecord): StoredRecord {
  if (record.row === null) return record;
  return { ...record, row: fillOmitted(MODELS.get(model) ?? NONE, record.row) };
}
