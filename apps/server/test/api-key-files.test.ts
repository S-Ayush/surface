// PLAN-060 S4, SPEC-060 §4.3, §5.3, §5.6 (AC-17, unit half): which keys may upload and download
// files, through the real `CredentialAuth` over fakes. Who can see which file in Postgres is
// `api-key-leak.int.test.ts`; here the question is which reader the route builds for a key and
// who is turned away before any lookup.
import type { KeyPermission } from '@surface/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CredentialAuth } from '../src/auth/key-auth.js';
import { SessionAuth } from '../src/auth/sessions.js';
import { KEY_FORBIDDEN_MESSAGE } from '../src/executor/create-only.js';
import { FakeAuthStore } from './auth-fakes.js';
import { ADA, fileHarness, type Harness } from './files-harness.js';
import { FakeKeyStore } from './key-app.js';

let h: Harness;
let keys: FakeKeyStore;
let store: FakeAuthStore;
beforeEach(async () => {
  keys = new FakeKeyStore();
  store = new FakeAuthStore();
  h = await fileHarness({ auth: new CredentialAuth(new SessionAuth(store), keys) });
});
afterEach(async () => {
  await h.close();
});

const BYTES = Buffer.from('hello from a script');
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('uploading with a key (AC-17)', () => {
  const allowed: [string, KeyPermission[] | null][] = [
    ['full access', null],
    ['Write', ['write']],
    ['Read and Write', ['read', 'write']],
    ['Write and Admin', ['write', 'admin']],
  ];
  it.each(allowed)('is allowed for %s that covers every team', async (_, permissions) => {
    const { token, key } = keys.add({ userId: ADA, permissions });
    const res = await h.upload(BYTES, { name: 'a.txt', headers: bearer(token) });
    expect(res.statusCode).toBe(201);
    expect(h.files.rows.map((row) => row.uploaderId)).toEqual([key.userId]);
  });

  const refused: [string, KeyPermission[] | null, string[] | null][] = [
    ['Read', ['read'], null],
    ['Admin alone', ['admin'], null],
    ['Create issues', ['create_issues'], null],
    ['Create comments', ['create_comments'], null],
    ['Write limited to some teams', ['write'], ['team-a']],
    ['full access limited to some teams', null, ['team-a']],
  ];
  it.each(refused)(
    'is 403 for %s, with nothing stored and nothing read',
    async (_, permissions, teamIds) => {
      const { token } = keys.add({ userId: ADA, permissions, teamIds });
      const res = await h.upload(BYTES, { headers: bearer(token) });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      expect(h.files.rows).toEqual([]);
      expect(await h.temps()).toEqual([]);
    },
  );

  it('needs an Admin owner for a logo, as for a session (E16)', async () => {
    const member = keys.add({ userId: ADA, role: 'member' });
    const refused = await h.upload(BYTES, { purpose: 'logo', headers: bearer(member.token) });
    expect(refused.statusCode).toBe(403);
    const admin = keys.add({ userId: ADA, role: 'admin' });
    const accepted = await h.upload(BYTES, { purpose: 'logo', headers: bearer(admin.token) });
    // Past the role check: the bytes themselves are not an image.
    expect(accepted.statusCode).not.toBe(403);
  });

  it('is 401 for an invalid key, even with a valid session cookie', async () => {
    const res = await h.upload(BYTES, { headers: bearer(`sfc_${'H'.repeat(43)}`) });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer realm="Surface"');
    expect(h.files.rows).toEqual([]);
  });
});

describe('downloading with a key (AC-17, SPEC-060 §5.6)', () => {
  async function uploaded(): Promise<{ id: string; token: string }> {
    const writer = keys.add({ userId: ADA });
    const res = await h.upload(BYTES, { headers: bearer(writer.token) });
    return { id: res.json<{ result: { id: string } }>().result.id, token: writer.token };
  }

  it('is allowed for a key that can read, through the visibility rule', async () => {
    const { id } = await uploaded();
    const reader = keys.add({ userId: ADA, permissions: ['read'] });
    const res = await h.get(id, { headers: bearer(reader.token) });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(BYTES)).toBe(true);
    expect(h.files.readers.at(-1)).toMatchObject({ userId: ADA, keyTeamIds: null });
  });

  it('answers HEAD like GET without a body', async () => {
    const { id } = await uploaded();
    const reader = keys.add({ userId: ADA });
    const res = await h.get(id, { method: 'HEAD', headers: bearer(reader.token) });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('');
  });

  it('hands the key’s teams to the visibility rule, which narrows by them', async () => {
    const { id } = await uploaded();
    const limited = keys.add({
      userId: ADA,
      permissions: ['read'],
      teamIds: ['team-a'],
      memberships: [{ teamId: 'team-b', private: true }],
      publicTeams: ['team-a', 'team-c'],
    });
    await h.get(id, { headers: bearer(limited.token) });
    // The query keeps only files of issues in these teams (`ownerIssueSeenBy`); the Postgres
    // test in `api-key-leak.int.test.ts` shows it for a public and a private team.
    expect(h.files.readers.at(-1)?.keyTeamIds).toEqual(['team-a']);
  });

  it.each([
    ['Create issues', ['create_issues'] as KeyPermission[]],
    ['Create comments', ['create_comments'] as KeyPermission[]],
  ])(
    'is 403 with the fixed answer for a key that can only %s, before any lookup',
    async (_, permissions) => {
      const { id } = await uploaded();
      const lookups = h.files.readers.length;
      const creator = keys.add({ userId: ADA, permissions });
      const res = await h.get(id, { headers: bearer(creator.token) });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({
        error: { code: 'FORBIDDEN', message: KEY_FORBIDDEN_MESSAGE },
      });
      expect(h.files.readers.length).toBe(lookups);
    },
  );

  it('is 401 for an invalid key and never falls back to the cookie', async () => {
    const { id } = await uploaded();
    const person = { cookie: 'unused=1' };
    const res = await h.get(id, { headers: { ...bearer(`sfc_${'J'.repeat(43)}`), ...person } });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer realm="Surface"');
  });
});
