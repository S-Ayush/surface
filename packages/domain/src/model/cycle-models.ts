/**
 * The `Cycle` model (SPEC-032 §4.1, §5): eager, team scope. Its groups are its team's, as a
 * workflow status's are.
 */
import { CYCLE_STATES } from '../cycle-rules.js';
import { defineModel, ref } from './define-model.js';
import { array, enumOf, int, json, str, timestamp, uuid } from './fields.js';

export const Cycle = defineModel('Cycle', {
  load: 'eager',
  fields: {
    teamId: uuid(),
    /** Per team, consecutive. */
    number: int(),
    /** Null: the cycle shows as "Cycle N" (`cycleDisplayName`). */
    name: str().nullable(),
    description: str().nullable(),
    startsAt: timestamp(),
    /** Exclusive. */
    endsAt: timestamp(),
    state: enumOf(CYCLE_STATES),
    completedAt: timestamp().nullable(),
    /** Numbers only, never issue ids or titles (§4.5). Set once, by the close. */
    snapshot: json().nullable(),
    groups: array(str()),
    createdAt: timestamp(),
    updatedAt: timestamp(),
  },
  refs: { team: ref('Team', 'teamId') },
  indexes: ['teamId'],
});
