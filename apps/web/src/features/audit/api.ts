// `audit.list` over `POST /api/ops/:name` (SPEC-071 §5, §6): entries are server-only, never in the
// replica, so the page needs a connection. Tests provide a fake through the context.
import { auditList, type AuditEntryOutput } from '@surface/operations';
import { createContext, useContext } from 'react';
import { csrfFetch, type FetchLike } from '../../app/http.js';
import { postOperation, type OperationAnswer } from '../files/operation.js';
import type { AuditListInput } from './filters.js';

export type AuditPage = {
  readonly entries: AuditEntryOutput[];
  readonly nextCursor: string | null;
};

export interface AuditApi {
  list(input: AuditListInput): Promise<OperationAnswer<AuditPage>>;
}

export function httpAuditApi(fetchFn: FetchLike, cookies: () => string): AuditApi {
  const send = csrfFetch(fetchFn, cookies);
  return { list: (input) => postOperation(send, auditList, input) };
}

export const AuditApiContext = createContext<AuditApi | null>(null);

// Built on first use, so rendering in tests never touches `window`.
let cached: AuditApi | undefined;
const browserApi: AuditApi = {
  list: (input) =>
    (cached ??= httpAuditApi(
      (url, init) => window.fetch(url, init),
      () => document.cookie,
    )).list(input),
};

export function useAuditApi(): AuditApi {
  return useContext(AuditApiContext) ?? browserApi;
}
