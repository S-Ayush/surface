// Issue templates (SPEC-044 §4): the limits, `TemplateData` and its tolerant reader. Pure, shared
// by the operations, the server and the composer.
import { z } from 'zod';
import {
  docJsonBytes,
  isDocJson,
  MENTION_FALLBACK_LABEL,
  MENTION_KINDS,
  type DocNodeJSON,
  type MentionRef,
} from './doc.js';
import { ISSUE_LABEL_LIMIT, ISSUE_TITLE_MAX_LENGTH } from './issue.js';

export const TEMPLATE_NAME_MAX_LENGTH = 80;
export const TEMPLATE_NOTE_MAX_LENGTH = 255;
/** Templates are eager, so their text is kept small (SPEC-044 §4). */
export const TEMPLATE_DESCRIPTION_MAX_BYTES = 50 * 1024;
export const TEMPLATE_LIMIT = 50;

export const TEMPLATE_MESSAGES = {
  nameRequired: 'Template name is required, like Bug report',
  nameTaken: (teamKey: string, name: string) => `${teamKey} already has a template called ${name}.`,
  limit: `A team can have ${String(TEMPLATE_LIMIT)} templates.`,
  mention: 'A template can’t mention something its team can’t all see. Remove the mention.',
  deletedProject: 'That project was deleted. Choose another.',
  files: "Templates can't hold images or files yet. Use a link instead.",
  tooLong: 'The description is too long for a template. Keep it under 50 KB.',
  privateProject: "This project is private, so a public team's template can't use it.",
  status: "Choose a status of this template's team, not Triage or Duplicate.",
  label: "Choose labels of this template's team or the workspace.",
  exclusive: 'Choose at most one label from each exclusive group.',
  assignee: 'This person is not a member of the private team, so its template cannot assign them.',
  estimate: "This estimate is not on the team's scale.",
} as const;

const shape = {
  title: z.string().max(ISSUE_TITLE_MAX_LENGTH),
  description: z.custom<DocNodeJSON>(isDocJson).nullable(),
  statusId: z.uuid().nullable(),
  priority: z.int().min(0).max(4),
  assigneeId: z.uuid().nullable(),
  labelIds: z.array(z.uuid()).max(ISSUE_LABEL_LIMIT),
  estimate: z.int().nullable(),
  projectId: z.uuid().nullable(),
};

export const TemplateDataSchema = z.strictObject(shape);
export type TemplateData = z.infer<typeof TemplateDataSchema>;

export const EMPTY_TEMPLATE_DATA: TemplateData = Object.freeze({
  title: '',
  description: null,
  statusId: null,
  priority: 0,
  assigneeId: null,
  labelIds: [],
  estimate: null,
  projectId: null,
});

/** Reads stored data field by field, so one bad field never loses the rest (SPEC-044 §4). */
export function readTemplateData(value: unknown): TemplateData {
  const record: Readonly<Record<string, unknown>> =
    typeof value === 'object' && value !== null ? { ...value } : {};
  const read = <T>(schema: z.ZodType<T>, key: keyof TemplateData, fallback: T): T => {
    const parsed = schema.safeParse(record[key]);
    return parsed.success ? parsed.data : fallback;
  };
  return {
    title: read(shape.title, 'title', ''),
    description: read(shape.description, 'description', null),
    statusId: read(shape.statusId, 'statusId', null),
    priority: read(shape.priority, 'priority', 0),
    assigneeId: read(shape.assigneeId, 'assigneeId', null),
    labelIds: read(shape.labelIds, 'labelIds', []),
    estimate: read(shape.estimate, 'estimate', null),
    projectId: read(shape.projectId, 'projectId', null),
  };
}

const FILE_NODES: ReadonlySet<string> = new Set(['image', 'file']);

/** Whether a document holds an uploaded image or file, wherever it is nested (SPEC-044 D4). */
export function docHasFiles(doc: DocNodeJSON): boolean {
  return FILE_NODES.has(doc.type) || (doc.content ?? []).some(docHasFiles);
}

/** Why a validated description can't be a template's: a file in it, or too long. */
export function templateDescriptionProblem(doc: DocNodeJSON): string | undefined {
  if (docHasFiles(doc)) return TEMPLATE_MESSAGES.files;
  return docJsonBytes(doc) > TEMPLATE_DESCRIPTION_MAX_BYTES ? TEMPLATE_MESSAGES.tooLong : undefined;
}

/** Template names are unique per team, ignoring case. `selfId`: the template being renamed. */
export function templateNameTaken(
  others: readonly { readonly id: string; readonly name: string }[],
  name: string,
  selfId?: string,
): boolean {
  const wanted = name.toLowerCase();
  return others.some((t) => t.id !== selfId && t.name.toLowerCase() === wanted);
}

/** "Bug report (copy)", then "(copy 2)", within the name limit. */
export function copyTemplateName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? ' (copy)' : ` (copy ${String(n)})`;
    const candidate = `${name.slice(0, TEMPLATE_NAME_MAX_LENGTH - suffix.length).trimEnd()}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * The document with each mention `usable` refuses turned into the words for its kind, which name
 * nothing: the title of what it pointed at may be one the reader can't see (SPEC-044 §4).
 */
export function plainMentions(
  doc: DocNodeJSON,
  usable: (mention: MentionRef) => boolean,
): { readonly doc: DocNodeJSON; readonly replaced: number } {
  let replaced = 0;
  const visit = (node: DocNodeJSON): DocNodeJSON => {
    if (node.type === 'mention') {
      const kind = MENTION_KINDS.find((k) => k === node.attrs?.['kind']);
      const id = node.attrs?.['id'];
      if (kind === undefined || typeof id !== 'string' || usable({ kind, id })) return node;
      replaced += 1;
      return {
        type: 'text',
        text: MENTION_FALLBACK_LABEL[kind],
        ...(node.marks === undefined ? {} : { marks: node.marks }),
      };
    }
    return node.content === undefined ? node : { ...node, content: node.content.map(visit) };
  };
  const out = visit(doc);
  return { doc: replaced === 0 ? doc : out, replaced };
}
