// How a template fills the composer (SPEC-044 §3.1). Pure and on plain values, so the package
// boundary holds. A field is **free** while the person hasn't changed it and it is empty; only free
// fields are filled, so nothing typed or chosen is ever overwritten.
import { type DocNodeJSON, sameDocJson } from './doc.js';
import type { TemplateData } from './template.js';

export interface TemplateFields {
  readonly title: string;
  readonly description: DocNodeJSON | null;
  readonly statusId: string | null;
  readonly priority: number;
  readonly assigneeId: string | null;
  readonly labelIds: readonly string[];
  readonly estimate: number | null;
  readonly projectId?: string | null;
}

export type TemplateField = keyof TemplateData;

export const TEMPLATE_FIELDS: readonly TemplateField[] = [
  'title',
  'description',
  'statusId',
  'priority',
  'assigneeId',
  'labelIds',
  'estimate',
  'projectId',
];

/** What the template put in, so it can be taken out again. */
export type TemplateFilled = Partial<TemplateData>;

const EMPTY = {
  title: '',
  description: null,
  statusId: null,
  priority: 0,
  assigneeId: null,
  labelIds: [],
  estimate: null,
  projectId: null,
} satisfies TemplateData;

function same(field: TemplateField, a: unknown, b: unknown): boolean {
  if (field === 'description') return sameDocJson(a ?? null, b ?? null);
  if (field === 'labelIds') {
    const left = Array.isArray(a) ? a : [];
    const right = Array.isArray(b) ? b : [];
    return left.length === right.length && left.every((id) => right.includes(id));
  }
  if (field === 'title') return a === b;
  return (a ?? null) === (b ?? null);
}

function isEmpty(field: TemplateField, value: unknown): boolean {
  if (field === 'title') return typeof value !== 'string' || value.trim() === '';
  return same(field, value, EMPTY[field]);
}

/** The fields a change of the composer touched: what the person set. */
export function touchedFields(before: TemplateFields, after: TemplateFields): TemplateField[] {
  return TEMPLATE_FIELDS.filter((field) => !same(field, before[field], after[field]));
}

/** Fills each field the template sets that is still free. */
export function fillFromTemplate<S extends TemplateFields>(
  state: S,
  data: TemplateData,
  touched: ReadonlySet<TemplateField>,
): { readonly state: S; readonly filled: TemplateFilled } {
  const filled: Record<string, unknown> = {};
  for (const field of TEMPLATE_FIELDS) {
    if (touched.has(field) || !isEmpty(field, state[field]) || isEmpty(field, data[field])) continue;
    filled[field] = data[field];
  }
  return { state: { ...state, ...filled }, filled: filled as TemplateFilled };
}

/** Empties each field the template filled and the person hasn't changed since. */
export function clearTemplate<S extends TemplateFields>(
  state: S,
  filled: TemplateFilled,
  touched: ReadonlySet<TemplateField>,
): S {
  const cleared: Record<string, unknown> = {};
  for (const field of TEMPLATE_FIELDS) {
    if (!(field in filled) || touched.has(field)) continue;
    if (same(field, state[field], filled[field])) cleared[field] = EMPTY[field];
  }
  return { ...state, ...cleared };
}
