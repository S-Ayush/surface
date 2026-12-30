/**
 * Issue templates (SPEC-044 §4): eager, per team, in the team's sync groups like its statuses
 * (permissions.md §2). `data` is `TemplateData`, read with `readTemplateData`.
 */
import { defineModel, ref } from './define-model.js';
import { array, enumOf, json, str, timestamp, uuid } from './fields.js';

/** Only issue templates exist in v1. */
export const TEMPLATE_KINDS = ['issue'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export const Template = defineModel('Template', {
  load: 'eager',
  fields: {
    teamId: uuid(),
    /** 1 to 80 characters, trimmed, unique per team ignoring case. */
    name: str(),
    /** 0 to 255 characters; empty means none. */
    note: str(),
    kind: enumOf(TEMPLATE_KINDS),
    data: json(),
    creatorId: uuid(),
    groups: array(str()),
    createdAt: timestamp(),
    updatedAt: timestamp(),
  },
  refs: {
    team: ref('Team', 'teamId'),
    creator: ref('User', 'creatorId'),
  },
  indexes: ['teamId'],
});
