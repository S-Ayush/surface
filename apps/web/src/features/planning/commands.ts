// Command-menu entries for the planning operations (SPEC-033 §7, SPEC-005 §4.1). "Create
// project…" goes to the projects page, where the name field and the lead team are.
import type { OperationCommand } from '../../command-menu/sources/operations.js';

export const PLANNING_COMMANDS: Readonly<Record<string, OperationCommand>> = {
  'project.create': {
    suggest: false,
    refs: ({ target }) =>
      target.kind === 'team' && target.ids[0] !== undefined ? { team: { id: target.ids[0] } } : {},
    run: (ctx) => {
      ctx.navigate?.('/projects');
    },
  },
};
