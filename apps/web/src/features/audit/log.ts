// The list behind the page: the first page for the current filters, then "Load more". An answer
// that arrives after the filters changed is dropped.
import type { AuditEntryOutput } from '@surface/operations';
import type { AuditApi } from './api.js';
import type { AuditListInput } from './filters.js';

export type AuditView = {
  /** Null until the first page arrives. */
  readonly entries: readonly AuditEntryOutput[] | null;
  readonly cursor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
};

export const AUDIT_LOADING: AuditView = {
  entries: null,
  cursor: null,
  loading: true,
  error: null,
};

export class AuditLog {
  #view = AUDIT_LOADING;
  #input: AuditListInput = {};
  #request = 0;

  constructor(
    private readonly api: AuditApi,
    private readonly show: (view: AuditView) => void,
  ) {}

  load(input: AuditListInput): Promise<void> {
    this.#input = input;
    this.#set(AUDIT_LOADING);
    return this.#fetch(input, []);
  }

  more(): Promise<void> {
    const { cursor, entries, loading } = this.#view;
    if (loading || cursor === null || entries === null) return Promise.resolve();
    this.#set({ ...this.#view, loading: true, error: null });
    return this.#fetch({ ...this.#input, cursor }, entries);
  }

  /** After a failure: the page that failed, again. */
  retry(): Promise<void> {
    return this.#view.entries === null ? this.load(this.#input) : this.more();
  }

  async #fetch(input: AuditListInput, before: readonly AuditEntryOutput[]): Promise<void> {
    const request = ++this.#request;
    const answer = await this.api.list(input);
    if (request !== this.#request) return;
    this.#set(
      answer.ok
        ? {
            entries: [...before, ...answer.result.entries],
            cursor: answer.result.nextCursor,
            loading: false,
            error: null,
          }
        : { ...this.#view, loading: false, error: answer.message },
    );
  }

  #set(view: AuditView): void {
    this.#view = view;
    this.show(view);
  }
}
