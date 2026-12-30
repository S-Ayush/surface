// Templates in the command menu (SPEC-044 §3.1, §7): "Create issue from template…" (`Alt+C`)
// lists the templates of the user's teams, the team on screen first; "New template" opens the
// editor of that team.
import { commandTitle } from '../../commands/catalog.js';
import { readTemplates } from '../../features/templates/model.js';
import { templateRequest } from '../../features/templates/use/request.js';
import type { Command, CommandContext, CommandPage, CommandSource } from '../model.js';
import { shortcutsFor } from './shortcuts.js';

const routeKey = (ctx: CommandContext) => /\/(?:team|teams)\/([^/]+)/.exec(ctx.route)?.[1];

/** The user's teams, the one on screen first. */
function orderedTeams(ctx: CommandContext) {
  const key = routeKey(ctx)?.toUpperCase();
  return [...ctx.teams()].sort(
    (a, b) => Number(b.key.toUpperCase() === key) - Number(a.key.toUpperCase() === key),
  );
}

function templatesPage(ctx: CommandContext): CommandPage {
  return {
    title: 'Create issue from template',
    placeholder: 'Search templates…',
    empty: 'None of your teams has templates. Add one in a team’s settings.',
    items: () => {
      if (ctx.store === null) return [];
      const templates = readTemplates(ctx.store.pool);
      return orderedTeams(ctx).flatMap((team) =>
        templates
          .filter((t) => t.teamId === team.id)
          .map((t) => ({
            id: `template:${t.id}`,
            title: `${t.name} · ${team.key}`,
            keywords: [t.note, team.name],
            run: () => {
              templateRequest.set(t.id);
            },
          })),
      );
    },
  };
}

export const CREATE_FROM_TEMPLATE: Command = {
  id: 'issue:create-from-template',
  title: commandTitle('issue:create-from-template'),
  section: 'navigation',
  keywords: ['new issue', 'template'],
  shortcuts: shortcutsFor('issue:create-from-template'),
  when: (ctx) => ctx.store !== null,
  page: templatesPage,
};

const newTemplate: Command = {
  id: 'template:new',
  title: 'New template',
  section: 'navigation',
  keywords: ['create template', 'issue template'],
  when: (ctx) => ctx.navigate !== undefined && ctx.teams().length > 0,
  run: (ctx) => {
    const team = orderedTeams(ctx)[0];
    if (team !== undefined) ctx.navigate?.(`/settings/teams/${team.key}/templates/new`);
  },
};

export const templatesSource: CommandSource = () => [CREATE_FROM_TEMPLATE, newTemplate];
