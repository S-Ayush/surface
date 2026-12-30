// SPEC-034 §7: "Create project…" from Mod+K opens the dialog, on a projects page already open (a
// team's page, a saved view) as much as from elsewhere.
import { projectCreate } from '@surface/operations';
import { describe, expect, it, vi } from 'vitest';
import type { CommandContext } from '../src/command-menu/model.js';
import { PLANNING_COMMANDS } from '../src/features/planning/commands.js';
import { onNewProjectRequest } from '../src/features/planning/projects/new-project-request.js';

function run() {
  const navigate = vi.fn();
  const command = PLANNING_COMMANDS['project.create'];
  if (command === undefined || !('run' in command)) throw new Error('project.create has no run');
  void command.run({ navigate } as unknown as CommandContext, projectCreate);
  return navigate;
}

describe('Create project…', () => {
  it('opens the dialog on the projects page that is open, without leaving it', () => {
    const open = vi.fn();
    const stop = onNewProjectRequest(open);
    const navigate = run();
    stop();
    expect(open).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('goes to the projects page from elsewhere, which then opens it', () => {
    const navigate = run();
    expect(navigate).toHaveBeenCalledWith('/projects');
    const open = vi.fn();
    onNewProjectRequest(open)();
    expect(open).toHaveBeenCalledOnce();
  });
});
