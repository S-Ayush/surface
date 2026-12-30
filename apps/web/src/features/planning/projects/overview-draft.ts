// The project description's unsaved text, kept outside the page (SPEC-033 §7, E-6): the issue
// description's saver (idle save, one in flight, the stale-base conflict) over the operations
// endpoint. A draft stays until its text is on the server, so opening the project again shows it.
// In memory, as the issue's savers are; PLAN-045 merges the two controllers.
import type { DocNodeJSON } from '@surface/domain';
import type { ToastOptions } from '@surface/ui';
import type { OperationAnswer } from '../../files/operation.js';
import { ContentSaver, type SavedContent } from '../../content/content-saver.js';
import {
  DESCRIPTION_ADAPTER,
  descriptionConflictAfterCloseMessage,
} from '../../issues/description-adapter.js';

export interface OverviewDraftDeps {
  /** The project's name, for the toasts. */
  readonly name: string;
  /** False once the session the draft belongs to is gone. */
  alive(): boolean;
  send(input: {
    baseVersion: number;
    doc: DocNodeJSON;
  }): Promise<OperationAnswer<{ version: number }>>;
  readonly copy: (doc: DocNodeJSON) => void;
  toast(options: ToastOptions): void;
}

export interface OverviewDraft {
  readonly saver: ContentSaver;
  /** What the server holds now, as just read. */
  remote(saved: SavedContent): void;
}

/** A toast that offers the text, until the user acts: it may be the only copy. */
export function copyTextToast(
  projectId: string,
  message: string,
  doc: DocNodeJSON,
  copy: (doc: DocNodeJSON) => void,
): ToastOptions {
  return {
    id: `project-description:${projectId}`,
    tone: 'danger',
    message,
    duration: Infinity,
    action: {
      label: 'Copy text',
      onAction: () => {
        copy(doc);
      },
    },
  };
}

const DRAFTS = new WeakMap<object, Map<string, OverviewDraft>>();

function draftsOf(owner: object): Map<string, OverviewDraft> {
  let drafts = DRAFTS.get(owner);
  if (drafts === undefined) {
    drafts = new Map();
    DRAFTS.set(owner, drafts);
  }
  return drafts;
}

export const heldOverviewDraft = (owner: object, projectId: string): OverviewDraft | undefined =>
  draftsOf(owner).get(projectId);

/** The project's draft, the held one or a new one, told what the server holds. */
export function openOverviewDraft(
  owner: object,
  projectId: string,
  saved: SavedContent,
  deps: OverviewDraftDeps,
): OverviewDraft {
  const drafts = draftsOf(owner);
  const held = drafts.get(projectId);
  if (held !== undefined) {
    held.remote(saved);
    return held;
  }
  let server = saved;
  const watchers = new Set<() => void>();
  const offer = (message: string) => {
    deps.toast(copyTextToast(projectId, message, saver.getState().doc, deps.copy));
  };
  const saver: ContentSaver = new ContentSaver(saved, {
    adapter: DESCRIPTION_ADAPTER,
    subject: deps.name,
    timers: {
      setTimeout: (run, ms) => window.setTimeout(run, ms),
      clearTimeout: (handle) => {
        if (typeof handle === 'number') window.clearTimeout(handle);
      },
    },
    schedule: (run) => {
      run();
    },
    source: {
      read: () => ({ saved: server, changes: [], refusals: [], abandoned: !deps.alive() }),
      watch: (changed) => {
        watchers.add(changed);
        return () => {
          watchers.delete(changed);
        };
      },
    },
    send: async ({ baseVersion, description }, shown) => {
      const answer = await deps.send({ baseVersion, doc: description });
      if (answer.ok) {
        server = { doc: description, version: answer.result.version };
        return { kind: 'confirmed' };
      }
      // The other CONFLICT is a deleted project, whose own message says so.
      if (answer.code === 'CONFLICT' && /changed this overview/.test(answer.message)) {
        // With no page there is no banner to say it.
        if (!shown()) offer(descriptionConflictAfterCloseMessage(deps.name));
        return { kind: 'conflict' };
      }
      // Thrown, so the saver reports it whether or not the page is still open.
      throw new Error(
        answer.code === 'UNREACHABLE'
          ? `Couldn't save the ${deps.name} description. Connect, then open the project again.`
          : answer.message,
      );
    },
    onRefused: offer,
    onStopped: () => {
      if (!saver.getState().dirty) drafts.delete(projectId);
    },
  });
  const draft: OverviewDraft = {
    saver,
    remote: (next) => {
      if (next.version < server.version) return;
      server = next;
      for (const changed of watchers) changed();
    },
  };
  drafts.set(projectId, draft);
  return draft;
}
