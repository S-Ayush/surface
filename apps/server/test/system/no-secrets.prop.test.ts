// SPEC-072 §5, AC-14: `system.get` holds no credential, whatever SMTP_URL and DATABASE_URL are.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, type Config } from '../../src/config.js';
import { createSystemService, smtpAddress } from '../../src/handlers/system/service.js';
import { statusPool } from './fake-status-db.js';

/** In every generated secret, so any part of one in the answer is found. */
const MARK = 'Zq7x';

/** Anything a password may hold, encoded or written as it is. */
const secret = fc
  .tuple(fc.array(fc.constantFrom(...'abc019/?#@:%&=. +-_'), { maxLength: 8 }), fc.boolean())
  .map(([chars, encode]) => {
    const raw = `${MARK}${chars.join('')}${MARK}`;
    return encode ? encodeURIComponent(raw) : raw;
  });

function configOf(env: Record<string, string>): Config | undefined {
  try {
    return loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return undefined;
    throw error;
  }
}

describe('system.get holds no credential (AC-14)', () => {
  it('for any SMTP_URL and DATABASE_URL the configuration accepts', async () => {
    let accepted = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('smtp', 'smtps'),
        secret,
        secret,
        secret,
        async (protocol, user, password, databasePassword) => {
          const config = configOf({
            SURFACE_URL: 'https://surface.example.com',
            SESSION_SECRET: 'a'.repeat(64),
            DATABASE_URL: `postgres://surface:${databasePassword}@db.internal:5432/surface`,
            SMTP_URL: `${protocol}://${user}:${password}@mail.example.com:2525`,
            SMTP_FROM: 'surface@example.com',
            DATA_DIR: '/nonexistent-surface-data',
          });
          if (!config) return;
          accepted++;
          const service = createSystemService({
            config,
            pool: statusPool().pool,
            build: { version: '1.0.0', commit: 'dev' },
            startedAt: new Date(0),
            log: { warn: () => undefined },
            freeBytes: () => Promise.resolve(1),
          });
          const answer = JSON.stringify(await service.read());
          expect(answer).not.toContain(MARK);
          expect(answer).not.toContain('db.internal');
          expect(answer).not.toContain('nonexistent-surface-data');
        },
      ),
      propertyParameters({ seed: 20261230, numRuns: 300 }),
    );
    expect(accepted).toBeGreaterThan(0);
  });

  it.each([
    'smtp://user:12/34@mail.example.com',
    'smtp://user:12?34@mail.example.com',
    'smtp://user:12#34@mail.example.com',
  ])('shows no address for %s, which parses the user as the host', (url) => {
    expect(smtpAddress(url)).toEqual({ host: null, port: null });
  });
});
