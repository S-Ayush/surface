/**
 * The three full-text expressions of SPEC-023 §4.2 (as changed by D34 and D37), written once. The
 * migration's generated columns and index, the Drizzle schema and S7's query builder all use
 * these exact texts: an expression index is only used by a query with the same expression.
 * `normalize(…, NFC)` makes the NFC and NFD forms of a letter match (D34) and needs a UTF8
 * database, which `checkServerEncoding` verifies before any migration.
 */

/**
 * A description or comment whose NFC form is longer than this many bytes is only indexed up to
 * its first `SEARCH_TEXT_CUT_CHARS` characters (SPEC-023 §4.2, D37). Both numbers are the user's
 * choice. `tsvector` cannot hold more than 1,048,575 bytes (`MAXSTRPOS`), and PLAN-023 S6a's
 * "As built" proves, under stated assumptions about the text parser, that the data of a text of
 * at most this many NFC bytes is at most 1,024,000 bytes (5 times 204,800; the user's choice of
 * 2026-12-01). 51,200 characters of 4 bytes each are 204,800 bytes, so the cut text is under the
 * same bound.
 */
export const SEARCH_TEXT_MAX_BYTES = 204_800;
export const SEARCH_TEXT_CUT_CHARS = 51_200;

/**
 * The text that is indexed for `column` (a description or a comment): its NFC form, or the first
 * `SEARCH_TEXT_CUT_CHARS` characters of it when that form is over `SEARCH_TEXT_MAX_BYTES`. Every
 * part is IMMUTABLE. A prefix of an NFC string is NFC (every NFC rule looks only at a character
 * and the ones before it), so the cut needs no second `normalize()`; it may end inside a word or
 * drop the marks that follow a letter (the word then ends at its letter). Null in, null out, as
 * before: both columns are NOT NULL.
 */
export function searchableText(column: string): string {
  const nfc = `normalize(${column}, NFC)`;
  return `CASE WHEN octet_length(${nfc}) > ${SEARCH_TEXT_MAX_BYTES} THEN left(${nfc}, ${SEARCH_TEXT_CUT_CHARS}) ELSE ${nfc} END`;
}

/** Over `issues.title` (at most 255 characters, so never cut): the expression GIN index `issues_title_tsv_idx`. */
export const TITLE_TSVECTOR_SQL = `to_tsvector('english'::regconfig, normalize(title, NFC))`;

/** Over `issue_search_text.description_text`: the stored generated column `search_vector`. */
export const DESCRIPTION_TSVECTOR_SQL = `to_tsvector('english'::regconfig, ${searchableText('description_text')})`;

/** Over `documents.title`: the expression GIN index `documents_title_tsv_idx` (SPEC-043 §4.2). */
export const DOCUMENT_TITLE_TSVECTOR_SQL = TITLE_TSVECTOR_SQL;

/** Over `document_search_text.body_text`: its stored generated column `search_vector`. */
export const DOCUMENT_BODY_TSVECTOR_SQL = `to_tsvector('english'::regconfig, ${searchableText('body_text')})`;

/** Over `comment_search_text.text`: the stored generated column `search_vector`. */
export const COMMENT_TSVECTOR_SQL = `to_tsvector('english'::regconfig, ${searchableText('text')})`;
