// What a chip says now (SPEC-041 §7 "Resolving"): people and projects from the replica, issues from
// the replica or one batched `issue.lookup`. An id the server leaves out reads the same whether it
// is private, deleted or made up (§5), so nothing here may tell them apart.
import { onReplicaReload } from '../../app/replica-reload.js';
import {
  issueIdentifier,
  issuePath,
  MENTION_FALLBACK_LABEL,
  type DocNodeJSON,
  type MentionLabel,
  type MentionRef,
  type StatusCategory,
} from '@surface/domain';
import { Issue, Project, Team, User, WorkflowStatus } from '@surface/domain/model';
import { docToMarkdown } from '@surface/editor/schema';
import { ISSUE_LOOKUP_LIMIT, issueLookup } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { observable, runInAction } from 'mobx';
import { csrfFetch } from '../../app/http.js';
import { postOperation } from '../files/operation.js';
import { profilePath } from '../directory/profile-path.js';
import { projectPath } from '../planning/planning-nav.js';

export type ChipView =
  | {
      readonly state: 'user';
      readonly label: string;
      readonly name: string;
      readonly href: string;
      readonly me: boolean;
      readonly deactivated: boolean;
    }
  | {
      readonly state: 'issue';
      readonly label: string;
      readonly identifier: string;
      readonly title: string;
      readonly href: string;
      readonly status: {
        readonly category: StatusCategory;
        readonly name: string;
        readonly color: string | null;
      };
    }
  | {
      readonly state: 'project';
      readonly label: string;
      readonly href: string;
      readonly icon: string | null;
      readonly color: string;
    }
  /** `loading` and `offline` are only for issues the replica doesn't hold. */
  | { readonly state: 'loading' | 'offline' | 'inaccessible'; readonly label: string };

export interface LookedUpIssue {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly status: {
    readonly id: string;
    readonly name: string;
    readonly category: StatusCategory;
  };
}

/** Null when the request didn't get an answer. */
export type LookupIssues = (ids: readonly string[]) => Promise<readonly LookedUpIssue[] | null>;

export type ResolverStore = Pick<SyncStore, 'pool' | 'connection'>;

export const LOOKUP_DELAY_MS = 50;

export class MentionResolver {
  readonly #store: ResolverStore;
  readonly #me: string | null;
  readonly #lookup: LookupIssues;
  /** Raised when answers are forgotten, so one still on its way is dropped. */
  #generation = 0;
  /** Answers for the session. Null: not an issue this person can see. */
  readonly #answers = observable.map<string, LookedUpIssue | null>({}, { deep: false });
  /** Asked and not answered: shown as offline until something asks again. */
  readonly #failed = observable.set<string>();
  readonly #wanted = new Set<string>();
  readonly #asking = new Set<string>();
  #scheduled = false;

  constructor(store: ResolverStore, me: string | null, lookup: LookupIssues) {
    this.#store = store;
    this.#me = me;
    this.#lookup = lookup;
    store.pool.onRowChange((model, id) => {
      if (model !== 'Team') return;
      // The row is read after the change is done (`onRowChange`).
      queueMicrotask(() => {
        if (store.pool.get(Team, id) === undefined) this.forget();
      });
    });
  }

  /** Access may be gone, with a team or a reloaded replica: no looked-up title outlives it (§5). */
  forget(): void {
    this.#generation += 1;
    runInAction(() => {
      this.#answers.clear();
      this.#failed.clear();
    });
  }

  view(mention: MentionRef): ChipView {
    const { pool } = this.#store;
    const unknown = { state: 'inaccessible', label: MENTION_FALLBACK_LABEL[mention.kind] } as const;
    switch (mention.kind) {
      case 'user': {
        const user = pool.get(User, mention.id);
        if (user === undefined) return unknown;
        return {
          state: 'user',
          label: `@${user.displayName}`,
          name: user.name,
          href: profilePath(user.displayName),
          me: user.id === this.#me,
          deactivated: !user.active,
        };
      }
      case 'project': {
        const project = pool.get(Project, mention.id);
        if (project === undefined || project.deletedAt !== null) return unknown;
        return {
          state: 'project',
          label: project.name,
          href: projectPath(project.id),
          icon: project.icon,
          color: project.color,
        };
      }
      case 'issue':
        return this.#issue(mention.id) ?? unknown;
      case 'document':
        // Documents arrive with PLAN-041 S5.
        return unknown;
    }
  }

  #issue(id: string): ChipView | null {
    const { pool } = this.#store;
    const issue = pool.get(Issue, id);
    if (issue !== undefined) {
      if (issue.deletedAt !== null) return null;
      const team = pool.get(Team, issue.teamId);
      const status = pool.get(WorkflowStatus, issue.statusId);
      if (team !== undefined && status !== undefined && issue.number !== null) {
        return issueChip(issueIdentifier(team.key, issue.number), issue.title, {
          category: status.category,
          name: status.name,
          color: status.color,
        });
      }
    }
    const answer = this.#answers.get(id);
    if (answer === null) return null;
    if (answer !== undefined) {
      return issueChip(answer.identifier, answer.title, {
        category: answer.status.category,
        name: answer.status.name,
        color: pool.get(WorkflowStatus, answer.status.id)?.color ?? null,
      });
    }
    const connection = this.#store.connection;
    if (connection === 'offline' || connection === 'revoked' || this.#failed.has(id)) {
      return { state: 'offline', label: 'Issue (offline)' };
    }
    this.#ask(id);
    return { state: 'loading', label: 'Issue' };
  }

  #ask(id: string): void {
    if (this.#asking.has(id)) return;
    this.#wanted.add(id);
    if (this.#scheduled) return;
    this.#scheduled = true;
    setTimeout(() => {
      void this.#send();
    }, LOOKUP_DELAY_MS);
  }

  async #send(): Promise<void> {
    this.#scheduled = false;
    const ids = [...this.#wanted];
    this.#wanted.clear();
    for (const id of ids) this.#asking.add(id);
    for (let at = 0; at < ids.length; at += ISSUE_LOOKUP_LIMIT) {
      const batch = ids.slice(at, at + ISSUE_LOOKUP_LIMIT);
      const generation = this.#generation;
      const found = await this.#lookup(batch).catch(() => null);
      if (generation !== this.#generation) {
        for (const id of batch) {
          this.#asking.delete(id);
          this.#ask(id);
        }
        continue;
      }
      runInAction(() => {
        for (const id of batch) this.#asking.delete(id);
        if (found === null) {
          for (const id of batch) if (!this.#answers.has(id)) this.#failed.add(id);
          return;
        }
        const byId = new Map(found.map((issue) => [issue.id, issue]));
        for (const id of batch) {
          this.#failed.delete(id);
          this.#answers.set(id, byId.get(id) ?? null);
        }
      });
    }
  }

  /** The window is in front again (§7): ask again, keeping what is shown until the answer. */
  refresh(): void {
    const ids = [...this.#answers.keys(), ...this.#failed];
    runInAction(() => {
      this.#failed.clear();
    });
    for (const id of ids) this.#ask(id);
  }

  /** The chip's text, for the clipboard, Markdown and plain-text previews. */
  label: MentionLabel = (mention) => this.view(mention).label;
}

function issueChip(
  identifier: string,
  title: string,
  status: Extract<ChipView, { state: 'issue' }>['status'],
): ChipView {
  return {
    state: 'issue',
    label: `${identifier} ${title}`,
    identifier,
    title,
    href: issuePath(identifier, title),
    status,
  };
}

export function httpLookup(): LookupIssues {
  const send = csrfFetch(
    (url, init) => window.fetch(url, init),
    () => document.cookie,
  );
  return async (ids) => {
    const answer = await postOperation(send, issueLookup, { issues: [...ids] });
    return answer.ok ? answer.result.issues : null;
  };
}

const resolvers = new WeakMap<ResolverStore, MentionResolver>();
let current: MentionResolver | undefined;
let listening = false;

/** The store's one resolver, so its answers outlive a page. The last one asked for is current. */
export function mentionResolverFor(
  store: ResolverStore & Pick<SyncStore, 'status'>,
  me: string | null,
): MentionResolver {
  let resolver = resolvers.get(store);
  if (resolver === undefined) {
    const made = new MentionResolver(store, me, httpLookup());
    onReplicaReload(store, () => {
      made.forget();
    });
    resolver = made;
    resolvers.set(store, resolver);
  }
  current = resolver;
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    window.addEventListener('focus', () => {
      current?.refresh();
    });
  }
  return resolver;
}

/** A document as Markdown with the labels the signed-in person sees, for "Copy as Markdown". */
export const markdownWithMentions = (doc: DocNodeJSON): string =>
  docToMarkdown(doc, current?.label);
