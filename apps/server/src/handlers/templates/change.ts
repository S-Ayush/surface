/** The operation's input and resolved references as a `TemplateChange` (ids only). */
import type { HandlerContext } from '../../executor/context.js';
import { linkMentions } from '../../mentions/link.js';
import { linkLookup } from '../../mentions/lookups.js';
import { refId } from './access.js';
import { templateDocument, type TemplateChange } from './core.js';

export interface ChangeInput {
  readonly title?: string | undefined;
  readonly description?: string | object | null | undefined;
  readonly status?: string | null | undefined;
  readonly priority?: number | undefined;
  readonly assignee?: string | null | undefined;
  readonly labels?: readonly string[] | null | undefined;
  readonly estimate?: number | null | undefined;
  readonly project?: string | null | undefined;
}

export async function templateChange(
  ctx: Pick<HandlerContext, 'tx' | 'actor' | 'refs'>,
  input: ChangeInput,
): Promise<TemplateChange> {
  const { refs } = ctx;
  const id = (value: string | null | undefined, key: string) =>
    value === undefined ? undefined : value === null ? null : refId(refs[key]);
  const labels = refs['labels'];
  let description =
    input.description === undefined ? undefined : templateDocument(input.description);
  // Plain `@handle` and `ENG-42` in Markdown, as an issue's description is read (SPEC-041 §4.3).
  if (description && typeof input.description === 'string') {
    description = await linkMentions(description, linkLookup(ctx));
  }
  return {
    title: input.title,
    description,
    statusId: id(input.status, 'status'),
    priority: input.priority,
    assigneeId: id(input.assignee, 'assignee'),
    labelIds:
      input.labels === undefined
        ? undefined
        : [...new Set(labels !== undefined && !('id' in labels) ? labels.map((l) => l.id) : [])],
    estimate: input.estimate,
    projectId: id(input.project, 'project'),
  };
}
