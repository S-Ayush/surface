import { customType } from 'drizzle-orm/pg-core';

/**
 * Postgres `tsvector` (SPEC-023 §4.2). Only ever a generated column: handlers never write it, so
 * the TypeScript type is a string for the rare read.
 */
export const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});
