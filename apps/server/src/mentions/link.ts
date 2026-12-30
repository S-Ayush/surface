/**
 * Plain `@handle` and `ENG-42` in Markdown input (SPEC-041 §4.3; AC-8, E-6): finding them in a
 * converted document and putting mention nodes where they name something. Pure: what a name or an
 * identifier stands for is the caller's lookup, made with the actor's own access, and whatever it
 * doesn't answer stays as typed, so an invisible issue reads like one that doesn't exist.
 */
import {
  LITERAL_MARK,
  plainMentionsIn,
  type DocNodeJSON,
  type MentionRef,
  type PlainMention,
} from '@surface/domain';

/**
 * Distinct names, and distinct identifiers, looked up for one document. Past it, further ones stay
 * text (§4.3), so one request can't ask the database about an unbounded list.
 */
export const LINK_KEYS_MAX = 500;

export interface LinkLookup {
  /** Active users by display name; keys and names are lower case. */
  users(names: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Issues the actor can see, by identifier in upper case (`ENG-42`). */
  issues(identifiers: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

const TEXT_BLOCKS = new Set(['paragraph', 'heading']);

/** One character per non-text inline node, so offsets line up and nothing matches across it. */
function blockText(content: readonly DocNodeJSON[]): string {
  return content
    .map((node) =>
      node.type === 'text' ? (node.text ?? '') : node.type === 'hardBreak' ? '\n' : '￼',
    )
    .join('');
}

const plain = (node: DocNodeJSON): boolean =>
  !(node.marks ?? []).some((mark) => mark.type === 'code' || mark.type === 'link');

type Found = (
  match: PlainMention,
) => { readonly end: number; readonly mention: MentionRef } | undefined;

/** The block's content with each match that names something, inside one plain text, replaced. */
function linkBlock(content: readonly DocNodeJSON[], find: Found): DocNodeJSON[] {
  const matches = plainMentionsIn(blockText(content));
  const out: DocNodeJSON[] = [];
  let offset = 0;
  // The first match that isn't behind the current node: both run in text order.
  let first = 0;
  for (const node of content) {
    const text = node.type === 'text' ? (node.text ?? '') : null;
    const start = offset;
    offset += text?.length ?? 1;
    if (text === null || !plain(node)) {
      out.push(node);
      continue;
    }
    let done = 0;
    const push = (to: number) => {
      if (to > done) out.push({ ...node, text: text.slice(done, to) });
    };
    while ((matches[first]?.start ?? Infinity) < start) first += 1;
    for (let i = first; i < matches.length; i += 1) {
      const match = matches[i];
      if (match === undefined || match.start - start >= text.length) break;
      const from = match.start - start;
      if (from < done) continue;
      const hit = find(match);
      if (hit === undefined || hit.end - start > text.length) continue;
      push(from);
      out.push({ type: 'mention', attrs: { kind: hit.mention.kind, id: hit.mention.id } });
      done = hit.end - start;
    }
    if (done === 0) out.push(node);
    else push(text.length);
  }
  return out;
}

function mapBlocks(
  node: DocNodeJSON,
  map: (content: readonly DocNodeJSON[]) => DocNodeJSON[],
): DocNodeJSON {
  if (node.content === undefined) return node;
  return {
    ...node,
    content: TEXT_BLOCKS.has(node.type)
      ? map(node.content)
      : node.content.map((child) => mapBlocks(child, map)),
  };
}

/** The document without the marks `markdownToDoc` left before what was escaped. */
function unmarked(node: DocNodeJSON): DocNodeJSON {
  const clean = (value: unknown): unknown =>
    typeof value === 'string' ? value.replaceAll(LITERAL_MARK, '') : value;
  return {
    ...node,
    ...(node.text === undefined ? {} : { text: node.text.replaceAll(LITERAL_MARK, '') }),
    ...(node.attrs === undefined
      ? {}
      : {
          attrs: Object.fromEntries(Object.entries(node.attrs).map(([k, v]) => [k, clean(v)])),
        }),
    ...(node.content === undefined ? {} : { content: node.content.map(unmarked) }),
  };
}

/**
 * `doc` with every plain `@handle` and identifier that `lookup` answers made a mention, and
 * without the marks of escaped ones. The same object when nothing changes.
 */
export async function linkMentions(doc: DocNodeJSON, lookup: LinkLookup): Promise<DocNodeJSON> {
  const linked = await link(doc, lookup);
  return JSON.stringify(linked).includes(LITERAL_MARK) ? unmarked(linked) : linked;
}

async function link(doc: DocNodeJSON, lookup: LinkLookup): Promise<DocNodeJSON> {
  const names = new Set<string>();
  const identifiers = new Set<string>();
  mapBlocks(doc, (content) => {
    for (const match of plainMentionsIn(blockText(content))) {
      const keys = match.kind === 'user' ? names : identifiers;
      for (const { key } of match.options) if (keys.size < LINK_KEYS_MAX) keys.add(key);
    }
    return [...content];
  });
  if (names.size === 0 && identifiers.size === 0) return doc;
  const users = names.size > 0 ? await lookup.users([...names]) : new Map<string, string>();
  const issues =
    identifiers.size > 0 ? await lookup.issues([...identifiers]) : new Map<string, string>();
  if (users.size === 0 && issues.size === 0) return doc;
  return mapBlocks(doc, (content) =>
    linkBlock(content, (match) => {
      for (const { end, key } of match.options) {
        const id = (match.kind === 'user' ? users : issues).get(key);
        if (id !== undefined) return { end, mention: { kind: match.kind, id } };
      }
      return undefined;
    }),
  );
}
