# Using the API with a key

An API key lets a script or another program act as you. It can do what you can do in Surface,
or less, depending on the permissions and teams you give it. Keys are made in **Settings →
Account → Security**. Create one there, copy it when it is shown (it is shown once), and keep it
like a password.

## Make a request

Send the key in the `Authorization` header. Keep it in an environment variable, not in the
command, a script or a URL:

```sh
export SURFACE_API_KEY=sfc_…   # the key you copied

curl https://surface.example.com/api/ops/issue.get \
  -H "Authorization: Bearer $SURFACE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"input":{"issue":"ENG-42"},"fields":["identifier","title"]}'
```

- Every operation is `POST /api/ops/<name>` with `{ "input": …, "fields"?: […], "clientMutationId"?: "…" }`.
- `GET /api/ops` lists the operations your key may run. `GET /api/openapi.json` describes all of
  them.
- A key is never accepted in a URL or query string.
- Send a `clientMutationId` (a new id for each change) on changes you may need to retry. Repeating
  an id with the same input does not change anything twice. Repeating it with different input is
  an error.

## What a key can do

- **Operations and files.** `POST /api/ops/<name>`, `GET /api/ops`, `GET` and `HEAD /files/<id>`
  (a key that can read) and `POST /files/upload` (a key with Write or full access that covers every
  team).
- **Not sync.** `/sync/*` is for the web app. A valid key gets `403` there, and an invalid one `401`.
- **Not account actions.** Changing a password, creating or revoking keys, inviting people and
  similar actions need you signed in. A key gets `403` for them.
- **Teams and permissions** follow the key's settings and your own access. If you leave a private
  team, the key loses it from the next request.

## When a key stops working

A key that is malformed, unknown, revoked or whose owner is deactivated always gets the same
answer: `401` with `WWW-Authenticate: Bearer realm="Surface"`. Check the key, or create a new one.
Resetting your password through a link revokes every key you own.

Responses to a request with a key are never cached (`Cache-Control: no-store`) and carry
`Vary: Authorization, Cookie`. File downloads keep `private, no-cache`.

## Using a key from an AI client

An AI client such as Claude Code can use a key through MCP. See [mcp.md](mcp.md).

## Before anyone creates keys

Replace **every** replica with this version first (see [upgrade.md](upgrade.md#several-replicas)).
An older replica does not know about keys: a password reset handled by it would not revoke them.

## Monitoring

With `METRICS_ENABLED=true`, `surface_api_key_auth_total{outcome="ok"|"rejected"}` counts
requests that sent a key. It has no label for a key or a person. Operation log lines for a key
include `apiKeyId`; a token or its hash is never logged.
