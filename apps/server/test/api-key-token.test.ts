// PLAN-060 S3a, SPEC-060 §4.2 and AC-1 (the token half): the format, the randomness, what is
// stored. No Postgres. Results: PLAN-060's S3a "As built" note.
// The other half of AC-1, that no output but `apiKey.create`'s holds the token, is S3b's.
import { createHash } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  API_KEY_DISPLAY_PREFIX_LENGTH,
  API_KEY_TOKEN_LENGTH,
  hashApiKeyToken,
  isApiKeyTokenShape,
  newApiKeyToken,
} from '../src/auth/api-keys.js';

// The real `randomBytes`, wrapped so a test can see how it was called.
const randomBytesCalls = vi.hoisted(() => [] as number[]);
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<{ randomBytes: (size: number) => Buffer }>();
  return {
    ...real,
    randomBytes: (size: number) => {
      randomBytesCalls.push(size);
      return real.randomBytes(size);
    },
  };
});

const BASE64URL = /^[A-Za-z0-9_-]+$/;

describe('the API key token (SPEC-060 §4.2, AC-1)', () => {
  it('is sfc_ and 43 base64url characters, 47 in all', () => {
    const { token } = newApiKeyToken();
    expect(token.startsWith('sfc_')).toBe(true);
    expect(token.slice(4)).toHaveLength(43);
    expect(token.slice(4)).toMatch(BASE64URL);
    expect(token).toHaveLength(47);
    expect(API_KEY_TOKEN_LENGTH).toBe(47);
  });

  it('is made from 32 bytes of crypto.randomBytes, which is 256 bits', () => {
    randomBytesCalls.length = 0;
    const { token } = newApiKeyToken();
    expect(randomBytesCalls).toEqual([32]);
    // 32 bytes decode back from the 43 characters.
    expect(Buffer.from(token.slice(4), 'base64url')).toHaveLength(32);
  });

  it('is different every time', () => {
    const tokens = new Set(Array.from({ length: 500 }, () => newApiKeyToken().token));
    expect(tokens.size).toBe(500);
  });

  it('stores only the SHA-256 of the whole token, in hex', () => {
    const { token, keyHash } = newApiKeyToken();
    expect(keyHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiKeyToken(token)).toBe(keyHash);
    // The prefix is not part of what is hashed, and the token is not part of the hash.
    expect(hashApiKeyToken(token.slice(4))).not.toBe(keyHash);
    expect(keyHash).not.toContain(token.slice(4, 12));
  });

  it('keeps the first 8 characters, sfc_ and 4 more, for display only', () => {
    const { token, prefix } = newApiKeyToken();
    expect(prefix).toBe(token.slice(0, 8));
    expect(prefix).toHaveLength(8);
    expect(API_KEY_DISPLAY_PREFIX_LENGTH).toBe(8);
    // Far too little to find or guess a key from.
    expect(token.startsWith(prefix)).toBe(true);
    expect(prefix).not.toBe(token);
  });

  it('holds nothing but the three values a row needs', () => {
    const made = newApiKeyToken();
    expect(Object.keys(made).sort()).toEqual(['keyHash', 'prefix', 'token']);
  });
});

describe('isApiKeyTokenShape (SPEC-060 §4.3: a malformed key needs no lookup)', () => {
  it('accepts what newApiKeyToken makes', () => {
    for (let i = 0; i < 50; i++) expect(isApiKeyTokenShape(newApiKeyToken().token)).toBe(true);
  });

  it('refuses a wrong prefix, a wrong length and characters outside base64url', () => {
    const { token } = newApiKeyToken();
    const random = token.slice(4);
    for (const bad of [
      '',
      'sfc_',
      token.slice(0, -1),
      `${token}A`,
      `SFC_${random}`,
      `sfc-${random}`,
      ` ${token}`,
      `${token} `,
      `${token}\n`,
      `sfc_${random.slice(0, -1)}+`,
      `sfc_${random.slice(0, -1)}=`,
      `sfc_${random.slice(0, -1)}/`,
      `sfc_${random.slice(0, -1)}é`,
      `${token},${token}`,
    ]) {
      expect(isApiKeyTokenShape(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('accepts exactly sfc_ plus 43 base64url characters (property)', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (value) => {
        const expected = /^sfc_[A-Za-z0-9_-]{43}$/.test(value);
        expect(isApiKeyTokenShape(value)).toBe(expected);
      }),
      propertyParameters({ seed: 20261130, numRuns: 400 }),
    );
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9_-]{43}$/), (random) =>
        isApiKeyTokenShape(`sfc_${random}`),
      ),
      propertyParameters({ seed: 20261131, numRuns: 200 }),
    );
  });
});
