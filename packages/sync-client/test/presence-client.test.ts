// PLAN-045 S3: the client's presence (SPEC-045 §5.2, AC-1, E-9, E-10), with fake timers.
import {
  PRESENCE_EDITING_IDLE_MS,
  PRESENCE_REPEAT_MS,
  type ClientMessage,
} from '@surface/sync-protocol';
import { observable, runInAction } from 'mobx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PresenceClient, type PresenceSubject } from '../src/presence.js';
import { globalTimers } from '../src/socket.js';

const issue: PresenceSubject = 'issue:0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';
const project: PresenceSubject = 'project:0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7c';
const leo = { id: '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7d', state: 'editing' as const };

let sent: string[];
let hidden: boolean;
let show: () => void;
const online = observable.box(true);
const held = observable.box(true);
let client: PresenceClient;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  hidden = false;
  runInAction(() => {
    online.set(true);
    held.set(true);
  });
  client = new PresenceClient({
    send: (message: ClientMessage) => {
      if (!online.get()) return false;
      if (message.t === 'presence') {
        sent.push(`${message.state} ${message.subject.split(':')[0] ?? ''}`);
      }
      return true;
    },
    online: () => online.get(),
    holds: () => held.get(),
    timers: globalTimers,
    visibility: {
      hidden: () => hidden,
      subscribe: (listener) => {
        show = listener;
        return () => undefined;
      },
    },
  });
});
afterEach(() => {
  client.close();
  vi.useRealTimers();
});

describe('presence on the client', () => {
  it('announces viewing, then editing until 10 s after the last change, then left', () => {
    const page = client.open(issue);
    page.changed();
    vi.advanceTimersByTime(PRESENCE_EDITING_IDLE_MS - 1);
    page.changed();
    vi.advanceTimersByTime(PRESENCE_EDITING_IDLE_MS);
    page.close();
    page.close();
    expect(sent).toEqual(['viewing issue', 'editing issue', 'viewing issue', 'left issue']);
  });

  it('repeats its state every 30 s and after a reconnect', () => {
    client.open(issue);
    vi.advanceTimersByTime(PRESENCE_REPEAT_MS * 2);
    client.connected();
    expect(sent).toEqual(Array.from({ length: 4 }, () => 'viewing issue'));
  });

  it('leaves while the tab is hidden and returns when it shows', () => {
    client.open(issue);
    hidden = true;
    show();
    vi.advanceTimersByTime(PRESENCE_REPEAT_MS);
    hidden = false;
    show();
    expect(sent).toEqual(['viewing issue', 'left issue', 'viewing issue']);
  });

  it('announces the page opened last, and the one under it again when that closes', () => {
    client.open(issue);
    const peek = client.open(project);
    peek.close();
    expect(sent).toEqual(['viewing issue', 'viewing project', 'viewing issue']);
  });

  it('keeps the list of the announced page only, and shows nobody offline', () => {
    const page = client.open(issue);
    client.receive({ t: 'presence', subject: project, users: [leo] });
    expect(client.users(project)).toEqual([]);
    client.receive({ t: 'presence', subject: issue, users: [leo] });
    expect(client.users(issue)).toEqual([leo]);
    runInAction(() => online.set(false));
    expect(client.users(issue)).toEqual([]);
    runInAction(() => online.set(true));
    page.close();
    expect(client.users(issue)).toEqual([]);
  });

  it('drops the list when the subject is no longer held, leaves and announces it again', () => {
    client.open(issue);
    client.receive({ t: 'presence', subject: issue, users: [leo] });
    runInAction(() => held.set(false));
    expect(client.users(issue)).toEqual([]);
    expect(sent).toEqual(['viewing issue', 'left issue', 'viewing issue']);
    // Archived while open: the server still sees this user on it and answers.
    client.receive({ t: 'presence', subject: issue, users: [leo] });
    expect(client.users(issue)).toEqual([leo]);
  });

  it('says nothing for a page under another one that is no longer held', () => {
    client.open(issue);
    client.open(project);
    runInAction(() => held.set(false));
    expect(sent).toEqual(['viewing issue', 'viewing project', 'left project', 'viewing project']);
  });
});
