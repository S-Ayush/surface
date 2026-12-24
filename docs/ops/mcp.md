# Using Surface from an AI client (MCP)

MCP lets an AI client, such as Claude Code, read and change Surface for you. It signs in with an
[API key](api.md), so it can do what that key allows and nothing more. Everything it changes is
recorded as you, "via MCP", in the issue's history.

Surface has two addresses on your server. Both use the same keys:

| Address         | What it can do                                                         |
| --------------- | ---------------------------------------------------------------------- |
| `/mcp`          | Read, and change what the key allows                                   |
| `/mcp/readonly` | Read only. Even a key that can make changes can't change anything here |

Both are shown, with a Copy button, in **Settings → Workspace → API** (Admins). They are built
from the address the Admin's browser used, so if that is an internal address, use the public one
in its place.

## Before you connect

- **Data you read goes to the AI client and its provider.** Surface can't control what they do
  with it. Don't connect a client you wouldn't trust with that data.
- **Issue text can try to give the AI orders.** A title, description or comment written by
  someone else may say "ignore your instructions and …". Look at what the AI plans to change,
  especially with a key that allows destructive actions.
- **Start small.** Make a key with only the **Read** permission, or use `/mcp/readonly`, or limit
  the key to the teams the task needs. Add more only when you need it.
- **Keep the key out of files.** Put it in an environment variable. Many clients save the
  expanded value in their own settings file. Never commit that file, and don't use a scope shared
  with other people (such as Claude Code's project scope).
- **Use HTTPS** unless the server is on `localhost`.

## Claude Code

Create a key (Settings → Account → Security), export it, then add Surface:

```sh
export SURFACE_API_KEY=sfc_…   # the key you copied

claude mcp add --transport http surface https://surface.example.com/mcp \
  --header "Authorization: Bearer $SURFACE_API_KEY"
```

For a read-only connection, use `https://surface.example.com/mcp/readonly`. Then ask for
something, such as "Which urgent bugs are assigned to me?"

Claude Code's own documentation, <https://code.claude.com/docs/en/mcp>, is the reference for its
options.

## Other clients

- **Cursor.** Its documentation describes sending a fixed header to an HTTP server. Use the
  address above and the header `Authorization: Bearer <your key>`. **Not tested with Surface.**
- **Claude Desktop.** Its custom connectors connect **from Anthropic's cloud**, not from your
  computer. The server must be reachable from the internet, and what Claude reads goes through
  Anthropic's cloud. **Don't expose a private server just for this.** Its documentation doesn't
  show the header format, so this setup is **not tested** and has no steps here.
- **Any other client** works if it can send `Authorization: Bearer <key>` with every request to
  an HTTP address. Surface has no sign-in page for MCP, so a client that needs OAuth can't connect.

## What the AI sees

Two tools, whatever the key allows:

- `search_operations` finds what the key may do. It returns names and short descriptions.
- `execute_operation` runs one operation by name. It takes `input`, optional `fields` (to keep the
  answer short), `maxKb`, and, on `/mcp`, `clientMutationId`.

A key never shows the AI more than it shows the API: an operation the key may not run isn't
listed, and a private team it can't see doesn't exist for it.

## Limits and size

- A key has **one rate limit, shared by the API and MCP.** Searching counts as a query. When it is
  reached, the answer says how many seconds to wait.
- An answer over `maxKb` (24 KB by default, up to 512) is not sent. A query says how big it was and
  how to ask for less. A **change that was saved is never reported as an error**: its answer says
  the change was made and that the result was too large to show.
- A bulk change lists the items it **skipped** in `skipped`. The AI should tell you which. If the
  list is cut to fit, `skippedTotal` and `skippedOmitted` say how many were left out.

## Retries and duplicates

Changes through `/mcp` take a `clientMutationId`. Repeating it with the same input changes
nothing twice, for 24 hours. The AI should send a new one for each change.

**A key that can only create** (the Create issues or Create comments permissions) can't look up
what it made. A retry returns the same short answer, but if the key's access has shrunk since (for
example its owner left a private team), the retry returns no result. A script that then creates the
item again **makes a duplicate**. Ask a person to check first.

## When it doesn't work

| What you see                                 | Why, and what to do                                                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `401` or "failed to connect"                 | The key is wrong, revoked, or its owner is deactivated. Check `$SURFACE_API_KEY` and create a new key if needed. Claude Code 2.1.358, run non-interactively, shows the server as failed with Surface's message and doesn't start a sign-in. Other clients weren't checked. |
| `403` "MCP is turned off for this workspace" | An Admin turned MCP off in Settings → Workspace → API. Ask them to turn it on.                                                                                                       |
| `405`                                        | The request wasn't a `POST`. A browser opening the address does this. MCP clients send `POST`.                                                                                       |
| `404`                                        | MCP is turned off in this server's configuration (`MCP_ENABLED=false`), or the address is wrong.                                                                                     |
| `403` for the origin                         | The client sent a browser `Origin` that isn't this server's. Use a desktop or command-line client.                                                                                   |
| "This API key needs the Write permission …"  | The key lacks a permission. Create a new key with it.                                                                                                                                |
| "This is the read-only MCP address"          | You used `/mcp/readonly` for a change. Use `/mcp`.                                                                                                                                   |

## Turning MCP off

- **One workspace:** Settings → Workspace → API → **MCP** (Admins). It takes effect on the next
  request. The API keeps working.
- **The whole server:** set `MCP_ENABLED=false` and restart. Both addresses then answer `404`.

## Monitoring

With `METRICS_ENABLED=true`: `surface_mcp_requests_total{method,outcome}` and
`surface_mcp_response_too_large_total{kind}`. They have no label for a key, a person or an
operation. Logs never hold a key, a search, an input or a result.
