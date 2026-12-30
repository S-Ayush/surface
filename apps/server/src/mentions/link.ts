/**
 * Plain `@handle` and `ENG-42` in Markdown input (SPEC-041 §4.3; AC-8, E-6): finding them in a
 * converted document and putting mention nodes where they name something. Pure: what a name or an
 * identifier stands for is the caller's lookup, made with the actor's own access, and whatever it
 * doesn't answer stays as typed, so an invisible issue reads like one that doesn't exist.
 */
import {
  DISPLAY_NAME_MAX_LENGTH,
  parseIssueRef,
  type DocNodeJSON,
  type MentionRef,
} from '@surface/domain';

/**
 * Distinct names, and distinct identifiers, looked up for one document. Past it, further ones stay
 * text (§4.3), so one request can't ask the database about an unbounded list.
 */
export const LINK_KEYS_MAX = 500;
/** Sentence punctuation a full-length name can still be followed by (`@ana...`). */
const TRAILING_MAX = 3;

export interface LinkLookup {
  /** Active users by display name; keys and names are lower case. */
  users(names: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Issues the actor can see, by identifier in upper case (`ENG-42`). */
  issues(identifiers: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** `@` at a word boundary: not after a letter, a digit or what an address or path is made of. */
const HANDLE = /(?<![\p{L}\p{N}_@./\\-])@([A-Za-z0-9][A-Za-z0-9._-]*)(?![\p{L}\p{N}_@-])/gu;
const IDENTIFIER =
  /(?<![\p{L}\p{N}_@./\\-])[A-Za-z][A-Za-z0-9]{0,9}-[0-9]{1,10}(?![\p{L}\p{N}_-]|[./][\p{L}\p{N}])/gu;
/**
 * A bare address stays text (`linkify` is off), and nothing inside it is a mention. The lookbehind
 * starts it only where a run of scheme characters starts: otherwise a long word is rescanned from
 * every letter of it.
 */
const ADDRESS = /(?<![A-Za-z0-9+.-])[A-Za-z0-9+.-]+:\/\/\S+/g;

const TEXT_BLOCKS = new Set(['paragraph', 'heading']);

interface Match {
  readonly start: number;
  /** The spellings it could be, longest first: `@ana.` is `ana.` or `ana`. */
  readonly options: readonly { readonly end: number; readonly key: string }[];
  readonly kind: 'user' | 'issue';
}

/**
 * The names a run after `@` could mean, longest first, never longer than a display name can be. A
 * run too long to be a name and its punctuation is none, so the work per `@` is bounded.
 */
function handleOptions(run: string, at: number): Match['options'] {
  if (run.length > DISPLAY_NAME_MAX_LENGTH + TRAILING_MAX) return [];
  const options: { end: number; key: string }[] = [];
  for (let length = run.length; length > 0; length -= 1) {
    if (length <= DISPLAY_NAME_MAX_LENGTH) {
      options.push({ end: at + 1 + length, key: run.slice(0, length).toLowerCase() });
    }
    if (!'._-'.includes(run.charAt(length - 1))) break;
  }
  return options;
}

function matchesIn(text: string): Match[] {
  const found: Match[] = [];
  for (const match of text.matchAll(HANDLE)) {
    const options = handleOptions(match[1] ?? '', match.index);
    if (options.length > 0) found.push({ start: match.index, options, kind: 'user' });
  }
  for (const match of text.matchAll(IDENTIFIER)) {
    const ref = parseIssueRef(match[0]);
    if (ref?.by !== 'identifier') continue;
    const end = match.index + match[0].length;
    const key = `${ref.key}-${String(ref.number)}`;
    found.push({ start: match.index, options: [{ end, key }], kind: 'issue' });
  }
  found.sort((a, b) => a.start - b.start);
  // Both lists are in text order, so one pass over the addresses is enough.
  const addresses = Array.from(text.matchAll(ADDRESS), (m) => ({
    from: m.index,
    to: m.index + m[0].length,
  }));
  let next = 0;
  return found.filter((match) => {
    while ((addresses[next]?.to ?? Infinity) <= match.start) next += 1;
    const address = addresses[next];
    return address === undefined || match.start < address.from;
  });
}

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

type Found = (match: Match) => { readonly end: number; readonly mention: MentionRef } | undefined;

/** The block's content with each match that names something, inside one plain text, replaced. */
function linkBlock(content: readonly DocNodeJSON[], find: Found): DocNodeJSON[] {
  const matches = matchesIn(blockText(content));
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

/** `doc` with every plain `@handle` and identifier that `lookup` answers made a mention. */
export async function linkMentions(doc: DocNodeJSON, lookup: LinkLookup): Promise<DocNodeJSON> {
  const names = new Set<string>();
  const identifiers = new Set<string>();
  mapBlocks(doc, (content) => {
    for (const match of matchesIn(blockText(content))) {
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
