// "Add to project…" and "Add to cycle…" in the command menu (SPEC-034 §7): sub-pages that list the
// choices for the issue the menu acts on and send one `issue.update`. A project or cycle the
// replica doesn't hold isn't offered; a refusal is the shell's toast.
import { cycleAcceptsIssues, cycleDisplayName } from '@surface/domain';
import { Cycle, Team } from '@surface/domain/model';
import { issueUpdate } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import type { CommandContext, CommandPage, PageItem } from '../../command-menu/model.js';
import type { PropertyCommand } from '../../command-menu/sources/properties.js';
import { readIssueFacts, type IssueFacts } from '../issues/issue-pickers.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { projectChoices } from './planning-nav.js';

function current(ctx: CommandContext): { store: SyncStore; facts: IssueFacts } | undefined {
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
  target.ids.length > 0 &&
  target.ids.every((id) => readIssueFacts(store.pool, id)?.lifecycle === 'live');

const chipOf = ({ facts, store }: { store: SyncStore; facts: IssueFacts }) => {
  const key = store.pool.get(Team, facts.teamId)?.key;
  return key === undefined || facts.number === null
    ? facts.title
    : `${key}-${String(facts.number)} · ${facts.title}`;
};

const send = (
  store: SyncStore,
  issue: string,
  change: { project: string | null } | { cycle: string | null },
) => submitMutation(store, issueUpdate, { issue, ...change }).then(toastIfFailed);

const common = {
  section: 'settings',
  appliesTo: ['issue'],
  refs: ({ target }: CommandContext) => {
    const id = target.kind === 'global' ? undefined : target.ids[0];
    return id === undefined ? {} : { issue: { id } };
  },
  available: editable,
} as const satisfies Pick<PropertyCommand, 'section' | 'appliesTo' | 'refs' | 'available'>;

export const PLANNING_PROPERTY_COMMANDS: readonly PropertyCommand[] = [
  {
    ...common,
    id: 'prop:issue.project',
    title: 'Add to project…',
    keywords: ['project', 'move to project', 'remove from project'],
    picker: (ctx): CommandPage => {
      const found = current(ctx);
      return {
        title: 'Add to project',
        placeholder: 'Add to project…',
        ...(found === undefined ? {} : { chip: chipOf(found) }),
        items: (): readonly PageItem[] => {
          if (found === undefined) return [];
          const none: PageItem = {
            id: 'none',
            title: 'No project',
            keywords: ['remove', 'clear'],
            run: () => send(found.store, found.facts.id, { project: null }),
          };
          return [
            none,
            ...projectChoices(found.store.pool).map((project): PageItem => ({
              id: project.id,
              title: project.title,
              keywords: project.keywords,
              run: () => send(found.store, found.facts.id, { project: project.id }),
            })),
          ];
        },
      };
    },
  },
  {
    ...common,
    id: 'prop:issue.cycle',
    title: 'Add to cycle…',
    keywords: ['cycle', 'sprint', 'move to cycle', 'remove from cycle'],
    picker: (ctx): CommandPage => {
      const found = current(ctx);
      return {
        title: 'Add to cycle',
        placeholder: 'Add to cycle…',
        ...(found === undefined ? {} : { chip: chipOf(found) }),
        items: (): readonly PageItem[] => {
          if (found === undefined) return [];
          const cycles = found.store.pool
            .all(Cycle)
            .filter((c) => c.teamId === found.facts.teamId && cycleAcceptsIssues(c.state))
            .sort((a, b) => a.number - b.number);
          return [
            {
              id: 'none',
              title: 'No cycle',
              keywords: ['remove', 'clear'],
              run: () => send(found.store, found.facts.id, { cycle: null }),
            },
            ...cycles.map((cycle): PageItem => ({
              id: cycle.id,
              title: cycleDisplayName(cycle),
              keywords: [cycle.state, String(cycle.number)],
              run: () => send(found.store, found.facts.id, { cycle: cycle.id }),
            })),
          ];
        },
      };
    },
  },
];
