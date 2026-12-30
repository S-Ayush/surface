// The `template.create` input for a set of values: what is unset is left out.
import { uuidv7, type DocNodeJSON, type TemplateData } from '@surface/domain';
import type { InputOf, templateCreate } from '@surface/operations';

/** A stored document as the operations take editor JSON. */
export const docInput = (doc: DocNodeJSON) => ({ ...doc, type: 'doc' as const });

export function createTemplateInput(
  team: string,
  name: string,
  note: string,
  data: TemplateData,
): InputOf<typeof templateCreate> {
  return {
    id: uuidv7(),
    team,
    name,
    note,
    title: data.title,
    ...(data.description === null ? {} : { description: docInput(data.description) }),
    ...(data.statusId === null ? {} : { status: data.statusId }),
    priority: data.priority,
    ...(data.assigneeId === null ? {} : { assignee: data.assigneeId }),
    labels: [...data.labelIds],
    ...(data.estimate === null ? {} : { estimate: data.estimate }),
    ...(data.projectId === null ? {} : { project: data.projectId }),
  };
}
