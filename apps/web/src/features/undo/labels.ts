// The phrase that names an undo entry's action (SPEC-022 §3.6 item 5, D7): "set status of ENG-42
// to Todo", "set priority of 12 issues to High". The toasts say "Undo <phrase>." and "Redo
// <phrase>."; `Mod+K` titles read "Undo <phrase>". Pure: it reads the pre-state, so a status or
// assignee is named as the person saw it.
import { PRIORITIES } from '@surface/domain';
import type { InverseRead } from '@surface/operations';

type Fields = Readonly<Record<string, unknown>>;

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** `ENG-42`, or "the issue" when the pre-state does not hold it. */
function issueName(read: InverseRead, ref: unknown): string {
  const issue = typeof ref === 'string' ? read.get('Issue', ref) : undefined;
  const team = read.get('Team', text(issue?.['teamId']) ?? '');
  const key = text(team?.['key']);
  const number = issue?.['number'];
  return key !== undefined && typeof number === 'number' ? `${key}-${String(number)}` : 'the issue';
}

const issuesNoun = (count: number) => (count === 1 ? '1 issue' : `${String(count)} issues`);

/** How one field's change reads, as a function of what it changes ("ENG-42", "12 issues"). */
function fieldPhrase(
  field: string,
  value: unknown,
  read: InverseRead,
): ((on: string) => string) | undefined {
  switch (field) {
    case 'status': {
      const name = text(read.get('WorkflowStatus', plain(value))?.['name']) ?? plain(value);
      return (on) => `set status of ${on} to ${name}`;
    }
    case 'priority': {
      const label = PRIORITIES.find((p) => p.value === value)?.label ?? plain(value);
      return (on) => `set priority of ${on} to ${label}`;
    }
    case 'assignee': {
      if (value === null) return (on) => `remove the assignee of ${on}`;
      const name = text(read.get('User', plain(value))?.['displayName']);
      return (on) =>
        name === undefined ? `change the assignee of ${on}` : `assign ${on} to ${name}`;
    }
    case 'estimate':
      return value === null
        ? (on) => `remove the estimate of ${on}`
        : (on) => `set estimate of ${on} to ${plain(value)}`;
    case 'dueDate':
      return value === null
        ? (on) => `remove the due date of ${on}`
        : (on) => `set due date of ${on} to ${plain(value)}`;
    case 'title':
      return (on) => `rename ${on}`;
    case 'addLabels':
    case 'removeLabels':
      return (on) => `change labels of ${on}`;
    case 'position':
      return (on) => `move ${on}`;
    case 'cycle':
    case 'project':
    case 'milestone':
    case 'parent':
      return (on) => `change the ${field} of ${on}`;
    default:
      return undefined;
  }
}

/** The fields a patch changes, without the issue it names. */
const changed = (patch: Fields) => Object.keys(patch).filter((key) => key !== 'issue');

/** A number or string as text; anything else has no words. */
function plain(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** One phrase for a patch: the single field's phrase, else "update <on>". */
function patchPhrase(patch: Fields, read: InverseRead, on: string): string {
  const fields = changed(patch);
  const [only] = fields;
  const phrase =
    fields.length === 1 && only !== undefined ? fieldPhrase(only, patch[only], read) : undefined;
  return phrase === undefined ? `update ${on}` : phrase(on);
}

function asFields(input: unknown): Fields {
  return typeof input === 'object' && input !== null
    ? Object.fromEntries(Object.entries(input))
    : {};
}

/** The phrase for an action: the operation's name and its whole input. */
export function actionLabel(op: string, input: unknown, read: InverseRead): string {
  const fields = asFields(input);
  switch (op) {
    case 'issue.update':
      return patchPhrase(fields, read, issueName(read, fields['issue']));
    case 'issue.bulkUpdate': {
      const updates = Array.isArray(fields['updates']) ? fields['updates'] : [];
      const patches = updates.filter((p): p is Fields => typeof p === 'object' && p !== null);
      const [first] = patches;
      if (patches.length === 1 && first !== undefined) {
        return patchPhrase(first, read, issueName(read, first['issue']));
      }
      const on = issuesNoun(patches.length);
      // The same single change in every patch reads as one phrase; otherwise "update 12 issues".
      const keys = first === undefined ? [] : changed(first);
      const [key] = keys;
      const same =
        first !== undefined &&
        key !== undefined &&
        keys.length === 1 &&
        patches.every(
          (p) => changed(p).length === 1 && JSON.stringify(p[key]) === JSON.stringify(first[key]),
        );
      return same ? patchPhrase(first, read, on) : `update ${on}`;
    }
    case 'issue.delete':
      return `delete ${issueName(read, fields['issue'])}`;
    case 'issue.restore':
      return `restore ${issueName(read, fields['issue'])}`;
    case 'issue.bulkDelete':
    case 'issue.bulkRestore': {
      const issues = Array.isArray(fields['issues']) ? fields['issues'] : [];
      const verb = op === 'issue.bulkDelete' ? 'delete' : 'restore';
      return issues.length === 1
        ? `${verb} ${issueName(read, issues[0])}`
        : `${verb} ${issuesNoun(issues.length)}`;
    }
    case 'issue.bulkCreate': {
      const titles = Array.isArray(fields['titles']) ? fields['titles'] : [];
      return `create ${issuesNoun(titles.length)}`;
    }
    case 'relation.create': {
      const from = issueName(read, fields['issue']);
      const to = issueName(read, fields['target']);
      if (fields['type'] === 'blocks') return `mark ${from} as blocking ${to}`;
      if (fields['type'] === 'blocked_by') return `mark ${from} as blocked by ${to}`;
      if (fields['type'] === 'duplicate') return `mark ${from} as a duplicate of ${to}`;
      return `relate ${from} to ${to}`;
    }
    case 'relation.delete':
      return `remove the relation between ${issueName(read, fields['issue'])} and ${issueName(read, fields['target'])}`;
    case 'attachment.delete': {
      const title = text(read.get('Attachment', String(fields['attachment']))?.['title']);
      return title === undefined ? 'remove the attachment' : `remove the attachment ${title}`;
    }
    case 'document.update':
    case 'document.delete':
    case 'document.restore': {
      const title = text(read.get('Document', String(fields['document']))?.['title']);
      const verb = op.slice('document.'.length);
      return title ? `${verb} ${title}` : `${verb} the document`;
    }
    case 'resourceLink.update':
    case 'resourceLink.delete': {
      const title = text(read.get('ResourceLink', String(fields['link']))?.['title']);
      const verb = op === 'resourceLink.update' ? 'edit' : 'remove';
      return title ? `${verb} the link ${title}` : `${verb} the link`;
    }
    case 'template.update':
    case 'template.delete': {
      const name = text(read.get('Template', String(fields['template']))?.['name']);
      const verb = op === 'template.delete' ? 'delete' : 'edit';
      return `${verb} the template${name === undefined ? '' : ` ${name}`}`;
    }
    case 'subscription.set': {
      const issue = issueName(read, fields['issue']);
      return fields['subscribed'] === false ? `unsubscribe from ${issue}` : `subscribe to ${issue}`;
    }
    default:
      return 'the last change';
  }
}
