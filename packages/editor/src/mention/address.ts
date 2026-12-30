/** A pasted address of this Surface, as what it names (SPEC-041 §7). */
import type { MentionRef } from '@surface/domain';
import { isMentionId } from '../schema/mentions.js';
import type { MentionProvider } from './provider.js';

const ISSUE_PATH = /^\/issue\/([A-Za-z][A-Za-z0-9]{0,9}-\d{1,10})(?:\/[^/]*)?\/?$/;
const PROJECT_PATH = /^\/project\/([0-9a-f-]{36})(?:\/[^/]*)*\/?$/;

/**
 * The mention a lone address of `origin` stands for, when the provider holds what it names; null
 * for anything else, which then pastes as usual. An address with a query or a fragment points at
 * more than the thing (a comment, a filter), so it stays an address.
 */
export function mentionOfAddress(
  text: string,
  origin: string,
  provider: MentionProvider,
): MentionRef | null {
  if (/\s/.test(text) || !text.startsWith(`${origin}/`)) return null;
  const rest = text.slice(origin.length);
  if (rest.includes('?') || rest.includes('#')) return null;
  const identifier = ISSUE_PATH.exec(rest)?.[1];
  if (identifier !== undefined) {
    const id = provider.findIssue(identifier.toUpperCase());
    return id === null ? null : { kind: 'issue', id };
  }
  const project = PROJECT_PATH.exec(rest)?.[1];
  if (!isMentionId(project)) return null;
  const mention: MentionRef = { kind: 'project', id: project };
  return provider.resolve(mention) === null ? null : mention;
}
