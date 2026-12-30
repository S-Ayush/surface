# ADR-0043: Document schema migrations also rewrite template descriptions

Status: **Proposed** · Date: 2026-12-30 · Extends [ADR-0023](0023-document-migration-unlogged.md); supersedes nothing.

## Context
SPEC-044 stores a template's description as editor JSON in `templates.data`. ADR-0023 lets a document migration rewrite only `issue_content.description` and `comments.body` without `sync_log` rows. A schema change that left templates in the old format would leave documents the server no longer accepts.

## Options
1. Store a template's description as Markdown and convert on each use. Loses what Markdown can't hold.
2. Add `templates.data` to the columns a document migration may rewrite.

## Decision
**Option 2.** A migration allowed by ADR-0023 may also rewrite the `description` document inside `templates.data`, under the same conditions: the same release bumps `DOC_SCHEMA_VERSION`, so every client resyncs. It changes nothing else in the row.

## Consequences
+ One document format everywhere.
− Every future document migration has one more column to cover.
