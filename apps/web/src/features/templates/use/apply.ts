// Applying a template to the composer (SPEC-044 §3.1, §4). Only fields that are empty and that
// the person hasn't set are filled, so nothing typed or chosen is replaced. What the team can no
// longer use is left out and named.
import {
  clearTemplate,
  fillFromTemplate,
  type TemplateField,
  type TemplateFilled,
} from '@surface/domain';
import {
  droppedNote,
  type ComposerState,
  type ComposerWorld,
} from '../../issues/composer-model.js';
import { usableData, type TemplateItem } from '../model.js';

/** The template the composer was filled from, and what it put in. */
export interface AppliedTemplate {
  readonly id: string;
  readonly filled: TemplateFilled;
}

export interface Applied {
  readonly state: ComposerState;
  readonly template: AppliedTemplate;
  readonly note: string | undefined;
}

/** Takes out what `applied` put in and the person hasn't changed since. */
export function removeTemplate(
  state: ComposerState,
  applied: AppliedTemplate,
  touched: ReadonlySet<TemplateField> = new Set(),
): ComposerState {
  const next = clearTemplate(state, applied.filled, touched);
  return next.projectId === state.projectId ? next : { ...next, milestoneId: null };
}

/** `previous` is another template the composer holds: its untouched values go first. */
export function applyTemplate(
  world: ComposerWorld,
  state: ComposerState,
  template: TemplateItem,
  touched: ReadonlySet<TemplateField>,
  previous?: AppliedTemplate,
): Applied | undefined {
  const team = world.teams.find((t) => t.id === state.teamId);
  if (team === undefined || template.teamId !== team.id) return undefined;
  const base = previous === undefined ? state : removeTemplate(state, previous, touched);
  const usable = usableData(world, team, template.data);
  const intoTriage = team.triageEnabled === true && !world.memberTeamIds.includes(team.id);
  const dropped = [...usable.dropped];
  // One label per exclusive group (E-2): the first stays.
  const groups = new Set<string>();
  const labelIds = usable.data.labelIds.filter((id) => {
    const label = world.labels.find((l) => l.id === id);
    const parent = world.labels.find((l) => l.id === label?.parentId);
    if (parent?.exclusive !== true) return true;
    if (groups.has(parent.id)) {
      dropped.push(`label ${label?.name ?? ''}`);
      return false;
    }
    groups.add(parent.id);
    return true;
  });
  const result = fillFromTemplate(
    base,
    { ...usable.data, labelIds, ...(intoTriage ? { statusId: null } : {}) },
    touched,
  );
  const next =
    result.state.projectId === base.projectId
      ? result.state
      : { ...result.state, milestoneId: null };
  const note = droppedNote(dropped);
  return {
    state: next,
    template: { id: template.id, filled: result.filled },
    note: note === undefined ? undefined : `From the template: ${note}`,
  };
}
