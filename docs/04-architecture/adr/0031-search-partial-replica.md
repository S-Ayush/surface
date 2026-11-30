# ADR-0031: Search across a partial replica

Status: **Accepted** (decided by the user, SPEC-023 D10, D11 and D12, 2026-11-25; D29, D30 and D31, 2026-11-30; recorded at the M2 acceptance gate) · Date: 2026-11-30 · Supersedes [ADR-0008](0008-search.md)

## Context
ADR-0008 sketched search for a full metadata replica: FlexSearch in a Web Worker over everything in the replica, a server query for full text, Postgres FTS plus `pg_trgm` on the server, and MiniSearch over the operation registry for MCP. Since [ADR-0020](0020-partial-issue-sync.md) the replica holds only the user's own teams' live issues, so a local index over the replica no longer sees other teams' issues, archived issues, descriptions or comments. SPEC-023 needs search that is instant and works offline where the device holds the data, and complete where it doesn't. Full design: [SPEC-023](../../06-specs/SPEC-023-search-navigation.md).

## Options
**Q1, how search works over a partial replica.** (a) Local only: misses other teams, archived issues, descriptions and comments. (b) Server only: complete, but nothing is instant or offline. (c) **Hybrid** (chosen). (d) Load all titles into the replica as a slim eager model: reverses ADR-0020's budget for every client.
**Q2, the client index.** (a) In-house: typo tolerance and scoring are ours to build. (b) **MiniSearch** (chosen; MIT, no dependencies, prefix and edit-distance search, incremental add and remove, already used for MCP). (c) FlexSearch (ADR-0008's choice): weaker typo tolerance, less direct incremental updates.
**Q3, the server engine.** (a) **Postgres FTS with the `english` configuration, plus `pg_trgm` for title typos** (chosen). (b) `pg_trgm` only: no stemming, large indexes. (c) FTS with `simple`: no stemming. (d) An external engine: a second service, against "one image + Postgres".

## Decision
The user chose (c), MiniSearch and (a) on 2026-11-25 (D10, D11, D12).

- **Hybrid.** A local index over the issues, people, teams, views and labels the replica holds gives instant and offline results. `issue.search` (a read operation) searches every issue the actor can see and its list **replaces** the local one when it arrives. `Mod+K` is local only; the Search page (`/search`) is the full-text step (D5).
- **Client index.** **MiniSearch** in a dedicated Web Worker built by Vite as a **same-origin module file**, so the page's Content-Security-Policy is unchanged. It holds titles and identifiers, never descriptions or comments. It is rebuilt from the replica on each start and a row that leaves the replica leaves the index in the same batch. The command menu's own fuzzy matcher keeps ranking commands. FlexSearch is **not** used for the client.
- **Server.** Generated `tsvector` columns with GIN indexes on the server-only `issue_search_text` and `comment_search_text` tables, an expression GIN index on the title, the existing trigram index for title typos. No new extension, no write to a synced table.
- **Ranking** (`compareSearchHits`, D13): exact identifier, then the state bucket (started and unstarted, backlog, completed, canceled, archived), then the field tier (title, description, comments), then a text score, then `updatedAt`. **Every input is a property of the row itself**: no IDF or statistics over the table, so a private team's issues can't move a visible one.
- **Leak rules** ([SPEC-023 §5.3](../../06-specs/SPEC-023-search-navigation.md#53-leak-rules-rule-4)): visibility in SQL before ranking, limits and counts; snippets from visible rows as plain text; no suggestions drawn from stored text; an invisible identifier answers like an unknown one; errors never name a row; the query text is never logged (a `logFields` hook, and request URLs of app routes logged without their query string). Recents hold ids only.
- **All the words in one source (D29, 2026-11-30).** Every word and phrase of a query must be in **one** source: the title, the description, or one comment. An issue with one word in the title and another only in a comment doesn't match. It applies to the local index and the server alike. The user decided it; **nobody has checked what Linear does**, so the slice re-checks it.
- **Typos in titles (D30, "Ignore common words", 2026-11-30).** Stop words are ignored; a word of 4 or more letters and digits can match the title with typos (`word_similarity >= 0.6`); a shorter word must match normally; at least one word must have 4 or more; every word that counts must be in the title (D29); a query with a quoted phrase gets no typo help. Descriptions and comments match on stems, not typos. Linear wasn't checked.
- **One `english` index (D31, "Keep one index", 2026-11-30).** The index stems both the text and the prefix, with the limits below. A second, unstemmed (`simple`) index can be added later without changing issue data (new columns and indexes).

## Known limits
- **Half-typed words in descriptions and comments.** The last word is a prefix, but the server stems it: `crashes:*` is `'crash':*`. So "runnin" does **not** find "running" in a description or comment (stored `run`), and "generatio" does not find "generation" (stored `generat`). The word matches again once typed whole or as its stem. In **titles**, the trigram rule still finds a half-typed word of 4 or more characters.
- **Over-matching.** A stem can match more than was typed: "postgres" becomes `postgr:*` and matches "postgraduate". Ranking has no exact-word boost because it may use only each row's own properties.
- A stop word as the last word (also half-way through "theory") adds no term; a query of only stop words matches nothing by words.
- The local index and the server can differ (the server stems, the local index doesn't, and typo rules differ) until the server's list arrives.
- No accent folding in M2 (D22): "resume" doesn't find "résumé".
- **The timing channel.** The answer time can depend on how many invisible rows match before the visibility filter drops them. **The user accepted this as a residual risk on 2026-11-25 (D1)**, recorded beside SPEC-001 D2 in permissions.md §5. The 3 s statement timeout bounds it.
- Results are capped at 500.

## Consequences
+ The common search (identifier or title) is instant and works offline over what the device holds, and the Search page finds everything the user can see.
+ One search library on the client (MiniSearch) and Postgres on the server, with no new service.
− Two matchers, and the rules of D29, D30 and D31 are spread over both. The slice must test they agree where the device holds the text.
− A new worker and a build output to keep same-origin.
+ ADR-0008's fourth row (MiniSearch over the operation registry, for MCP discovery) is unchanged. [ADR-0012](0012-mcp-shape.md) and mcp-design.md already state it, so superseding ADR-0008 loses nothing.
− The user granted an exception to the testing hold for `issue-search.int.test.ts` (D2, 2026-11-25).
