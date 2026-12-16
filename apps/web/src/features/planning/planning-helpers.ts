// Small re-exports the planning screens share.
export { cycleDisplayName, issueIdentifier } from '@surface/domain';

/** Fractional keys compare in byte order, never by locale. */
export function compareFractional(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
