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
import { docFileIds, markdownToDoc, validateDoc } from '@surface/editor/schema';
import { observable, runInAction } from 'mobx';
import {
  composerDescription,
  freshState,
  type ComposerState,
  type ComposerWorld,
} from './composer-model.js';
import type { CopyPlan } from './copy-actions.js';
import type { IssueFacts } from './issue-pickers.js';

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

function withoutImages(node: DocNodeJSON): DocNodeJSON {
  const content = node.content?.filter((child) => child.type !== 'image').map(withoutImages);
  return content === undefined ? node : { ...node, content };
}

/**
 * The description of a link as a document (E23): converted as the API converts Markdown (an
 * external image becomes a link). Images are dropped altogether, because an image of an uploaded
 * file would point at a file the link's author chose. A text the editor can't hold stays as plain
 * text, and one it can't hold at all is left out. Null when it holds nothing.
 */
export function prefillDescription(markdown: string | null): DocNodeJSON | null {
  if (markdown === null || markdown.trim() === '') return null;
  const converted = validateDoc(withoutImages(markdownToDoc(markdown)));
  if (converted.ok && docFileIds(converted.doc).length === 0) {
    return composerDescription(converted.doc);
  }
  const plain = validateDoc(plainDoc(markdown));
  return plain.ok ? composerDescription(plain.doc) : null;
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
): PrefillSession | undefined {
  const result: PrefillResult = parsePrefillParams(
    request.search,
    prefillStore(world, defaultTeamId),
    request.teamKey,
  );
  if (result.teamId === undefined) return undefined;
  const state: ComposerState = {
    ...freshState(world, result.teamId),
    title: result.title,
    description: prefillDescription(result.description),
    statusId: result.statusId,
    priority: result.priority,
    assigneeId: result.assigneeId,
    estimate: result.estimate,
    labelIds: [...result.labelIds],
  };
  return { state, note: prefillNote(result.dropped) };
}

export const CREATE_URL_COPIED = 'Copied create issue URL';
export const CREATE_URL_NO_DESCRIPTION =
  "Copied without the description: it's too long for a link.";

/** What "Copy pre-filled create issue URL" copies for an issue (§3.9 item 6) and says. */
export function planCreateUrlCopy(
  world: ComposerWorld,
  facts: Pick<
    IssueFacts,
    'teamId' | 'title' | 'statusId' | 'priority' | 'assigneeId' | 'estimate' | 'labelIds'
  >,
  description: string | null,
  origin: string,
): CopyPlan {
  const link = prefillUrl(
    {
      teamId: facts.teamId,
      title: facts.title,
      description,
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
    message: link.descriptionOmitted ? CREATE_URL_NO_DESCRIPTION : CREATE_URL_COPIED,
  };
}
