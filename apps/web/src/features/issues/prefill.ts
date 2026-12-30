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
import type { ModelRow } from '@surface/domain/model';
import type { ContentAccess } from '@surface/sync-client';
import { docToMarkdown, markdownToDoc, validateDoc } from '@surface/editor/schema';
import { observable, runInAction } from 'mobx';
import {
  composerDescription,
  freshState,
  type ComposerState,
  type ComposerWorld,
} from './composer-model.js';
import { applyTemplate, type AppliedTemplate } from '../templates/use/apply.js';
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

/** `/files/<uuid>` at the end of a buffer, in any case: what `removeFileReferences` checks after each character. */
const FILE_AT_END = /\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_REFERENCE_LENGTH = '/files/'.length + 36;

/**
 * `text` without any `/files/<uuid>` (any case), including one that only appears once another is
 * removed (`/files/` + `/files/<U1>` + `<U2>`), and how many were removed. One pass over a buffer
 * that is checked at its end, so hostile text can't make it slow.
 */
export function removeFileReferences(text: string): { text: string; removed: number } {
  const out: string[] = [];
  let removed = 0;
  for (const unit of text) {
    out.push(unit);
    // Only a hex digit can end a reference, and a reference is plain ASCII of fixed length.
    if (out.length < FILE_REFERENCE_LENGTH || !/[0-9a-f]/i.test(unit)) continue;
    if (FILE_AT_END.test(out.slice(-FILE_REFERENCE_LENGTH).join(''))) {
      out.length -= FILE_REFERENCE_LENGTH;
      removed++;
    }
  }
  return { text: out.join(''), removed };
}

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
 * `doc` without any uploaded-file image or chip, wherever it is nested, and (a plan choice, the
 * safer reading of the user's "Links never bring in uploaded files") without a link to this
 * server's `/files/…`, whose label stays as text. A paragraph, list item or other block this
 * leaves empty goes too, and a list item keeps an empty first paragraph when its own went, so the
 * document stays valid. Nothing is fetched: a file is never looked up, so the result is the same
 * whether it exists, is hidden or doesn't.
 */
export function docWithoutFiles(doc: DocNodeJSON, origin: string): WithoutFiles {
  // What counts, one way for every kind: each image, each file chip, and each link to this
  // server's `/files/…` (even one with no valid id); the pieces of one link next to each other
  // (a bold part inside it) are one link.
  let removed = 0;
  const fileLinkOf = (node: DocNodeJSON): string | undefined => {
    for (const mark of node.marks ?? []) {
      const href = mark.type === 'link' ? String(mark.attrs?.['href']) : undefined;
      if (href !== undefined && isFileLink(href, origin)) return href;
    }
    return undefined;
  };
  const strip = (node: DocNodeJSON): DocNodeJSON | null => {
    if (node.type === 'image' || node.type === 'file') {
      removed++;
      return null;
    }
    let next = node;
    const marks = node.marks ?? [];
    const kept = marks.filter((mark) => {
      const href = mark.type === 'link' ? String(mark.attrs?.['href']) : undefined;
      return href === undefined || !isFileLink(href, origin);
    });
    if (kept.length !== marks.length) {
      const { marks: _marks, ...rest } = node;
      next = kept.length === 0 ? rest : { ...rest, marks: kept };
    }
    if (next.content === undefined) return next;
    const children: DocNodeJSON[] = [];
    let firstGone = false;
    let anyGone = false;
    let previousLink: string | undefined;
    next.content.forEach((child, index) => {
      const link = fileLinkOf(child);
      if (link !== undefined && link !== previousLink) removed++;
      previousLink = link;
      const stripped = strip(child);
      if (stripped === null) {
        anyGone = true;
        if (index === 0) firstGone = true;
      } else children.push(stripped);
    });
    const merged = mergeText(children);
    if (!anyGone) return { ...next, content: merged };
    // The converter puts an image after an empty paragraph (`- ![x](…)` is a list item holding
    // both): once the image is gone only that empty paragraph is left, and the item is empty too.
    const blank = (node: DocNodeJSON) =>
      node.type === 'paragraph' && (node.content ?? []).length === 0;
    if (merged.every(blank)) return next.type === 'doc' ? { ...next, content: [] } : null;
    const item = next.type === 'listItem' || next.type === 'taskItem';
    return { ...next, content: item && firstGone ? [{ type: 'paragraph' }, ...merged] : merged };
  };
  const stripped = strip(doc);
  const empty: DocNodeJSON = { type: 'doc', content: [{ type: 'paragraph' }] };
  const result = stripped === null || (stripped.content ?? []).length === 0 ? empty : stripped;
  return { doc: result, removed };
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
  const kept = removeFileReferences(markdown);
  const plain = validateDoc(plainDoc(kept.text));
  return { doc: plain.ok ? composerDescription(plain.doc) : null, files: kept.removed };
}

export interface PrefillSession {
  readonly state: ComposerState;
  /** "Not applied from the link: …", or undefined when everything applied. */
  readonly note: string | undefined;
  /** The link's template, filled in; the link's own values win. */
  readonly template?: AppliedTemplate;
}

/** A template by id, or by name within the team (any case). Hidden reads like unknown. */
function templateOf(world: ComposerWorld, ref: string, teamId: string) {
  const all = world.templates ?? [];
  const lower = ref.toLowerCase();
  return (
    all.find((t) => t.id === ref) ??
    all.find((t) => t.teamId === teamId && t.name.toLowerCase() === lower)
  );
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
  const parse = (fallback: string | undefined) =>
    parsePrefillParams(request.search, prefillStore(world, fallback), request.teamKey);
  let result: PrefillResult = parse(defaultTeamId);
  // A template's id names its team when the link names none.
  const named = world.templates?.find((t) => t.id === result.template);
  if (named !== undefined && named.teamId !== result.teamId) result = parse(named.teamId);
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
  // One entry for all the files, whatever their names or whether they exist (§3.9 items 4 and 7).
  // It comes first, so the note's cut ("and N more") can never hide that files were left out.
  const files =
    description.files === 0
      ? []
      : [`${String(description.files)} uploaded file${description.files === 1 ? '' : 's'}`];
  const dropped = [...files, ...result.dropped];
  if (result.template === null) return { state, note: prefillNote(dropped) };
  const template = templateOf(world, result.template, result.teamId);
  // What the link set is filled already, so the template only takes the rest.
  const applied =
    template === undefined ? undefined : applyTemplate(world, state, template, new Set());
  if (applied === undefined) return { state, note: prefillNote([...dropped, 'template']) };
  const note = [prefillNote(dropped), applied.note].filter((n) => n !== undefined).join(' ');
  return {
    state: applied.state,
    note: note === '' ? undefined : note,
    template: applied.template,
  };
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
  const rows = content.rows(issueId)['IssueContent'];
  // Ready with no row: the replica no longer shows the issue's content, so nothing is there.
  if (rows === undefined || rows.length === 0) return null;
  return markdownOfLoaded(descriptionOf(rows)?.doc, origin);
}

/** A loaded description as Markdown without files; a row that can't be read is an error, not empty. */
function markdownOfLoaded(doc: DocNodeJSON | undefined, origin: string): string {
  if (doc === undefined) throw new Error('The description row is unreadable.');
  return docToMarkdown(docWithoutFiles(doc, origin).doc);
}

/** What the read-only page knows of the description: the server's answer, or its content read. */
export interface PageContent {
  readonly state: string;
  readonly rows: Readonly<Record<string, readonly ModelRow[] | undefined>>;
}

/**
 * A reader for the description a **page** holds for the copy command, apart from the replica. It
 * does nothing until called, and the copy command calls it inside its `try`: building the subject
 * of every command (`when`, `editable`, the reasons) must never parse a row or throw. The reader
 * gives `undefined` when the page has no answer yet (loading, offline or a failed read), `null`
 * when the server answered and the description is empty, else the document; it throws when the
 * answer's row can't be read. Only the read-only page has one; a live page reads the replica.
 */
export function pageDescriptionReader(
  answered: DocNodeJSON | undefined,
  server: PageContent | undefined,
): () => DocNodeJSON | null | undefined {
  return () => {
    if (answered !== undefined) return answered;
    if (server?.state !== 'ready') return undefined;
    const rows = server.rows['IssueContent'];
    if (rows === undefined || rows.length === 0) return null;
    const doc = descriptionOf(rows)?.doc;
    if (doc === undefined) throw new Error('The description row is unreadable.');
    return doc;
  };
}

/**
 * The description for "Copy pre-filled create issue URL": undefined when it isn't loaded on this
 * device, null when loaded and empty. A read-only page's own answer comes first: it is what the
 * person sees, and the replica can say `ready` with no row for such an issue (it was once opened
 * live, or its content was paged in, and has left the replica since: `content.state` stays
 * `ready` for a parent it no longer holds), which would leave the description out with no message.
 * Without a page answer (a live page, a list row) the replica's content is read, only when `ready`.
 */
export function copyDescription(
  content: Pick<ContentAccess, 'state' | 'rows'>,
  issueId: string,
  readPage: (() => DocNodeJSON | null | undefined) | undefined,
  origin: string,
): string | null | undefined {
  const page = readPage?.();
  if (page !== undefined) return page === null ? null : markdownOfLoaded(page, origin);
  return loadedDescriptionMarkdown(content, issueId, origin);
}
