// SPEC-041 §4.5: a stored document this app can't read is said to be so, never shown empty.
import type { DocNodeJSON } from '@surface/domain';
import { DOC_MESSAGES, validateDoc } from './schema/validate.js';

/**
 * Problems that leave every part of a document known to the schema, so the editor holds it in
 * full. Anything else (an unknown node, mark or attribute, a source that isn't allowed) means
 * editing it here would drop or load something.
 */
const SHOWABLE: ReadonlySet<string> = new Set([
  DOC_MESSAGES.tooDeep,
  DOC_MESSAGES.tooManyFiles,
  DOC_MESSAGES.brokenText,
]);

/** The document the editor may hold for `value`, or null when it can't hold all of it. */
export function editableDoc(value: DocNodeJSON): DocNodeJSON | null {
  const result = validateDoc(value);
  if (result.ok) return result.doc;
  return result.problems.every((problem) => SHOWABLE.has(problem.message)) ? value : null;
}

export const UNREADABLE_DOC_MESSAGE =
  "This text has content your copy of Surface can't show, so you can't edit it here. Reload the page.";
