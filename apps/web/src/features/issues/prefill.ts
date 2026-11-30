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
import { markdownToDoc, validateDoc } from '@surface/editor/schema';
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

/**
 * The description of a link as a document (E23, SPEC-013 §4.4): converted exactly as the API
 * converts Markdown. `![x](/files/<uuid>)` is an image and `[x](/files/<uuid>)` a file chip, as in
 * the API; any other image becomes a link, and a link that isn't http, https or mailto becomes
 * plain text. Nothing here fetches anything: the composer shows a file only if the viewer may read
 * it (`GET /files/:id` answers `404` for a file they can't see, like a missing one), and Create
 * issue only keeps one the server lets them use (`INVALID_INPUT`, never `NOT_FOUND`, SPEC-013 E9).
 * A text the schema refuses (too deep, too many files) stays as plain text. Null when it is empty.
 */
export function prefillDescription(markdown: string | null): DocNodeJSON | null {
  if (markdown === null || markdown.trim() === '') return null;
  const converted = validateDoc(markdownToDoc(markdown));
  if (converted.ok) return composerDescription(converted.doc);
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
