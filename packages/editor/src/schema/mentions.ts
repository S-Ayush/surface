/**
 * Mentions inside a stored document (SPEC-041 §4): the node's attribute rules, the `surface:`
 * address Markdown writes them as, and what a save reads from them. Headless, and it imports no
 * part of the schema, so the schema's own extensions can use it.
 */
import {
  MENTION_FALLBACK_LABEL,
  MENTION_KINDS,
  MENTIONED_MAX,
  type DocNodeJSON,
  type MentionKind,
  type MentionRef,
} from '@surface/domain';

const MENTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MENTION_HREF = /^surface:([a-z]+)\/([0-9A-Fa-f-]{36})$/;

export function isMentionKind(value: unknown): value is MentionKind {
  return MENTION_KINDS.some((kind) => kind === value);
}

/** A lowercase UUID, the only form a document stores. */
export function isMentionId(value: unknown): value is string {
  return typeof value === 'string' && MENTION_ID.test(value);
}

/** A mention node's attributes as a mention, or null when they aren't one. */
export function mentionRefOf(
  attrs: Readonly<Record<string, unknown>> | undefined,
): MentionRef | null {
  const kind = attrs?.['kind'];
  const id = attrs?.['id'];
  return isMentionKind(kind) && isMentionId(id) ? { kind, id } : null;
}

/** The label of a mention nothing has resolved: it says only what kind of thing it names. */
export function mentionFallback(attrs: Readonly<Record<string, unknown>> | undefined): string {
  const kind = attrs?.['kind'];
  return isMentionKind(kind) ? MENTION_FALLBACK_LABEL[kind] : '';
}

/** `surface:issue/<uuid>`, the Markdown address of a mention (§4.3). */
export function mentionHref(mention: MentionRef): string {
  return `surface:${mention.kind}/${mention.id}`;
}

/** The mention a Markdown link address names, or null for any other shape (it stays text). */
export function mentionOfHref(href: string): MentionRef | null {
  const match = MENTION_HREF.exec(href);
  return match === null ? null : mentionRefOf({ kind: match[1], id: match[2]?.toLowerCase() });
}

/** Every distinct mention of a document, of every kind, in document order. */
export function docMentions(doc: DocNodeJSON): MentionRef[] {
  const found = new Map<string, MentionRef>();
  const visit = (node: DocNodeJSON) => {
    if (node.type === 'mention') {
      const mention = mentionRefOf(node.attrs);
      if (mention !== null) found.set(mentionHref(mention), mention);
    }
    node.content?.forEach(visit);
  };
  visit(doc);
  return [...found.values()];
}

/**
 * The people `after` mentions and `before` didn't, in document order, at most 50 (§4.4, E-9).
 * `isKnown` drops ids that name no user before the cap counts them.
 */
export function newUserMentions(
  before: DocNodeJSON | undefined,
  after: DocNodeJSON,
  isKnown: (userId: string) => boolean = () => true,
): string[] {
  const users = (doc: DocNodeJSON) =>
    docMentions(doc)
      .filter((mention) => mention.kind === 'user')
      .map((mention) => mention.id);
  const had = new Set(before === undefined ? [] : users(before));
  return users(after)
    .filter((id) => !had.has(id) && isKnown(id))
    .slice(0, MENTIONED_MAX);
}

/** `json` with no marks on its mention nodes (§4.1). Anything that isn't a node passes through. */
export function withoutMentionMarks(json: unknown): unknown {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return json;
  const node: Record<string, unknown> = { ...json };
  if (node['type'] === 'mention') delete node['marks'];
  const content = node['content'];
  if (Array.isArray(content)) node['content'] = content.map(withoutMentionMarks);
  return node;
}
