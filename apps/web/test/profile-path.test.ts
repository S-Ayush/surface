import { describe, expect, it } from 'vitest';
import { profilePath } from '../src/features/directory/profile-path.js';

describe('profilePath', () => {
  it('opens Assigned at the handle and Created below it', () => {
    expect(profilePath('ada')).toBe('/profiles/ada');
    expect(profilePath('ada', 'created')).toBe('/profiles/ada/created');
  });

  it('keeps a handle with a slash inside one segment', () => {
    expect(profilePath('a/b')).toBe('/profiles/a%2Fb');
  });
});
