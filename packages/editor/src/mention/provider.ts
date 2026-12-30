/**
 * What the editor needs to know about people, issues, projects and documents (SPEC-041 §7). The
 * host implements it over what its user may see; the editor imports nothing from the app, and
 * names, ranks and filters nothing itself.
 */
import type { MentionKind, MentionRef } from '@surface/domain';
import type { ReactNode } from 'react';

export interface MentionCandidate {
  readonly kind: MentionKind;
  readonly id: string;
  /** What the list shows: a display name, an issue's title, a project's name. */
  readonly label: string;
  /** Said beside it, quietly: a person's full name, an issue's identifier. */
  readonly detail?: string;
}

export interface MentionDisplay {
  /** The chip's text (`@ana`, `ENG-42 Fix login`), which the clipboard carries too. */
  readonly label: string;
}

export interface MentionProvider {
  /**
   * Every candidate the user may mention here for `query` (empty right after `@`), each kind in
   * its own rank order. The editor groups them by kind and cuts each group. People match by
   * display name, then name; issues, projects and documents by title (issues by identifier too).
   * The query may hold spaces; answering nothing closes the list.
   */
  search(query: string): readonly MentionCandidate[] | Promise<readonly MentionCandidate[]>;
  /** What a chip says now, or null for anything the user can't see or doesn't exist. */
  resolve(mention: MentionRef): MentionDisplay | null;
  /** The id of the issue the user holds under this identifier (`ENG-42`), or null. */
  findIssue(identifier: string): string | null;
  /**
   * What goes inside a chip in the editor, kept current by the host. Without it a chip holds
   * `resolve()`'s label as it was when drawn.
   */
  render?(mention: MentionRef): ReactNode;
  /**
   * Opens what a chip names (SPEC-041 §3 flow 3). False when there is nothing to open, as for
   * anything the user can't see.
   */
  open?(mention: MentionRef, options: { readonly newTab: boolean }): boolean;
}

/** The host's provider now, or undefined: then there is no list and nothing becomes a chip. */
export type MentionSource = () => MentionProvider | undefined;
