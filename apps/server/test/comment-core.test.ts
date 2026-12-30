// PLAN-041 S2: a comment holding only a mention can be sent (SPEC-041 AC-9).
import { COMMENT_MESSAGES } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { commentDoc } from '../src/handlers/comments/core.js';

const ANA = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';

describe('commentDoc (AC-9)', () => {
  it('accepts a body that is only a mention', () => {
    expect(() => commentDoc(`[@ana](surface:user/${ANA})`)).not.toThrow();
  });

  it('still refuses a blank body', () => {
    expect(() => commentDoc('   ')).toThrow(COMMENT_MESSAGES.empty);
  });
});
