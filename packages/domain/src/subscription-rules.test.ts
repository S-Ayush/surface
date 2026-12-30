// SPEC-040 §4.2 (PLAN-040 S1): the subscription rule both sides read.
import { describe, expect, it } from 'vitest';
import { isSubscribed, subscriptionId } from './subscription.js';

const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const BOB = '0192f0c1-7e5a-7b3c-9d4e-0000000000b0';
const ISSUE = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';

describe('subscriptionId', () => {
  it('is the same for the same issue and user in any case, and differs otherwise', () => {
    expect(subscriptionId(ISSUE.toUpperCase(), ADA)).toBe(subscriptionId(ISSUE, ADA));
    expect(subscriptionId(ISSUE, BOB)).not.toBe(subscriptionId(ISSUE, ADA));
    expect(subscriptionId(ISSUE, ADA)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5/);
  });
});

describe('isSubscribed', () => {
  const issue = { creatorId: ADA, assigneeId: BOB };

  it('follows the creator and the assignee when they have no row', () => {
    expect(isSubscribed(undefined, issue, ADA)).toBe(true);
    expect(isSubscribed(undefined, issue, BOB)).toBe(true);
    expect(isSubscribed(undefined, { creatorId: ADA, assigneeId: null }, BOB)).toBe(false);
  });

  it('lets the row decide, so an unsubscribed creator stays unsubscribed', () => {
    expect(isSubscribed({ active: false }, issue, ADA)).toBe(false);
    expect(isSubscribed({ active: true }, issue, 'someone else')).toBe(true);
  });
});
