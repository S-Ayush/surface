// The templates a client holds, and what may still be used of one (SPEC-044 §3, §4). Templates
// arrive through sync only for teams the user can see, so nothing here filters for privacy.
import { readTemplateData, type TemplateData } from '@surface/domain';
import { Project, Template } from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { fitToTeam, type ComposerTeam, type ComposerWorld } from '../issues/composer-model.js';

export interface TemplateItem {
  readonly id: string;
  readonly teamId: string;
  readonly name: string;
  readonly note: string;
  readonly data: TemplateData;
}

/** By name, ignoring case. */
export function readTemplates(pool: ReadonlyPool): TemplateItem[] {
  return pool
    .all(Template)
    .map((t) => ({
      id: t.id,
      teamId: t.teamId,
      name: t.name,
      note: t.note,
      data: readTemplateData(t.data),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A private project's id may only be held by its own private team (SPEC-044 §5). */
export function templateProjectAllowed(
  pool: ReadonlyPool,
  world: ComposerWorld,
  team: ComposerTeam,
  projectId: string,
): boolean {
  const project = pool.all(Project).find((p) => p.id === projectId);
  if (project === undefined) return false;
  const lead = world.teams.find((t) => t.id === project.leadTeamId);
  if (lead === undefined) return false;
  return !lead.private || (team.private && lead.id === team.id);
}

/**
 * The template's values that `team` can still use, and what was left out, in the note's words
 * (SPEC-044 §4): deleted statuses and labels, people who left, hidden projects.
 */
export function usableData(
  world: ComposerWorld,
  team: ComposerTeam,
  data: TemplateData,
): { readonly data: TemplateData; readonly dropped: readonly string[] } {
  const fitted = fitToTeam(
    world,
    {
      title: data.title,
      description: data.description,
      statusId: data.statusId,
      priority: data.priority,
      assigneeId: data.assigneeId,
      labelIds: data.labelIds,
      estimate: data.estimate,
      dueDate: null,
    },
    team,
  );
  const dropped = [...fitted.dropped];
  let projectId = data.projectId;
  if (projectId !== null && world.projects !== undefined && !world.projects.includes(projectId)) {
    dropped.push('its project');
    projectId = null;
  }
  const { statusId, assigneeId, labelIds, estimate } = fitted.state;
  return {
    data: { ...data, statusId, assigneeId, labelIds: [...labelIds], estimate, projectId },
    dropped,
  };
}
