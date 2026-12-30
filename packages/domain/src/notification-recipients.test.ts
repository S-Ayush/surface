// SPEC-040 AC-3 (§4.3; PLAN-040 S1): each row of the table notifies exactly its recipients, never
// the actor, at most one type per user. Mention and triage events are made by hand: PLAN-041 and
// PLAN-042 emit them.
import { describe, expect, it } from 'vitest';
import {
  canNotify,
  recipientsOf,
  type NotifiableEvent,
  type RecipientFacts,
} from './notification.js';

const CATEGORIES: Record<string, string> = {
  todo: 'unstarted',
  doing: 'started',
  done: 'completed',
  shipped: 'completed',
  canceled: 'canceled',
  dup: 'duplicate',
};

const facts = (overrides: Partial<RecipientFacts> = {}): RecipientFacts => ({
  actorId: 'actor',
  creatorId: 'creator',
  assigneeId: 'assignee',
  subscribers: ['creator', 'assignee', 'follower', 'actor'],
  triageMembers: ['triager', 'actor'],
  categoryOfStatus: (id) => CATEGORIES[id],
  ...overrides,
});

/** The type each user gets with every category on: the first that matches. */
const of = (event: NotifiableEvent, overrides?: Partial<RecipientFacts>) =>
  Object.fromEntries(
    [...recipientsOf(event, facts(overrides))].map(([user, types]) => [user, types[0]]),
  );

const update = (changes: object, data?: object): NotifiableEvent => ({
  type: 'issue.updated',
  changes,
  data,
});

describe('recipientsOf', () => {
  it('tells a new assignee, whether the issue is new or changed', () => {
    const created: NotifiableEvent = { type: 'issue.created', data: { assigneeId: 'assignee' } };
    expect(of(created)).toEqual({ assignee: 'assigned' });
    expect(of(update({ assigneeId: { from: null, to: 'assignee' } }))).toEqual({
      assignee: 'assigned',
    });
    expect(of(update({ assigneeId: { from: 'assignee', to: null } }))).toEqual({});
    expect(of({ type: 'issue.created', data: { assigneeId: 'actor' } })).toEqual({});
  });

  it('keeps every type that matches, in the table’s order, for the settings to choose from', () => {
    const event = update({
      assigneeId: { from: null, to: 'assignee' },
      statusId: { from: 'doing', to: 'done' },
      priority: { from: 0, to: 1 },
    });
    expect(recipientsOf(event, facts()).get('assignee')).toEqual([
      'assigned',
      'status_changed',
      'made_urgent',
    ]);
  });

  it('tells subscribers when a comment is written, never its author', () => {
    expect(of({ type: 'comment.created' })).toEqual({
      creator: 'commented',
      assignee: 'commented',
      follower: 'commented',
    });
  });

  it('gives a mentioned user one entry, the mention', () => {
    expect(of({ type: 'comment.created', data: { mentioned: ['follower', 'actor'] } })).toEqual({
      follower: 'mentioned',
      creator: 'commented',
      assignee: 'commented',
    });
  });

  it('tells subscribers when an issue closes, and only then', () => {
    expect(of(update({ statusId: { from: 'doing', to: 'done' } }))).toEqual({
      creator: 'status_changed',
      assignee: 'status_changed',
      follower: 'status_changed',
    });
    expect(Object.keys(of(update({ statusId: { from: 'done', to: 'canceled' } })))).toHaveLength(3);
    expect(Object.keys(of(update({ statusId: { from: 'todo', to: 'dup' } })))).toHaveLength(3);
    expect(of(update({ statusId: { from: 'done', to: 'shipped' } }))).toEqual({});
    expect(of(update({ statusId: { from: 'done', to: 'todo' } }))).toEqual({});
  });

  it('tells the assignee when the issue turns urgent', () => {
    expect(of(update({ priority: { from: 0, to: 1 } }))).toEqual({ assignee: 'made_urgent' });
    expect(of(update({ priority: { from: 1, to: 2 } }))).toEqual({});
  });

  it('tells triage members about a new triage issue, and the creator its outcome', () => {
    expect(of({ type: 'issue.created', data: { triage: true } })).toEqual({
      triager: 'triage_new',
    });
    expect(of({ type: 'issue.triaged', data: { outcome: 'accepted' } })).toEqual({
      creator: 'triage_outcome',
    });
    expect(of(update({ statusId: { from: 'todo', to: 'canceled' } }, { triaged: true }))).toEqual({
      assignee: 'status_changed',
      follower: 'status_changed',
    });
  });

  it('queues only the events the table can match', () => {
    for (const event of [
      { type: 'comment.created' },
      { type: 'issue.triaged' },
      { type: 'issue.created', data: { assigneeId: 'a' } },
      update({ statusId: { from: 'a', to: 'b' } }),
      update({ priority: { from: 0, to: 1 } }),
      { type: 'project.updated', data: { mentioned: ['a'] } },
    ]) {
      expect(canNotify(event), event.type).toBe(true);
    }
    for (const event of [
      { type: 'issue.created', data: { assigneeId: null } },
      update({ title: { from: 'a', to: 'b' } }),
      update({ priority: { from: 1, to: 2 } }),
      { type: 'comment.updated' },
      { type: 'team.member_removed' },
    ]) {
      expect(canNotify(event), event.type).toBe(false);
    }
  });
});
