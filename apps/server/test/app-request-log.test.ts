// SPEC-023 AC-25, E47 / SPEC-004 §10: request lines never carry an app page's query string.
import { afterEach, describe, expect, it } from 'vitest';
import { REDACTED } from '../src/logger.js';
import { testApp, type TestApp } from './helpers.js';

describe('request logs for the app routes', () => {
  let t: TestApp;
  afterEach(async () => {
    await t.app.close();
  });

  it('logs /search?q=… as /search, with no search words', async () => {
    t = await testApp();
    await t.app.inject({ url: '/search?q=secret-words' });
    const text = t.logs.text();
    expect(text).not.toContain('secret-words');
    const urls = t.logs.lines.map((l) => (l['req'] as { url?: string } | undefined)?.url);
    expect(urls).toContain('/search');
  });

  it.each([
    ['/new?title=secret-title&description=secret-body', '/new'],
    ['/team/ENG/new?title=secret-title', '/team/ENG/new'],
    ['/team/ENG/issues?filter=secret-filter', '/team/ENG/issues'],
  ])('logs %s as %s', async (url, logged) => {
    t = await testApp();
    await t.app.inject({ url, headers: { referer: 'https://x.test/search?q=secret-ref' } });
    const text = t.logs.text();
    expect(text).not.toMatch(/secret-/);
    const urls = t.logs.lines.map((l) => (l['req'] as { url?: string } | undefined)?.url);
    expect(urls).toContain(logged);
  });

  it('keeps the query of a server path, with credentials masked', async () => {
    t = await testApp();
    await t.app.inject({ url: '/api/nope?a=1&token=secret-token' });
    const text = t.logs.text();
    expect(text).not.toContain('secret-token');
    expect(text).toContain(`/api/nope?a=1&token=${REDACTED}`);
  });
});
