// A key or menu item that needs the issue page's own UI (the move-to-team review, the sub-issue
// field) leaves a request here, and `PlanningRequestHost` opens the page; the page's component
// takes it. A plain module store like `picker-request.ts`, so a key handler needs no component.
export type PlanningRequest =
  | { readonly kind: 'subIssue'; readonly issueId: string }
  | { readonly kind: 'moveTeam'; readonly issueId: string; readonly teamId: string };

class PlanningRequests {
  #current: PlanningRequest | undefined;
  readonly #listeners = new Set<() => void>();

  open(request: PlanningRequest): void {
    this.#current = request;
    this.#emit();
  }

  /** Takes the request if it is of `kind` and for `issueId`; others are left for their page. */
  take(kind: PlanningRequest['kind'], issueId: string): PlanningRequest | undefined {
    const request = this.#current;
    if (request?.kind !== kind || request.issueId !== issueId) return undefined;
    this.#current = undefined;
    this.#emit();
    return request;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  snapshot = (): PlanningRequest | undefined => this.#current;

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }
}

export const planningRequests = new PlanningRequests();
