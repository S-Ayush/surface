/**
 * The few JSON-RPC shapes the MCP route answers itself (SPEC-061 §4.1, §4.2), and the check that
 * decides which kind of message a body is. Everything else is the SDK's answer.
 */

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INTERNAL_ERROR = -32603;

export type JsonRpcId = string | number;

export interface JsonRpcErrorBody {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId | null;
  readonly error: { readonly code: number; readonly message: string };
}

export function rpcError(id: JsonRpcId | null, code: number, message: string): JsonRpcErrorBody {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/** What a parsed body is, as far as the route needs to know before the SDK sees it. */
export type Classified =
  | { readonly kind: 'batch' }
  | { readonly kind: 'invalid' }
  /** A JSON-RPC response from the client (to a request we never send): accepted and dropped. */
  | { readonly kind: 'response' }
  /** A notification (no id): accepted and dropped, so a cancel never reaches anything. */
  | { readonly kind: 'notification'; readonly method: string }
  | { readonly kind: 'request'; readonly id: JsonRpcId; readonly method: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function classify(body: unknown): Classified {
  if (Array.isArray(body)) return { kind: 'batch' };
  if (!isRecord(body) || body['jsonrpc'] !== '2.0') return { kind: 'invalid' };
  const { method, id } = body;
  if (method === undefined) {
    const answers = 'result' in body || 'error' in body;
    return answers && (typeof id === 'string' || typeof id === 'number' || id === null)
      ? { kind: 'response' }
      : { kind: 'invalid' };
  }
  if (typeof method !== 'string' || method === '') return { kind: 'invalid' };
  if (id === undefined) return { kind: 'notification', method };
  if (typeof id !== 'string' && typeof id !== 'number') return { kind: 'invalid' };
  return { kind: 'request', id, method };
}
