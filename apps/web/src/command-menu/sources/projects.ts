// Projects in the command menu (SPEC-034 §3, §7, AC-6): one entry per project the replica holds, so
// a private team's project is there only for its members. They show for a typed query, and alone
// after the `p ` prefix (`rankCommands`).
import { projectChoices } from '../../features/planning/planning-nav.js';
import type { Command, CommandSource } from '../model.js';

export const projectsSource: CommandSource = (ctx): readonly Command[] => {
  const { navigate, store } = ctx;
  if (navigate === undefined || store === null) return [];
  return projectChoices(store.pool).map((project): Command => ({
    id: `project:${project.id}`,
    title: project.title,
    section: 'projects',
    keywords: project.keywords,
    run: () => {
      navigate(project.path);
    },
  }));
};
