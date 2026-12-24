// The Copy › actions on a selection (SPEC-022 §3.5 item 6, D9; PLAN-022 S18): SPEC-012 §3.7's string
// for every selected issue, in view order, one issue per line (the Markdown ones are separated by a
// blank line). Built on the client from the replica; no network. A pending issue (no number yet) is
// left out and counted. Pure, like `copy-actions.ts`, whose builders it reuses per issue.
import { gitBranchName, issueSlug, issueUrl } from '@surface/domain';
import { planCopy, type CopyKind, type CopyTarget } from './copy-actions.js';

export type CopyManyKind = CopyKind | 'everything';

/** The seven items of the Copy submenu on a selection, in order (SPEC-022 AC-30). */
export const COPY_MANY_ITEMS: readonly { readonly kind: CopyManyKind; readonly label: string }[] = [
  { kind: 'id', label: 'Copy IDs' },
  { kind: 'url', label: 'Copy URLs' },
  { kind: 'title', label: 'Copy titles' },
  { kind: 'title-link', label: 'Copy titles as links' },
  { kind: 'markdown', label: 'Copy issues as Markdown' },
  { kind: 'everything', label: 'Copy everything as Markdown' },
  { kind: 'branch', label: 'Copy git branch name' },
];

/** An issue of the selection; `markdownBody` is its description as Markdown, when this device has it. */
export interface CopyManyTarget extends CopyTarget {
  /** Undefined: never loaded and not fetchable (left out of "everything"). Null: loaded, empty. */
  readonly markdownBody?: string | null | undefined;
}

export type CopyManyPlan =
  | { readonly ok: true; readonly text: string; readonly message: string }
  | { readonly ok: false; readonly message: string };

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What each kind says it copied: "Copied 12 IDs". */
const NOUNS: Readonly<Record<CopyManyKind, readonly [string, string]>> = {
  id: ['ID', 'IDs'],
  url: ['link', 'links'],
  title: ['title', 'titles'],
  'title-link': ['title as link', 'titles as links'],
  markdown: ['issue as Markdown', 'issues as Markdown'],
  everything: ['issue as Markdown', 'issues as Markdown'],
  branch: ['branch name', 'branch names'],
};

export function planCopyMany(
  kind: CopyManyKind,
  targets: readonly CopyManyTarget[],
  origin: string,
  displayName: string,
): CopyManyPlan {
  const numbered = targets.filter((t) => t.identifier !== null);
  const pending = targets.length - numbered.length;
  const lines: string[] = [];
  let leftOut = 0;
  for (const target of numbered) {
    const { identifier, title } = target;
    if (identifier === null) continue;
    if (kind === 'everything') {
      // The description as the issue page loads it; an issue that never was, offline, is left out.
      if (target.markdownBody === undefined) {
        leftOut += 1;
        continue;
      }
      const body = target.markdownBody?.trim() ?? '';
      lines.push(
        [
          `# ${identifier} ${title}`,
          ...(body === '' ? [] : [body]),
          issueUrl(origin, identifier, title),
        ].join('\n\n'),
      );
      continue;
    }
    if (kind === 'branch') {
      lines.push(gitBranchName(displayName, identifier, issueSlug(title)));
      continue;
    }
    const one = planCopy(kind, target, origin, displayName);
    if (one.ok) lines.push(one.text);
  }
  if (lines.length === 0) {
    return {
      ok: false,
      message:
        leftOut > 0
          ? "These issues' descriptions aren't on this device. Open them once while online to copy them."
          : 'Wait a moment: ENG-… has no number yet.',
    };
  }
  const separator = kind === 'markdown' || kind === 'everything' ? '\n\n' : '\n';
  const [one, many] = NOUNS[kind];
  const copied = `Copied ${String(lines.length)} ${plural(lines.length, one, many)}`;
  const omitted = leftOut + pending;
  const why =
    leftOut > 0 && pending === 0
      ? "their descriptions aren't on this device"
      : leftOut === 0
        ? 'they have no number yet'
        : "their descriptions aren't on this device or they have no number yet";
  return {
    ok: true,
    text: lines.join(separator),
    message: omitted === 0 ? copied : `${copied}. ${String(omitted)} left out: ${why}.`,
  };
}
