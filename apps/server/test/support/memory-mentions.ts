/** The people and issues an in-memory workspace lets a mention name (SPEC-041). */
import type { LinkLookup } from '../../src/mentions/link.js';
import type { UserNames } from '../../src/mentions/text.js';

export interface MemoryMentions extends UserNames {
  /** User id to display name, and whether the user is active. */
  readonly people: Map<string, { displayName: string; active: boolean }>;
  /** Identifier to issue id, for the issues the actor can see. */
  readonly issues: Map<string, string>;
  readonly lookup: LinkLookup;
}

export function memoryMentions(): MemoryMentions {
  const people = new Map<string, { displayName: string; active: boolean }>();
  const issues = new Map<string, string>();
  return {
    people,
    issues,
    userNames: (ids) =>
      Promise.resolve(
        new Map(
          ids.flatMap((id) => {
            const person = people.get(id);
            return person === undefined ? [] : [[id, person.displayName] as const];
          }),
        ),
      ),
    lookup: {
      users: (names) =>
        Promise.resolve(
          new Map(
            [...people].flatMap(([id, person]) => {
              const name = person.displayName.toLowerCase();
              return person.active && names.includes(name) ? [[name, id] as const] : [];
            }),
          ),
        ),
      issues: (identifiers) =>
        Promise.resolve(new Map([...issues].filter(([key]) => identifiers.includes(key)))),
    },
  };
}
