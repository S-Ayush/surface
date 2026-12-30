// The System page's two requests (SPEC-072 §6; PLAN-072 S4). Both are server-only: they go to
// `POST /api/ops/:name`, never through the replica or the mutation queue. Tests provide a fake.
import { systemGet, systemSendTestEmail, type SystemStatusSchema } from '@surface/operations';
import { createContext, useContext } from 'react';
import type { z } from 'zod';
import { csrfFetch, type FetchLike } from '../../app/http.js';
import { postOperation, type OperationAnswer } from '../files/operation.js';

export type SystemStatus = z.output<typeof SystemStatusSchema>;

export interface SystemApi {
  get(): Promise<OperationAnswer<SystemStatus>>;
  sendTestEmail(): Promise<OperationAnswer<{ queued: true }>>;
}

export function httpSystemApi(fetchFn: FetchLike, cookies: () => string): SystemApi {
  const send = csrfFetch(fetchFn, cookies);
  return {
    get: () => postOperation(send, systemGet, {}),
    sendTestEmail: () => postOperation(send, systemSendTestEmail, {}),
  };
}

export const SystemApiContext = createContext<SystemApi | null>(null);

// Built on first use, so rendering in tests never touches `window`.
let cached: SystemApi | undefined;
const browserApi = (): SystemApi =>
  (cached ??= httpSystemApi(
    (url, init) => window.fetch(url, init),
    () => document.cookie,
  ));
const lazyBrowserApi: SystemApi = {
  get: () => browserApi().get(),
  sendTestEmail: () => browserApi().sendTestEmail(),
};

export function useSystemApi(): SystemApi {
  return useContext(SystemApiContext) ?? lazyBrowserApi;
}
