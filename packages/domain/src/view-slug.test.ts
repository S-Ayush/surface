// PLAN-021 S4 (SPEC-021 §3.4 item 3): a view's link is `/view/<id>/<slug>`, slugged like an issue.
//
// Mutation to check (nobody has run this test or shown it fails with it): make `viewSlug` return
// the name unchanged. The slug and URL tests fail.
import { describe, expect, it } from 'vitest';
import { issueSlug } from './issue.js';
import { viewPath, viewSlug, viewUrl } from './view-slug.js';

const ID = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';

describe('view links', () => {
  it('slug a name the way an issue title is slugged', () => {
    for (const name of ['Open bugs', 'ENG roadmap: Q4!', '  Ünïcode   name  ', '!!!', '']) {
      expect(viewSlug(name)).toBe(issueSlug(name));
    }
    expect(viewSlug('Open bugs')).toBe('open-bugs');
  });

  it('give /view/<id>/<slug>, or /view/<id> when the name has no letters or digits', () => {
    expect(viewPath(ID, 'Open bugs')).toBe(`/view/${ID}/open-bugs`);
    expect(viewPath(ID, '???')).toBe(`/view/${ID}`);
  });

  it('are absolute on the workspace address, whatever slashes it ends in', () => {
    expect(viewUrl('https://surface.example.com', ID, 'Open bugs')).toBe(
      `https://surface.example.com/view/${ID}/open-bugs`,
    );
    expect(viewUrl('https://surface.example.com//', ID, 'Open bugs')).toBe(
      `https://surface.example.com/view/${ID}/open-bugs`,
    );
    expect(viewUrl('https://example.com/surface/', ID, '')).toBe(
      `https://example.com/surface/view/${ID}`,
    );
  });
});
