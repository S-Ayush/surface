// Templates in the command menu (SPEC-044 §3.1, §7): "Create issue from template…" (`Alt+C`)
// lists the templates of the user's teams, the team on screen first; "New template" opens the
// editor of that team.
import { Team } from '@surface/domain/model';
import { commandTitle } from '../../commands/catalog.js';
import { readTemplates } from '../../features/templates/model.js';
import { templateRequest } from '../../features/templates/use/request.js';
import type { Command, CommandContext, CommandPage, CommandSource } from '../model.js';
import { shortcutsFor } from './shortcuts.js';

const routeKey = (ctx: CommandContext) => /\/(?:team|teams)\/([^/]+)/.exec(ctx.route)?.[1];

/** The team on screen (one the user can see, a member or not), then the user's other teams. */
function orderedTeams(ctx: CommandContext) {
  const key = routeKey(ctx)?.toUpperCase();
  const current = ctx.store?.pool.all(Team).find((t) => t.key.toUpperCase() === key);
  const mine = ctx.teams().filter((t) => t.id !== current?.id);
  return current === undefined
    ? mine
    : [{ id: current.id, key: current.key, name: current.name }, ...mine];
}

function templatesPage(ctx: CommandContext): CommandPage {
  return {
    title: 'Create issue from template',
    placeholder: 'Search templates…',
    empty: 'No matching templates',
    items: () => {
      if (ctx.store === null) return [];
      const templates = readTemplates(ctx.store.pool);
      const teams = orderedTeams(ctx);
      const items = teams.flatMap((team) =>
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
      const first = teams[0];
      if (items.length > 0 || first === undefined) return items;
      // §7: nothing anywhere, so the list offers the way to add one.
      return [
        {
          id: 'templates-empty',
          title: `None of your teams has templates. Open ${first.key} template settings`,
          run: () => ctx.navigate?.(`/settings/teams/${first.key}/templates`),
        },
      ];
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
    // A member's team: the editor isn't offered to someone who can't save.
    const key = routeKey(ctx)?.toUpperCase();
    const team = ctx.teams().find((t) => t.key.toUpperCase() === key) ?? ctx.teams()[0];
    if (team !== undefined) ctx.navigate?.(`/settings/teams/${team.key}/templates/new`);
  },
};

export const templatesSource: CommandSource = () => [CREATE_FROM_TEMPLATE, newTemplate];
