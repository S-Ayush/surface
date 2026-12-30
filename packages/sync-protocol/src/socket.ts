/**
 * `GET /sync/ws` (sync-protocol.md §4.3): connect parameters, server → client
 * messages, client → server messages and close codes.
 *
 * Team subscriptions (v0.8, SPEC-011 §5.7): `teams` on the URL, `subscribe` and
 * `unsubscribe` from the client, `subscribed` and `unsubscribed` from the server.
 *
 * Presence (M4, SPEC-045 §5.2): `presence` in both directions, never stored and never in
 * `sync_log`.
 *
 * A `G`
 * packet is part of the stream ordering, so it is decoded here; until M7 the
 * client handles it with a full re-bootstrap.
 */
import { z } from 'zod';
import { contentParentSchema } from './content.js';
import { decodeWith, parseJson } from './errors.js';
import {
  clientIdSchema,
  modelNameSchema,
  rowSchema,
  schemaHashSchema,
  seqSchema,
  syncGroupSchema,
  syncIdSchema,
  userIdSchema,
  uuidSchema,
} from './scalars.js';
import { requireUserId } from './user-id.js';

export const SOCKET_PATH = '/sync/ws';

/** sync-protocol.md §9. */
export const MAX_PACKETS_PER_MESSAGE = 500;
/**
 * Teams one `teams` parameter, `subscribe`, `unsubscribe` or ack may name (v0.8, sync-protocol
 * §6.1): a client follows its member teams plus at most 5 others, and a client message is at most
 * 4 KiB.
 */
export const MAX_TEAMS_PER_MESSAGE = 100;
export const PING_INTERVAL_MS = 25_000;
export const PING_TIMEOUT_MS = 10_000;

/** Presence (SPEC-045 §5.2): people one list names, and its timings. */
export const MAX_PRESENCE_USERS = 50;
/** A client repeats its state this often. */
export const PRESENCE_REPEAT_MS = 30_000;
/** An entry without a message for this long ends. */
export const PRESENCE_EXPIRY_MS = 75_000;
/** Lists of one subject go out at most this often. */
export const PRESENCE_LIST_INTERVAL_MS = 1000;
/** `editing` lasts this long after the last change. */
export const PRESENCE_EDITING_IDLE_MS = 10_000;

/** WebSocket close codes with a protocol meaning. */
export const CloseCode = {
  /** The server is shutting down; reconnect with backoff (PLAN-002 S4). */
  ServiceRestart: 1012,
  /** The session was revoked; stop reconnecting and go to login (SPEC-002 E10). */
  SessionRevoked: 4001,
} as const;
export type CloseCode = (typeof CloseCode)[keyof typeof CloseCode];

// ---------------------------------------------------------------------------
// Connect parameters

/**
 * Query string of the WebSocket URL. `schemaHash` lets the hub answer
 * `resync(schema)` before catch-up (SPEC-002 §4.3). `userId` is the user the
 * client's replica belongs to; the session must be the same user (SPEC-002
 * E14). Missing, it is a `MissingUserIdError`: the hub accepts the upgrade and
 * answers `resync(schema)`, which an old client turns into the reload banner (a
 * refused upgrade is only a `1006` to a browser).
 */
/** A list of team ids on the wire (v0.8): what a client subscribes to or drops. */
export const teamIdsSchema = z.array(uuidSchema).max(MAX_TEAMS_PER_MESSAGE);

/**
 * `teams` on the socket URL (v0.8): comma-separated team ids, possibly none (`teams=`). Absent and
 * empty differ: absent, the connection follows the user's member teams (sync-protocol §4.3).
 */
const teamsParamSchema = z
  .string()
  .transform((value) => (value === '' ? [] : value.split(',')))
  .pipe(teamIdsSchema);

export const socketConnectParamsSchema = z.object({
  since: z
    .string()
    .regex(/^(0|[1-9][0-9]*)$/, { message: 'since must be a non-negative integer' })
    .transform(Number)
    .pipe(syncIdSchema),
  clientId: clientIdSchema,
  userId: userIdSchema,
  schemaHash: schemaHashSchema,
  teams: teamsParamSchema.optional(),
});

export type SocketConnectParams = z.output<typeof socketConnectParamsSchema>;

/** Build the query string (without `?`) for `GET /sync/ws`. */
export function encodeSocketConnectParams(params: SocketConnectParams): string {
  return new URLSearchParams({
    since: String(params.since),
    clientId: params.clientId,
    userId: params.userId,
    schemaHash: params.schemaHash,
    ...(params.teams === undefined ? {} : { teams: params.teams.join(',') }),
  }).toString();
}

/**
 * Validate the parsed query of `GET /sync/ws`. Throws `MissingUserIdError`
 * (answer `resync(schema)`) when it has no `userId`, else `ProtocolError` (`400`).
 */
export function decodeSocketConnectParams(query: unknown): SocketConnectParams {
  requireUserId(query, 'connect parameters');
  return decodeWith(socketConnectParamsSchema, query, 'connect parameters');
}

// ---------------------------------------------------------------------------
// Delta packets (one `sync_log` row each)

/** `I` insert and `U` update both carry the full row, applied as an idempotent upsert. */
export const upsertPacketSchema = z.object({
  id: syncIdSchema,
  a: z.enum(['I', 'U']),
  m: modelNameSchema,
  d: rowSchema,
});

/**
 * `A` archive and `V` unarchive or restore carry the full row too (v0.7, SPEC-011 §5.5): the
 * client applies them as an upsert plus the flag, so a `V` for a row it doesn't hold inserts it.
 * Strict, like the delete packet, so a packet carrying both `d` and `mid` is refused rather than
 * decoded with one silently dropped.
 */
export const archivePacketSchema = z.strictObject({
  id: syncIdSchema,
  a: z.enum(['A', 'V']),
  m: modelNameSchema,
  d: rowSchema,
});

/** `D` hard delete (a purge, or the row left the connection's groups): the id only (SPEC-002 Q4). */
export const deletePacketSchema = z.strictObject({
  id: syncIdSchema,
  a: z.literal('D'),
  m: modelNameSchema,
  mid: uuidSchema,
});

/** `G`: this user's sync groups changed (permissions.md §2). M7. */
export const groupChangePacketSchema = z.object({
  id: syncIdSchema,
  a: z.literal('G'),
  added: z.array(syncGroupSchema),
  removed: z.array(syncGroupSchema),
});

export const deltaPacketSchema = z.discriminatedUnion('a', [
  upsertPacketSchema,
  archivePacketSchema,
  deletePacketSchema,
  groupChangePacketSchema,
]);

export type UpsertPacket = z.infer<typeof upsertPacketSchema>;
export type ArchivePacket = z.infer<typeof archivePacketSchema>;
export type DeletePacket = z.infer<typeof deletePacketSchema>;
export type GroupChangePacket = z.infer<typeof groupChangePacketSchema>;
export type DeltaPacket = z.infer<typeof deltaPacketSchema>;
export type PacketAction = DeltaPacket['a'];

/** A mutation of this connection's client that the packets in this message confirm. */
export const ackSchema = z.object({ clientId: clientIdSchema, seq: seqSchema });
export type Ack = z.infer<typeof ackSchema>;

// ---------------------------------------------------------------------------
// Server → client

/**
 * A batch of deltas for this connection's filtered stream.
 *
 * `prev` is the id of the last packet the server sent on this connection before
 * this message (or the connect `since`). The client applies the batch only if
 * `prev` equals its `lastSyncId`; otherwise it has missed packets and reconnects
 * (SPEC-002 E1). Packet ids are strictly increasing and greater than `prev`.
 *
 * `packets` may be empty only when `ack` is not: a client's own mutation can
 * write rows it cannot see, and its pending entry must still be confirmed.
 */
export const deltasMessageSchema = z
  .object({
    t: z.literal('deltas'),
    prev: syncIdSchema,
    packets: z.array(deltaPacketSchema).max(MAX_PACKETS_PER_MESSAGE),
    ack: z.array(ackSchema),
  })
  .superRefine((message, ctx) => {
    if (message.packets.length === 0 && message.ack.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'deltas must carry packets or acks' });
    }
    let last = message.prev;
    message.packets.forEach((packet, index) => {
      if (packet.id <= last) {
        ctx.addIssue({
          code: 'custom',
          path: ['packets', index, 'id'],
          message: 'packet ids must be strictly increasing and greater than prev',
        });
      }
      last = packet.id;
    });
  });

export const resyncReasonSchema = z.enum(['schema', 'too_old', 'groups']);
export type ResyncReason = z.infer<typeof resyncReasonSchema>;

/** The client must re-bootstrap; pending mutations survive (SPEC-002 E7, E8). */
export const resyncMessageSchema = z.object({ t: z.literal('resync'), reason: resyncReasonSchema });

export const pingMessageSchema = z.object({ t: z.literal('ping') });

/**
 * v0.8 (SPEC-011 §5.7): the server accepted these of the teams a client asked for (on the URL or in
 * `subscribe`). From the packet after `at`, the connection receives their deltas. A team the
 * server ignores (unknown, or private and not the user's) is left out, exactly alike.
 */
export const subscribedMessageSchema = z.object({
  t: z.literal('subscribed'),
  teams: teamIdsSchema,
  at: syncIdSchema,
});

/**
 * v0.8: the answer to `unsubscribe`. No packet of these teams follows `at`, and every earlier one
 * has been sent, so the client removes the team's rows on this ack.
 */
export const unsubscribedMessageSchema = z.object({
  t: z.literal('unsubscribed'),
  teams: teamIdsSchema,
  at: syncIdSchema,
});

/** What someone on a subject is doing. */
export const presenceStateSchema = z.enum(['viewing', 'editing']);
export type PresenceState = z.infer<typeof presenceStateSchema>;

export const presenceUserSchema = z.object({ id: uuidSchema, state: presenceStateSchema });
export type PresenceUser = z.infer<typeof presenceUserSchema>;

/** Everyone on `subject` except the receiving user (SPEC-045 §5.2). */
export const presenceListMessageSchema = z.object({
  t: z.literal('presence'),
  subject: contentParentSchema,
  users: z.array(presenceUserSchema).max(MAX_PRESENCE_USERS),
});
export type PresenceListMessage = z.infer<typeof presenceListMessageSchema>;

export const serverMessageSchema = z.discriminatedUnion('t', [
  presenceListMessageSchema,
  deltasMessageSchema,
  resyncMessageSchema,
  pingMessageSchema,
  subscribedMessageSchema,
  unsubscribedMessageSchema,
]);

export type DeltasMessage = z.infer<typeof deltasMessageSchema>;
export type ResyncMessage = z.infer<typeof resyncMessageSchema>;
export type PingMessage = z.infer<typeof pingMessageSchema>;
export type SubscribedMessage = z.infer<typeof subscribedMessageSchema>;
export type UnsubscribedMessage = z.infer<typeof unsubscribedMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;

// ---------------------------------------------------------------------------
// Client → server

export const pongMessageSchema = z.object({ t: z.literal('pong') });

/** v0.8: follow these teams too (SPEC-011 §5.7). Answered with `subscribed`. */
export const subscribeMessageSchema = z.object({
  t: z.literal('subscribe'),
  teams: teamIdsSchema.min(1),
});

/** v0.8: stop following these teams. Answered with `unsubscribed`. */
export const unsubscribeMessageSchema = z.object({
  t: z.literal('unsubscribe'),
  teams: teamIdsSchema.min(1),
});

/**
 * The page this connection shows (SPEC-045 §5.2). One subject per connection: a new one replaces
 * the old one, `left` clears it.
 */
export const presenceMessageSchema = z.object({
  t: z.literal('presence'),
  subject: contentParentSchema,
  state: z.enum([...presenceStateSchema.options, 'left']),
});
export type PresenceMessage = z.infer<typeof presenceMessageSchema>;

export const clientMessageSchema = z.discriminatedUnion('t', [
  presenceMessageSchema,
  pongMessageSchema,
  subscribeMessageSchema,
  unsubscribeMessageSchema,
]);

export type PongMessage = z.infer<typeof pongMessageSchema>;
export type SubscribeMessage = z.infer<typeof subscribeMessageSchema>;
export type UnsubscribeMessage = z.infer<typeof unsubscribeMessageSchema>;
export type ClientMessage = z.infer<typeof clientMessageSchema>;

// ---------------------------------------------------------------------------
// Text frames

/** Serialise a message for a WebSocket text frame. Inputs are typed, so they are not re-validated. */
export function encodeSocketMessage(message: ServerMessage | ClientMessage): string {
  return JSON.stringify(message);
}

/** Decode a server → client text frame. Throws `ProtocolError`. */
export function decodeServerMessage(text: string): ServerMessage {
  return decodeWith(serverMessageSchema, parseJson(text, 'server message'), 'server message');
}

/** Decode a client → server text frame. Throws `ProtocolError`. */
export function decodeClientMessage(text: string): ClientMessage {
  return decodeWith(clientMessageSchema, parseJson(text, 'client message'), 'client message');
}
