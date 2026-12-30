// Command-menu entries for the planning operations (SPEC-033 §7, SPEC-005 §4.1). "Create
// project…" goes to the projects page and opens the new-project dialog there.
import type { OperationCommand } from '../../command-menu/sources/operations.js';
import { requestNewProject } from './projects/new-project-request.js';

export const PLANNING_COMMANDS: Readonly<Record<string, OperationCommand>> = {
  'project.create': {
    suggest: false,
    refs: ({ target }) =>
      target.kind === 'team' && target.ids[0] !== undefined ? { team: { id: target.ids[0] } } : {},
    run: (ctx) => {
      requestNewProject();
      ctx.navigate?.('/projects');
    },
  },
};
