// The pre-filled create URL on the client (SPEC-023 §3.9, PLAN-023 S26): what a link leaves for
// the composer to open with, the Markdown description turned into a document, and the "Copy
// pre-filled create issue URL" text. The parsing is `@surface/domain`'s `parsePrefillParams`; this
// file adds the editor (domain can't import it) and the hand-over from the route to `IssuesHost`.
import {
  parsePrefillParams,
  prefillNote,
  prefillUrl,
  type DocNodeJSON,
  type PrefillResult,
  type PrefillStore,
} from '@surface/domain';
import type { ContentAccess } from '@surface/sync-client';
import { docToMarkdown, markdownToDoc, validateDoc } from '@surface/editor/schema';
import { observable, runInAction } from 'mobx';
import {
  composerDescription,
  freshState,
  type ComposerState,
  type ComposerWorld,
} from './composer-model.js';
import type { CopyPlan } from './copy-actions.js';
import type { IssueFacts } from './issue-pickers.js';
import { descriptionOf } from './server-issue.js';

/** A link waiting for the composer: the query string and the team key of `/team/:key/new`. */
export interface PrefillRequest {
  readonly search: string;
  readonly teamKey: string | undefined;
}

// Observable, so `IssuesHost` opens the composer as soon as the replica is ready, even when the
// link was opened first. One request at a time: a newer link replaces an unopened older one.
const pending = observable.box<PrefillRequest | undefined>(undefined, { deep: false });

export const prefillRequest = {
  /** The route leaves the link here and moves on to the underlying page. */
  set(request: PrefillRequest): void {
    runInAction(() => {
      pending.set(request);
    });
  },
  /** The request, without taking it (for a reaction to read). */
  peek(): PrefillRequest | undefined {
    return pending.get();
  },
  /** Takes the request, once. */
  take(): PrefillRequest | undefined {
    const request = pending.get();
    runInAction(() => {
      pending.set(undefined);
    });
    return request;
  },
};

/** The parser's view of the composer's world, with the team a link falls back to. */
export function prefillStore(
  world: ComposerWorld,
  defaultTeamId: string | undefined,
): PrefillStore {
  return {
    me: world.me,
    defaultTeamId,
    teams: world.teams,
    members: world.members,
    statuses: world.statuses,
    labels: world.labels,
    users: world.users,
  };
}

/** A paragraph of plain text, for a description the Markdown parser's result can't be kept as. */
function plainDoc(text: string): DocNodeJSON {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

/** `/files/<uuid>` anywhere in text, in any case: what a plain-text fallback must not keep. */
const FILE_IN_TEXT = /\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Whether a link points at this server's `/files/…`: relative, or absolute on `origin`, in any
 * case, with encoded characters, a query or a fragment. Only a link on this server counts; one to
 * another site is an ordinary link.
 */
function isFileLink(href: string, origin: string): boolean {
  try {
    const absolute = /^[a-z][a-z0-9+.-]*:|^\/\//i.test(href);
    const url = new URL(href, origin === '' ? 'http://relative.invalid' : origin);
    if (absolute && url.origin.toLowerCase() !== origin.toLowerCase()) return false;
    let path = url.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      // keep the encoded path: it is checked as it stands
    }
    return /^\/+files(\/|$)/i.test(path);
  } catch {
    return false;
  }
}

/** Adjacent text with the same marks as one text node, as what was between them went. */
function mergeText(nodes: readonly DocNodeJSON[]): DocNodeJSON[] {
  const out: DocNodeJSON[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (
      last?.type === 'text' &&
      node.type === 'text' &&
      JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])
    ) {
      out[out.length - 1] = { ...last, text: `${last.text ?? ''}${node.text ?? ''}` };
    } else out.push(node);
  }
  return out;
}

/** A document without uploaded files (SPEC-023 §3.9 item 4, E23), and how many references went. */
export interface WithoutFiles {
  readonly doc: DocNodeJSON;
  readonly removed: number;
}

/**
 * `doc` without any uploaded-file image or chip, wherever it is nested, and without a link to this
 * server's `/files/…` (the label stays, as text). A paragraph, list item or other block this
 * leaves empty goes too, and a list item keeps an empty first paragraph when its own went, so the
 * document stays valid. Nothing is fetched: a file is never looked up, so the result is the same
 * whether it exists, is hidden or doesn't.
 */
export function docWithoutFiles(doc: DocNodeJSON, origin: string): WithoutFiles {
  let nodes = 0;
  const hrefs = new Set<string>();
  const strip = (node: DocNodeJSON): DocNodeJSON | null => {
    if (node.type === 'image' || node.type === 'file') {
      nodes++;
      return null;
    }
    let next = node;
    const marks = node.marks ?? [];
    const kept = marks.filter((mark) => {
      const href = mark.type === 'link' ? String(mark.attrs?.['href']) : undefined;
      if (href === undefined || !isFileLink(href, origin)) return true;
      hrefs.add(href);
      return false;
    });
    if (kept.length !== marks.length) {
      const { marks: _marks, ...rest } = node;
      next = kept.length === 0 ? rest : { ...rest, marks: kept };
    }
    if (next.content === undefined) return next;
    const children: DocNodeJSON[] = [];
    let firstGone = false;
    let anyGone = false;
    next.content.forEach((child, index) => {
      const stripped = strip(child);
      if (stripped === null) {
        anyGone = true;
        if (index === 0) firstGone = true;
      } else children.push(stripped);
    });
    const merged = mergeText(children);
    if (!anyGone) return { ...next, content: merged };
    if (merged.length === 0) return next.type === 'doc' ? { ...next, content: merged } : null;
    const item = next.type === 'listItem' || next.type === 'taskItem';
    return { ...next, content: item && firstGone ? [{ type: 'paragraph' }, ...merged] : merged };
  };
  const stripped = strip(doc);
  const empty: DocNodeJSON = { type: 'doc', content: [{ type: 'paragraph' }] };
  const result = stripped === null || (stripped.content ?? []).length === 0 ? empty : stripped;
  return { doc: result, removed: nodes + hrefs.size };
}

export interface PrefillDescription {
  readonly doc: DocNodeJSON | null;
  /** Uploaded files left out (never fetched, never named). */
  readonly files: number;
}

/**
 * The description of a link as a document (E23, SPEC-013 §4.4): converted as the API converts
 * Markdown, then **without uploaded files**: a link never brings in an image or file chip, so no
 * `GET /files/:id` is made and Create issue claims none (the user's decision, 2026-11-30). Any
 * other image becomes a link, and a link that isn't http, https or mailto becomes plain text. A
 * text the schema refuses (too deep) stays as plain text, with its `/files/<uuid>` removed. Null
 * `doc` when nothing is left.
 */
export function prefillDescription(markdown: string | null, origin = ''): PrefillDescription {
  if (markdown === null || markdown.trim() === '') return { doc: null, files: 0 };
  const stripped = docWithoutFiles(markdownToDoc(markdown), origin);
  const converted = validateDoc(stripped.doc);
  if (converted.ok) {
    return { doc: composerDescription(converted.doc), files: stripped.removed };
  }
  const files = markdown.match(FILE_IN_TEXT)?.length ?? 0;
  const plain = validateDoc(plainDoc(markdown.replace(FILE_IN_TEXT, '')));
  return { doc: plain.ok ? composerDescription(plain.doc) : null, files };
}

export interface PrefillSession {
  readonly state: ComposerState;
  /** "Not applied from the link: …", or undefined when everything applied. */
  readonly note: string | undefined;
}

/**
 * What the composer opens with for a link, against the replica only (never the server, so it works
 * offline and an invisible team reads like an unknown one). The team's saved draft isn't read: the
 * link's values win (§3.9 item 5). Undefined when the user can see no team.
 */
export function prefillSession(
  world: ComposerWorld,
  defaultTeamId: string | undefined,
  request: PrefillRequest,
  origin = '',
): PrefillSession | undefined {
  const result: PrefillResult = parsePrefillParams(
    request.search,
    prefillStore(world, defaultTeamId),
    request.teamKey,
  );
  if (result.teamId === undefined) return undefined;
  const description = prefillDescription(result.description, origin);
  const state: ComposerState = {
    ...freshState(world, result.teamId),
    title: result.title,
    description: description.doc,
    statusId: result.statusId,
    priority: result.priority,
    assigneeId: result.assigneeId,
    estimate: result.estimate,
    labelIds: [...result.labelIds],
  };
  // One entry for all the files, whatever their names or whether they exist (§3.9 item 4).
  const files =
    description.files === 0
      ? []
      : [`${String(description.files)} uploaded file${description.files === 1 ? '' : 's'}`];
  return { state, note: prefillNote([...result.dropped, ...files]) };
}

export const CREATE_URL_COPIED = 'Copied create issue URL';
export const CREATE_URL_DESCRIPTION_NOT_LOADED = "Copied without the description: it isn't loaded.";
export const CREATE_URL_NO_DESCRIPTION =
  "Copied without the description: it's too long for a link.";

/** What "Copy pre-filled create issue URL" copies for an issue (§3.9 item 6) and says. */
export function planCreateUrlCopy(
  world: ComposerWorld,
  facts: Pick<
    IssueFacts,
    'teamId' | 'title' | 'statusId' | 'priority' | 'assigneeId' | 'estimate' | 'labelIds'
  >,
  /** Markdown without uploaded files; null for none; undefined when it isn't loaded on this device. */
  description: string | null | undefined,
  origin: string,
): CopyPlan {
  const link = prefillUrl(
    {
      teamId: facts.teamId,
      title: facts.title,
      description: description ?? null,
      statusId: facts.statusId,
      priority: facts.priority,
      assigneeId: facts.assigneeId,
      estimate: facts.estimate,
      labelIds: facts.labelIds,
    },
    prefillStore(world, undefined),
    origin,
  );
  if (link === undefined) {
    return { ok: false, message: "That issue's team isn't available. Reload and try again." };
  }
  return {
    ok: true,
    text: link.url,
    message:
      description === undefined
        ? CREATE_URL_DESCRIPTION_NOT_LOADED
        : link.descriptionOmitted
          ? CREATE_URL_NO_DESCRIPTION
          : CREATE_URL_COPIED,
  };
}

/**
 * The issue's description as Markdown for the copy command, from what this device holds: only when
 * its content is `ready` (never a request), edits not yet sent included (the replica's rows), and
 * without uploaded files so a link never carries a file id. Undefined when it isn't loaded, null
 * for a loaded empty description; throws when a saved description can't be converted.
 */
export function loadedDescriptionMarkdown(
  content: Pick<ContentAccess, 'state' | 'rows'>,
  issueId: string,
  origin: string,
): string | null | undefined {
  if (content.state(issueId) !== 'ready') return undefined;
  const doc = descriptionOf(content.rows(issueId)['IssueContent'])?.doc;
  if (doc === undefined) return null;
  return docToMarkdown(docWithoutFiles(doc, origin).doc);
}
