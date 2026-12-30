// SPEC-071 AC-4, §4.3: whatever text reaches a line's fields, none of it is stored.
import { propertyParameters } from '@surface/config/properties';
import { AUDIT_ACTIONS } from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { entryOfLine } from '../src/audit/store.js';
import type { AuditFields } from '../src/auth/audit.js';

const SECRET = 'Zq9-SECRET-';
const secret = fc.string({ maxLength: 40 }).map((text) => `${SECRET}${text}`);

/** Every field of a line, each holding typed text, also where only an enum or id belongs. */
const fields = fc.record(
  Object.fromEntries(
    [
      'userId',
      'actorId',
      'ip',
      'sessionId',
      'reason',
      'method',
      'from',
      'to',
      'issueId',
      'teamId',
      'apiKeyId',
      'inviteId',
      'role',
      'via',
      'projectId',
      'documentId',
      'workspaceId',
      'kind',
      'backupAt',
      'operation',
      'email',
      'password',
      'token',
      'name',
      'title',
      'prefix',
    ].map((key) => [key, secret]),
  ),
  { requiredKeys: [] },
);
const nested = fc.record({
  changes: fc.oneof(
    fc.array(secret, { maxLength: 3 }),
    fc.dictionary(secret, fc.record({ from: secret, to: secret }), { maxKeys: 2 }),
    fc.record({ mcpEnabled: fc.record({ from: secret, to: secret }) }),
  ),
  teamIds: fc.array(secret, { maxLength: 3 }),
});

describe('no typed text reaches the table', () => {
  it('holds for every action', () => {
    fc.assert(
      fc.property(fc.constantFrom(...AUDIT_ACTIONS), fields, nested, (event, flat, deep) => {
        const entry = entryOfLine(
          { event, fields: { ...flat, ...deep } as unknown as AuditFields, message: 'x' },
          {
            actorKind: 'user',
            actorId: flat['actorId'],
            ip: flat['ip'],
            now: new Date(0),
            log: { error: () => undefined },
          },
        );
        expect(JSON.stringify(entry ?? {})).not.toContain(SECRET);
      }),
      propertyParameters({ seed: 20261230, numRuns: 500 }),
    );
  });
});
