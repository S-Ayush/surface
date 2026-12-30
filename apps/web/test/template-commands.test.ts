// PLAN-044 S4 (SPEC-044 §3, AC-2, AC-5): the order of "Create issue from template…".
import { Team, Template } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import { CREATE_FROM_TEMPLATE } from '../src/command-menu/sources/templates.js';
import type { CommandContext } from '../src/command-menu/model.js';

const team = (id: string, key: string) => ({ id, key, name: key });
const ENG = team('eng', 'ENG');
const DES = team('des', 'DES');
const OPS = team('ops', 'OPS');

function items(route: string, templates: readonly { teamId: string; name: string }[]) {
  const ctx = {
    route,
    teams: () => [ENG, DES],
    navigate: () => undefined,
    store: {
      pool: {
        all: (model: unknown) =>
          model === Team
            ? [ENG, DES, OPS]
            : model === Template
              ? templates.map((t) => ({ ...t, id: t.name, note: '', data: {} }))
              : [],
      },
    },
  } as unknown as CommandContext;
  return (
    CREATE_FROM_TEMPLATE.page?.(ctx)
      .items()
      .map((i) => i.title) ?? []
  );
}

const all = [
  { teamId: 'eng', name: 'Bug' },
  { teamId: 'des', name: 'Poster' },
  { teamId: 'ops', name: 'Outage' },
];

describe('the template list', () => {
  it('puts the team on screen first, a team the user isn’t in included', () => {
    expect(items('/team/OPS/all', all)).toEqual(['Outage · OPS', 'Bug · ENG', 'Poster · DES']);
    expect(items('/team/DES/all', all)).toEqual(['Poster · DES', 'Bug · ENG']);
  });

  it('offers the settings page when there is none', () => {
    expect(items('/team/ENG/all', [])).toEqual([
      'None of your teams has templates. Open ENG template settings',
    ]);
  });
});
