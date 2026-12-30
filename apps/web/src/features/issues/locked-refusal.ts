// Typed text that a refusal would lose (SPEC-015 E1, E2; SPEC-045 §4.3): a description save
// refused because the issue was deleted or archived, access was lost, or someone else saved first
// rolls back, so its toast offers **Copy text** and stays until it is used or dismissed. Comments
// already do (SPEC-013 §3.1, `comments/actions.ts`).
import { isDocJson, OUTDATED_TEXT_MESSAGE, type DocNodeJSON } from '@surface/domain';
import type { ToastOptions } from '@surface/ui';
import { guardOffered } from './description-savers.js';

export interface CopyTextDeps {
  /** The document as Markdown. */
  readonly markdownOf: (doc: DocNodeJSON) => string;
  readonly copy: (text: string) => Promise<boolean>;
  /** Raises the offer again when the copy failed: the action has closed it. */
  readonly show: (options: ToastOptions) => unknown;
}

/** The danger toast for a description that wasn't saved, with **Copy text**. */
export function refusedTextToast(
  message: string,
  doc: DocNodeJSON | undefined,
  deps: CopyTextDeps,
): ToastOptions {
  if (doc === undefined) return { tone: 'danger', message };
  const text = deps.markdownOf(doc);
  // One toast per message and text: two different texts never replace each other.
  const id = `kept-text:${message}:${text}`;
  guardOffered(id);
  const options: ToastOptions = {
    id,
    tone: 'danger',
    message,
    // Until the user acts: the text is only here.
    duration: Infinity,
    action: {
      label: 'Copy text',
      onAction: () => {
        void deps.copy(text).then((ok) => {
          if (ok) return;
          deps.show(options);
          deps.show({ tone: 'danger', message: "Couldn't copy the text." });
        });
      },
    },
  };
  return options;
}

/** The description of a queued `issue.updateDescription` the shell reports after a reload. */
export function refusedDescription(op: string, input: unknown): DocNodeJSON | undefined {
  if (op !== 'issue.updateDescription' || typeof input !== 'object' || input === null) {
    return undefined;
  }
  const description: unknown = Reflect.get(input, 'description');
  return isDocJson(description) ? description : undefined;
}

/** The text of a `draft.save` refused because this app is too old: nothing else keeps it. */
export function refusedDraftText(
  op: string,
  input: unknown,
  message: string,
): DocNodeJSON | undefined {
  if (op !== 'draft.save' || message !== OUTDATED_TEXT_MESSAGE) return undefined;
  if (typeof input !== 'object' || input === null) return undefined;
  const data: unknown = Reflect.get(input, 'data');
  if (typeof data !== 'object' || data === null) return undefined;
  const text: unknown = Reflect.get(data, 'text') ?? Reflect.get(data, 'description');
  return isDocJson(text) ? text : undefined;
}
