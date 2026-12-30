/** The operation's input and resolved references as a `TemplateChange` (ids only). */
import type { ResolvedRefs } from '@surface/domain';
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

export function templateChange(refs: ResolvedRefs, input: ChangeInput): TemplateChange {
  const id = (value: string | null | undefined, key: string) =>
    value === undefined ? undefined : value === null ? null : refId(refs[key]);
  const labels = refs['labels'];
  return {
    title: input.title,
    description: input.description === undefined ? undefined : templateDocument(input.description),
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
