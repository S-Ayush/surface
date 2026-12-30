// The composer's host (SPEC-012 §3.1, §3.2; PLAN-012 S5), mounted once in the shell
// (`SHELL_HOSTS`): it registers `issue:create` and `nav:drafts`, decides what the composer opens
// with (context, a group's `+`, a draft, a rejected create), asks "Save as draft?" on close (and
// "Replace the ENG draft?" before **Save** would overwrite another draft of the team), and
// creates the issue: toast, announcement, the team's draft cleared, and on a rejection the toast
// with **Restore in composer** (and the replace prompt, E20).
import { touchedFields, type TemplateField, uuidv7 } from '@surface/domain';
import { Issue } from '@surface/domain/model';
import { issueCreate } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { Button, Dialog, toast } from '@surface/ui';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { reaction } from 'mobx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { targetedIds } from '../context-menu/command-target.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { announce } from './announcer.js';
import { Composer, TITLE_REQUIRED } from './Composer.js';
import {
  changeTeam,
  composerDescription,
  createPayload,
  createProblem,
  draftData,
  droppedNote,
  freshState,
  hasContent,
  prefillTeam,
  restoreDraft,
  sameContent,
  stateFromCreateInput,
  type Adjusted,
  type ComposerState,
  type ComposerWorld,
  type CreateInput,
} from './composer-model.js';
import { applyTemplate, removeTemplate, type AppliedTemplate } from '../templates/use/apply.js';
import { templateRequest } from '../templates/use/request.js';
import { takeComposerRequest, type ComposerRequest } from './composer-request.js';
import { readComposerWorld } from './composer-world.js';
import { draftAdapterFor } from './draft-adapter.js';
import { canonicalIssuePath } from './issue-url.js';
import { routeTeamKey } from './IssueNavHost.js';
import { prefillRequest, prefillSession, type PrefillRequest } from './prefill.js';

export const NO_TEAM_MESSAGE = 'Create a team first. You can do it in Settings → Teams.';
export const REPLACE_FOR_LINK = 'Replace what is in the composer with the issue from the link?';
export const REPLACE_QUESTION = 'Replace what is in the composer with the rejected issue?';
const CREATE_MORE_KEY = 'surface.composer.createMore';

/** §3.2: asked when **Save** would replace another saved draft of the team. */
export const replaceDraftQuestion = (teamKey: string) => `Replace the ${teamKey} draft?`;

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** "Create more" is remembered per device (§3.1 item 8); storage may be missing or throw. */
function readCreateMore(): boolean {
  try {
    return storage()?.getItem(CREATE_MORE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeCreateMore(on: boolean): void {
  try {
    storage()?.setItem(CREATE_MORE_KEY, String(on));
  } catch {
    // Not remembered on this device; the switch still works for this session.
  }
}

interface Session {
  readonly state: ComposerState;
  readonly note: string | undefined;
  /** The team whose draft this session restored (it may be a team the user can no longer see). */
  readonly draftTeamId: string | undefined;
  readonly titleError: string | undefined;
  readonly focusTitle: number;
  /**
   * Opened from a pre-filled link (SPEC-023 §3.9 item 5): the team's saved draft isn't this
   * composer's, so creating never clears it. Carried through "Create more" and a restored rejection.
   */
  readonly fromLink: boolean;
  /** The template the composer holds (SPEC-044), and what the person has set themselves. */
  readonly template?: AppliedTemplate | undefined;
  readonly touched?: ReadonlySet<TemplateField>;
}

/** The content the person wrote: a template's untouched text is nothing to keep. */
const ownContent = (session: Session) =>
  hasContent(
    session.template === undefined
      ? session.state
      : removeTemplate(session.state, session.template),
  );

/**
 * The session for another team (SPEC-044 §3.1): what a template put in comes out first, then
 * SPEC-012's team-change rules apply to the rest.
 */
function toTeam(world: ComposerWorld, session: Session, teamId: string): Session {
  const own =
    session.template === undefined
      ? session.state
      : removeTemplate(session.state, session.template, session.touched);
  const changed = changeTeam(world, own, teamId);
  return {
    ...session,
    state: changed.state,
    template: undefined,
    note: droppedNote(changed.dropped),
    titleError: undefined,
  };
}

/** The session with `template` filled in (or, for null, the current one taken out). */
function withTemplate(world: ComposerWorld, session: Session, templateId: string | null): Session {
  const touched = session.touched ?? new Set<TemplateField>();
  if (templateId === null) {
    if (session.template === undefined) return session;
    const state = removeTemplate(session.state, session.template, touched);
    return { ...session, state, template: undefined, note: undefined };
  }
  const template = world.templates?.find((t) => t.id === templateId);
  if (template === undefined) return session;
  const applied = applyTemplate(world, session.state, template, touched, session.template);
  if (applied === undefined) return session;
  const { state, note } = applied;
  return { ...session, state, template: applied.template, note, titleError: undefined };
}

const sessionOf = (adjusted: Adjusted, draftTeamId?: string, fromLink = false): Session => ({
  state: adjusted.state,
  note: droppedNote(adjusted.dropped),
  draftTeamId,
  titleError: undefined,
  focusTitle: 0,
  fromLink,
});

function worldOf(store: SyncStore, me: string, homeTeamId: string | null, memberTeamIds: string[]) {
  return readComposerWorld(store.pool, me, homeTeamId, memberTeamIds);
}

export function IssuesHost() {
  const app = useApp();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const [session, setSession] = useState<Session | null>(null);
  const [asking, setAsking] = useState(false);
  const [replacing, setReplacing] = useState<{
    readonly adjusted: Adjusted;
    readonly reshow: () => void;
    /** The note to show once replaced (a pre-filled link's "Not applied from the link"). */
    readonly note?: string | undefined;
    readonly question?: string;
    /** The replacement comes from a link, or restores a create that came from one. */
    readonly fromLink?: boolean;
    readonly template?: AppliedTemplate | undefined;
  } | null>(null);
  /** The team whose saved draft **Save** would replace, while the replace prompt asks (§3.2). */
  const [clash, setClash] = useState<string | null>(null);
  const [createMore, setCreateMore] = useState(readCreateMore);
  // The handlers below run from commands and toasts, after renders: they read the latest session.
  const current = useRef<Session | null>(null);
  useEffect(() => {
    current.current = session;
  }, [session]);

  const open = session !== null;
  const readWorld = useCallback((): ComposerWorld | null => {
    const store = app.readyStore;
    const me = app.session?.userId;
    if (store === null || me === undefined) return null;
    return worldOf(
      store,
      me,
      app.preferences()?.homeTeamId ?? null,
      app.teams().map((t) => t.id),
    );
  }, [app]);
  // Read only while the composer is open, so deltas don't re-render a closed composer.
  const world = useObserved(useCallback(() => (open ? readWorld() : null), [open, readWorld]));

  const show = useCallback((next: Session) => {
    current.current = next;
    setSession(next);
    setAsking(false);
  }, []);
  const close = useCallback(() => {
    current.current = null;
    setSession(null);
    setAsking(false);
    setClash(null);
  }, []);

  const noTeam = useCallback(() => {
    toast({
      message: NO_TEAM_MESSAGE,
      action: {
        label: 'Open settings',
        onAction: () => {
          void navigate({ href: '/settings/teams' });
        },
      },
    });
  }, [navigate]);

  /** Opens the composer with a rejected create's input, asking first if it holds something else. */
  const restoreRejected = useCallback(
    (input: unknown, reshow: () => void, fromLink = false) => {
      const w = readWorld();
      if (w === null) return;
      const adjusted = stateFromCreateInput(w, input);
      if (adjusted === undefined) {
        toast({ tone: 'danger', message: "That issue's team is gone, so it can't be restored." });
        return;
      }
      const now = current.current;
      if (now !== null && hasContent(now.state) && !sameContent(now.state, adjusted.state)) {
        setReplacing({ adjusted, reshow, fromLink });
        return;
      }
      show(sessionOf(adjusted, undefined, fromLink));
    },
    [readWorld, show],
  );

  /**
   * A pre-filled link (SPEC-023 §3.9): opens the composer with the link's values over the page
   * underneath. It creates and saves nothing; the team's saved draft isn't read or changed, and
   * **Save** asks before replacing it (SPEC-012 D25). Composer content already open is asked about,
   * like a rejected create.
   */
  const openPrefill = useCallback(
    (request: PrefillRequest) => {
      const w = readWorld();
      if (w === null) {
        // Never lost without a word: the link was taken, so say so (the address was replaced).
        toast({ tone: 'danger', message: "The link couldn't be opened. Open it again." });
        return;
      }
      const session = prefillSession(
        w,
        prefillTeam(w, undefined)?.id,
        request,
        window.location.origin,
      );
      if (session === undefined) return noTeam();
      const next = sessionOf({ state: session.state, dropped: [] }, undefined, true);
      const opened: Session = { ...next, note: session.note, template: session.template };
      const now = current.current;
      if (now !== null && hasContent(now.state) && !sameContent(now.state, opened.state)) {
        setReplacing({
          adjusted: { state: opened.state, dropped: [] },
          reshow: () => undefined,
          note: opened.note,
          template: opened.template,
          question: REPLACE_FOR_LINK,
          fromLink: true,
        });
        return;
      }
      show(opened);
    },
    [readWorld, show, noTeam],
  );
  useEffect(
    () =>
      reaction(
        // Only once the replica and the session are both there, so a link is never taken and then
        // dropped for want of the user (it stays until they are, or the app shows its own error).
        () => (app.readyStore !== null && app.session !== null ? prefillRequest.peek() : undefined),
        (request) => {
          if (request === undefined) return;
          prefillRequest.take();
          openPrefill(request);
        },
        { fireImmediately: true },
      ),
    [app, openPrefill],
  );

  const openFor = useCallback(
    (request: ComposerRequest | undefined) => {
      const store = app.readyStore;
      const w = readWorld();
      if (store === null || w === null) return;
      if (request?.kind === 'rejected') {
        restoreRejected(request.input, () => undefined);
        return;
      }
      const adapter = draftAdapterFor(store);
      // A team's own menu creates in that team (SPEC-022 §3.11).
      const menuTeam = targetedIds('team')?.[0];
      const routeKey = w.teams.find((team) => team.id === menuTeam)?.key ?? routeTeamKey(pathname);
      if (request?.kind === 'comment') {
        // SPEC-013 §3.3: the route's team (the comment's issue), the body as the description, the
        // title focused. Not the team's draft: the user asked for this text.
        const team = prefillTeam(w, routeKey);
        if (team === undefined) return noTeam();
        const state = {
          ...freshState(w, team.id),
          description: composerDescription(request.description),
        };
        show(sessionOf({ state, dropped: [] }));
        return;
      }
      if (request?.kind === 'draft') {
        // E7: a draft for a team the user can no longer see opens in the default team, with a note.
        const own = w.teams.find((t) => t.id === request.teamId);
        const target = own ?? prefillTeam(w, routeKey);
        const row = adapter.composerDraft(request.teamId);
        if (target === undefined) return noTeam();
        const restored =
          row === undefined ? undefined : restoreDraft(w, row.data, target.id, own === undefined);
        show(
          restored === undefined
            ? sessionOf({ state: freshState(w, target.id), dropped: [] })
            : sessionOf(restored, request.teamId),
        );
        return;
      }
      const add = request?.kind === 'group' ? request.add : undefined;
      const team =
        add?.teamId != null ? w.teams.find((t) => t.id === add.teamId) : prefillTeam(w, routeKey);
      if (team === undefined) return noTeam();
      // A saved draft for the team is restored instead of a fresh composer (§3.2).
      const row = adapter.composerDraft(team.id);
      const restored = row === undefined ? undefined : restoreDraft(w, row.data, team.id);
      show(
        restored === undefined
          ? sessionOf({ state: freshState(w, team.id, add), dropped: [] })
          : sessionOf(restored, team.id),
      );
    },
    [app, readWorld, pathname, restoreRejected, show, noTeam],
  );

  // A template picked with `Alt+C` or from the command menu: a fresh composer for its team. Like
  // a link, it leaves the team's saved draft alone, and asks before replacing what is open.
  const openTemplate = useCallback(
    (templateId: string) => {
      const w = readWorld();
      const template = w?.templates?.find((t) => t.id === templateId);
      if (w === null || template === undefined) {
        toast({ message: 'That template is no longer available.' });
        return;
      }
      const now = current.current;
      if (now !== null) {
        // E-6: a template of another team switches the composer to it; typed text stays.
        const moved =
          template.teamId === now.state.teamId ? now : toTeam(w, now, template.teamId);
        const filled = withTemplate(w, moved, templateId);
        const note = [moved === now ? undefined : moved.note, filled.note]
          .filter((n) => n !== undefined)
          .join(' ');
        show({ ...filled, note: note === '' ? undefined : note });
        return;
      }
      const fresh = sessionOf(
        { state: freshState(w, template.teamId), dropped: [] },
        undefined,
        true,
      );
      show(withTemplate(w, fresh, templateId));
    },
    [readWorld, show],
  );
  useEffect(
    () =>
      reaction(
        () =>
          app.readyStore !== null && app.session !== null ? templateRequest.peek() : undefined,
        (id) => {
          if (id === undefined) return;
          templateRequest.take();
          openTemplate(id);
        },
        { fireImmediately: true },
      ),
    [app, openTemplate],
  );

  useCommand(
    'issue:create',
    () => {
      openFor(takeComposerRequest());
    },
    // E6: nothing while the composer is open.
    { when: () => app.readyStore !== null && current.current === null },
  );
  useCommand('nav:drafts', () => {
    void navigate({ href: '/drafts' });
  });

  const create = () => {
    const store = app.readyStore;
    const now = current.current;
    if (store === null || now === null || world === null) return;
    if (createProblem(now.state) !== undefined) {
      show({ ...now, titleError: TITLE_REQUIRED, focusTitle: now.focusTitle + 1 });
      return;
    }
    const team = world.teams.find((t) => t.id === now.state.teamId);
    if (team === undefined) return;
    const id = uuidv7();
    const input = createPayload(now.state, id);
    let outcome;
    try {
      // The composer has closed by the time the server answers, so its toast reports a refusal.
      outcome = store.dispatch(issueCreate, input, { reportRejection: () => false });
    } catch (error) {
      toast({
        tone: 'danger',
        message:
          error instanceof Error ? error.message : "The issue couldn't be created. Try again.",
      });
      return;
    }
    // A composer from a link never owned the team's draft, so creating leaves it (§3.9 item 5).
    if (!now.fromLink) {
      const adapter = draftAdapterFor(store);
      adapter.discardComposer(team.id);
      if (now.draftTeamId !== undefined && now.draftTeamId !== team.id) {
        adapter.discardComposer(now.draftTeamId);
      }
    }
    const fromLink = now.fromLink;
    followCreate(
      store,
      id,
      team.key,
      input,
      outcome,
      (rejected, reshow) => {
        restoreRejected(rejected, reshow, fromLink);
      },
      (href) => {
        void navigate({ href });
      },
    );
    if (createMore) {
      // The template stays chosen: its title and description fill the next issue again.
      const touched = new Set(now.touched);
      touched.delete('title');
      touched.delete('description');
      const next: Session = {
        touched,
        state: { ...now.state, title: '', description: null },
        note: undefined,
        draftTeamId: undefined,
        titleError: undefined,
        focusTitle: now.focusTitle + 1,
        fromLink: now.fromLink,
      };
      const template = world.templates?.find((t) => t.id === now.template?.id);
      const refilled =
        template === undefined ? undefined : applyTemplate(world, next.state, template, touched);
      show(
        refilled === undefined
          ? next
          : {
              ...next,
              state: refilled.state,
              note: refilled.note,
              template: {
                id: template?.id ?? '',
                filled: { ...now.template?.filled, ...refilled.template.filled },
              },
            },
      );
    } else {
      close();
    }
  };

  /** **Save**: the session's content becomes its team's draft, and the draft it came from moves. */
  const saveDraft = (now: Session) => {
    const store = app.readyStore;
    if (store !== null) {
      const adapter = draftAdapterFor(store);
      adapter.saveComposer(now.state.teamId, draftData(now.state));
      // The draft moved with the composer to another team: one draft, not two.
      if (now.draftTeamId !== undefined && now.draftTeamId !== now.state.teamId) {
        adapter.discardComposer(now.draftTeamId);
      }
    }
    close();
  };

  const store = app.readyStore;
  const clashKey = world?.teams.find((t) => t.id === clash)?.key ?? 'team';
  return (
    <>
      {session !== null && world !== null && (
        <Composer
          open
          world={world}
          state={session.state}
          onChange={(state) => {
            const touched = new Set([
              ...(session.touched ?? []),
              ...touchedFields(session.state, state),
            ]);
            show({ ...session, state, touched, titleError: undefined });
          }}
          templateId={session.template?.id}
          onTemplate={(id) => {
            show(withTemplate(world, session, id));
          }}
          note={session.note}
          onTeam={(id) => {
            show(toTeam(world, session, id));
          }}
          restored={session.draftTeamId !== undefined}
          onDiscardDraft={() => {
            if (store !== null && session.draftTeamId !== undefined) {
              draftAdapterFor(store).discardComposer(session.draftTeamId);
            }
            show({
              ...session,
              state: freshState(world, session.state.teamId),
              note: undefined,
              draftTeamId: undefined,
              template: undefined,
              touched: new Set(),
              focusTitle: session.focusTitle + 1,
            });
          }}
          titleError={session.titleError}
          createMore={createMore}
          onCreateMoreChange={(on) => {
            setCreateMore(on);
            writeCreateMore(on);
          }}
          onSubmit={create}
          onRequestClose={() => {
            // An empty composer closes without a prompt (§3.2).
            if (ownContent(session)) setAsking(true);
            else close();
          }}
          onClosed={() => undefined}
          focusTitle={session.focusTitle}
        />
      )}
      <Dialog
        open={asking}
        size="sm"
        title="Save as draft?"
        description="Keep what you wrote as this team's draft, to finish later on any device."
        // `Esc` again drops the content, like Discard (§3.2); the existing draft stays (E25).
        onOpenChange={(next) => {
          if (!next) close();
        }}
        footer={
          <>
            <Button onClick={close}>Discard</Button>
            <Button
              variant="primary"
              onClick={() => {
                const now = current.current;
                if (store === null || now === null) return close();
                const target = now.state.teamId;
                // §3.2: Save never replaces another draft of the team silently (a team change, or a
                // hidden team's draft opened in the default team, E7).
                if (
                  target !== now.draftTeamId &&
                  draftAdapterFor(store).composerDraft(target) !== undefined
                ) {
                  setAsking(false);
                  setClash(target);
                  return;
                }
                saveDraft(now);
              }}
            >
              Save
            </Button>
          </>
        }
      />
      <Dialog
        open={clash !== null}
        size="sm"
        title={replaceDraftQuestion(clashKey)}
        description="Its saved draft is deleted, and this one takes its place."
        // Cancel and `Esc` go back to the composer with nothing lost.
        onOpenChange={(next) => {
          if (!next) setClash(null);
        }}
        footer={
          <>
            <Button
              onClick={() => {
                setClash(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const now = current.current;
                setClash(null);
                if (now === null) return close();
                saveDraft(now);
              }}
            >
              Replace
            </Button>
          </>
        }
      />
      <Dialog
        open={replacing !== null}
        size="sm"
        title={replacing?.question ?? REPLACE_QUESTION}
        onOpenChange={(next) => {
          if (!next) {
            replacing?.reshow();
            setReplacing(null);
          }
        }}
        footer={
          <>
            <Button
              onClick={() => {
                replacing?.reshow();
                setReplacing(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (replacing !== null) {
                  show({
                    ...sessionOf(replacing.adjusted, undefined, replacing.fromLink === true),
                    note: replacing.note ?? droppedNote(replacing.adjusted.dropped),
                    template: replacing.template,
                  });
                }
                setReplacing(null);
              }}
            >
              Replace
            </Button>
          </>
        }
      />
    </>
  );
}

/**
 * After `issue.create` is queued (§3.1 items 6 and 9): "Created ENG-…" with **Open**, updated in
 * place to "Created ENG-42" when the number arrives, and announced; on a rejection the toast says
 * why and offers **Restore in composer**.
 */
function followCreate(
  store: SyncStore,
  id: string,
  teamKey: string,
  input: CreateInput,
  outcome: Promise<
    | { readonly status: 'confirmed' }
    | { readonly status: 'rejected' | 'withdrawn'; readonly error: { readonly message: string } }
  >,
  restore: (input: unknown, reshow: () => void) => void,
  go: (href: string) => void,
): void {
  const toastId = `issue-created-${id}`;
  const created = (number: number | null) => {
    toast({
      id: toastId,
      message: `Created ${teamKey}-${number === null ? '…' : String(number)}`,
      action: {
        label: 'Open',
        onAction: () => {
          const row = store.pool.get(Issue, id);
          go(canonicalIssuePath({ id, number: row?.number ?? null, title: input.title }, teamKey));
        },
      },
    });
  };
  created(null);
  const stop = reaction(
    () => store.pool.get(Issue, id)?.number ?? null,
    (number) => {
      if (number === null) return;
      created(number);
      announce(`Created ${teamKey}-${String(number)}`);
      stop();
    },
  );
  outcome.then(
    (result) => {
      stop();
      if (result.status !== 'rejected') return;
      const reject = () => {
        toast({
          id: toastId,
          tone: 'danger',
          message: `Couldn't create the issue: ${result.error.message}`,
          action: {
            label: 'Restore in composer',
            onAction: () => {
              restore(input, reject);
            },
          },
        });
      };
      reject();
      announce(`Couldn't create the issue: ${result.error.message}`);
    },
    () => {
      stop();
    },
  );
}
