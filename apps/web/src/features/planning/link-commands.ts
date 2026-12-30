// "Set parent…", "Mark as blocking…", "Blocked by…", "Related to…", "Duplicate of…" and "Move to
// team…" (SPEC-030 §3, SPEC-031 §3): command-menu pages that list issues or teams for the issue
// the menu acts on. A refusal (a parent cycle, two private teams) is the shell's toast.
import { lifecycleOf } from '@surface/domain';
import { Issue, Team } from '@surface/domain/model';
import { issueUpdate, relationCreate } from '@surface/operations';
import type { InstanceOf, ReadonlyPool, SyncStore } from '@surface/sync-client';
import type { CommandContext, CommandPage, PageItem } from '../../command-menu/model.js';
import type { PropertyCommand } from '../../command-menu/sources/properties.js';
import { readIssueFacts, type IssueFacts } from '../issues/issue-pickers.js';
import { sendBulk } from '../issues/bulk-send.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { descendantsOf, issueLink } from './planning-data.js';
import { planningRequests } from './planning-request.js';

/** The most issues a page lists; a longer list is found by typing the identifier or a title. */
const MAX_CHOICES = 1000;

type Found = { readonly store: SyncStore; readonly facts: IssueFacts };

function current(ctx: CommandContext): Found | undefined {
  const id = ctx.target.kind === 'global' ? undefined : ctx.target.ids[0];
  if (id === undefined || ctx.store === null) return undefined;
  const facts = readIssueFacts(ctx.store.pool, id);
  return facts === undefined ? undefined : { store: ctx.store, facts };
}

const isStore = (value: unknown): value is SyncStore =>
  typeof value === 'object' && value !== null && 'pool' in value && 'dispatch' in value;

/** Live issues only: an archived or deleted one has just Restore and the copy commands. */
const editable: NonNullable<PropertyCommand['available']> = (target, store) =>
  isStore(store) &&
  target.ids.length === 1 &&
  target.ids.every((id) => readIssueFacts(store.pool, id)?.lifecycle === 'live');

export { descendantsOf };

/** Live issues the replica holds, newest first, minus `skip`; `ok` narrows further. */
export function issueChoices(
  pool: ReadonlyPool,
  skip: ReadonlySet<string>,
  ok: (issue: InstanceOf<typeof Issue>) => boolean,
  run: (id: string) => void | Promise<void>,
): PageItem[] {
  return pool
    .all(Issue)
    .filter((issue) => !skip.has(issue.id) && lifecycleOf(issue) === 'live' && ok(issue))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    .slice(0, MAX_CHOICES)
    .flatMap((issue): PageItem[] => {
      const link = issueLink(pool, issue.id);
      if (link === undefined) return [];
      return [
        {
          id: issue.id,
          title: `${link.identifier} · ${link.title}`,
          keywords: [link.identifier, link.status],
          run: () => run(issue.id),
        },
      ];
    });
}

const chipOf = ({ facts, store }: Found) => {
  const link = issueLink(store.pool, facts.id);
  return link === undefined ? facts.title : `${link.identifier} · ${link.title}`;
};

const refs = ({ target }: CommandContext) => {
  const id = target.kind === 'global' ? undefined : target.ids[0];
  return id === undefined ? {} : { issue: { id } };
};

const common = {
  section: 'settings',
  appliesTo: ['issue'],
  refs,
  available: editable,
} as const satisfies Pick<PropertyCommand, 'section' | 'appliesTo' | 'refs' | 'available'>;

const setParent = (store: SyncStore, issue: string, parent: string | null) =>
  submitMutation(store, issueUpdate, { issue, parent }).then(toastIfFailed);

/**
 * "Set parent…" for a selection (SPEC-030 §3, E-8): an issue any of them can take. The server
 * leaves out, with its reason, the ones that can't, in one change that undoes as one.
 */
function bulkParentPage(store: SyncStore, ids: readonly string[]): CommandPage {
  const { pool } = store;
  const factsNow = () =>
    ids.flatMap((id) => {
      const facts = readIssueFacts(pool, id);
      return facts === undefined ? [] : [facts];
    });
  const chosen = factsNow();
  const publicTeams = new Set(
    pool
      .all(Team)
      .filter((team) => !team.private)
      .map((team) => team.id),
  );
  const choices = () => {
    const under = chosen.map((facts) => ({ facts, skip: descendantsOf(pool, facts.id) }));
    return issueChoices(
      pool,
      new Set(),
      (parent) =>
        under.some(
          ({ facts, skip }) =>
            !skip.has(parent.id) &&
            (parent.teamId === facts.teamId || publicTeams.has(parent.teamId)),
        ),
      send,
    );
  };
  function send(parent: string | null) {
    sendBulk(
      store,
      factsNow()
        .filter((f) => f.id !== parent && (f.parentId ?? null) !== parent)
        .map((f) => ({ issue: f.id, parent })),
    );
  }
  const remove: PageItem[] = chosen.some((f) => (f.parentId ?? null) !== null)
    ? [
        {
          id: 'none',
          title: 'Remove parent',
          keywords: ['clear', 'no parent'],
          run: () => {
            send(null);
          },
        },
      ]
    : [];
  return {
    title: `Set parent of ${String(ids.length)} ${ids.length === 1 ? 'issue' : 'issues'}`,
    placeholder: 'Set parent to…',
    chip: `${String(ids.length)} selected ${ids.length === 1 ? 'issue' : 'issues'}`,
    searchOnly: true,
    items: () => [...remove, ...choices()],
  };
}

function relationPage(
  title: string,
  type: 'blocks' | 'blocked_by' | 'related' | 'duplicate',
): (ctx: CommandContext) => CommandPage {
  return (ctx) => {
    const found = current(ctx);
    return {
      title,
      placeholder: `${title}…`,
      searchOnly: true,
      ...(found === undefined ? {} : { chip: chipOf(found) }),
      items: () =>
        found === undefined
          ? []
          : issueChoices(
              found.store.pool,
              new Set([found.facts.id]),
              () => true,
              (target) =>
                submitMutation(found.store, relationCreate, {
                  issue: found.facts.id,
                  type,
                  target,
                }).then(toastIfFailed),
            ),
    };
  };
}

export const LINK_PROPERTY_COMMANDS: readonly PropertyCommand[] = [
  {
    ...common,
    id: 'prop:issue.parent',
    title: 'Set parent…',
    keywords: ['parent', 'sub-issue', 'remove parent', 'move under'],
    shortcut: 'issue:set-parent',
    appliesTo: ['issue', 'issues'],
    available: (target, store) =>
      isStore(store) &&
      target.ids.every((id) => readIssueFacts(store.pool, id)?.lifecycle === 'live'),
    picker: (ctx): CommandPage => {
      if (ctx.target.kind === 'issues' && ctx.store !== null) {
        return bulkParentPage(ctx.store, ctx.target.ids);
      }
      const found = current(ctx);
      return {
        title: 'Set parent',
        placeholder: 'Set parent to…',
        searchOnly: true,
        ...(found === undefined ? {} : { chip: chipOf(found) }),
        items: (): readonly PageItem[] => {
          if (found === undefined) return [];
          const { pool } = found.store;
          const own = found.facts.teamId;
          const publicTeams = new Set(
            pool
              .all(Team)
              .filter((team) => !team.private)
              .map((team) => team.id),
          );
          const remove: PageItem[] =
            found.facts.parentId === null || found.facts.parentId === undefined
              ? []
              : [
                  {
                    id: 'none',
                    title: 'Remove parent',
                    keywords: ['clear', 'no parent'],
                    run: () => setParent(found.store, found.facts.id, null),
                  },
                ];
          return [
            ...remove,
            ...issueChoices(
              pool,
              descendantsOf(pool, found.facts.id),
              // SPEC-030 §5.2: a parent is in the child's team or in a public team.
              (issue) => issue.teamId === own || publicTeams.has(issue.teamId),
              (id) => setParent(found.store, found.facts.id, id),
            ),
          ];
        },
      };
    },
  },
  {
    ...common,
    id: 'prop:issue.blocking',
    title: 'Mark as blocking…',
    keywords: ['blocks', 'blocker', 'relation'],
    shortcut: 'issue:mark-blocking',
    operation: 'relation.create',
    picker: relationPage('Mark as blocking', 'blocks'),
  },
  {
    ...common,
    id: 'prop:issue.blockedBy',
    title: 'Mark as blocked by…',
    keywords: ['blocked', 'depends on', 'relation'],
    operation: 'relation.create',
    picker: relationPage('Mark as blocked by', 'blocked_by'),
  },
  {
    ...common,
    id: 'prop:issue.related',
    title: 'Mark as related to…',
    keywords: ['related', 'link', 'relation'],
    shortcut: 'issue:mark-related',
    operation: 'relation.create',
    picker: relationPage('Mark as related to', 'related'),
  },
  {
    ...common,
    id: 'prop:issue.duplicate',
    title: 'Mark as duplicate of…',
    keywords: ['duplicate', 'dupe', 'relation'],
    shortcut: 'issue:mark-duplicate',
    operation: 'relation.create',
    picker: relationPage('Mark as duplicate of', 'duplicate'),
  },
  {
    ...common,
    id: 'prop:issue.moveTeam',
    title: 'Move to team…',
    keywords: ['move', 'change team', 'transfer'],
    shortcut: 'issue:move-team',
    operation: 'issue.moveTeam',
    picker: (ctx): CommandPage => {
      const found = current(ctx);
      return {
        title: 'Move to team',
        placeholder: 'Move to team…',
        ...(found === undefined ? {} : { chip: chipOf(found) }),
        items: (): readonly PageItem[] =>
          found === undefined
            ? []
            : found.store.pool
                .all(Team)
                .filter((team) => team.id !== found.facts.teamId)
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((team) => ({
                  id: team.id,
                  title: team.name,
                  keywords: [team.key],
                  // The page shows what the move drops and asks to confirm (SPEC-031 §3).
                  run: () => {
                    planningRequests.open({
                      kind: 'moveTeam',
                      issueId: found.facts.id,
                      teamId: team.id,
                    });
                  },
                })),
      };
    },
  },
];
