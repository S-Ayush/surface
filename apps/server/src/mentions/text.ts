/**
 * What a save reads from the mentions of its document (SPEC-041 §4.2, §4.4): the search text, with
 * people as `@displayName` and nothing for the other kinds (so a public comment is never found
 * through a private issue's identifier), and the newly mentioned people for the event.
 */
import type { DocNodeJSON, MentionLabel } from '@surface/domain';
import { docMentions, docToText, newUserMentions } from '@surface/editor/schema';

export interface UserNames {
  /** The display names of the ids that are users, active or not. */
  userNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export interface MentionFacts {
  readonly searchText: string;
  /** Spread into the event's `data`: `mentioned` only when somebody is newly mentioned. */
  readonly data: { readonly mentioned?: string[] };
}

/** `before` is the stored document, or nothing for a new record. One query, none without people. */
export async function mentionFacts(
  users: UserNames,
  after: DocNodeJSON,
  before?: DocNodeJSON,
): Promise<MentionFacts> {
  const ids = docMentions(after)
    .filter((mention) => mention.kind === 'user')
    .map((mention) => mention.id);
  const names = ids.length > 0 ? await users.userNames(ids) : new Map<string, string>();
  const label: MentionLabel = ({ kind, id }) => {
    const name = kind === 'user' ? names.get(id) : undefined;
    return name === undefined ? undefined : `@${name}`;
  };
  const mentioned = newUserMentions(before, after, (id) => names.has(id));
  return {
    searchText: docToText(after, label),
    data: mentioned.length > 0 ? { mentioned } : {},
  };
}
