// Ranking (SPEC-005 §4.2): score = fuzzy(query, title + keywords) × (applies to context ? 2 : 1)
// × frecency. Sections keep their order (command-menu.md §1); commands are sorted within them.
import { matchCommand } from './fuzzy.js';
import {
  SECTIONS,
  type Command,
  type CommandContext,
  type CommandPage,
  type CommandSource,
  type PageItem,
  type Section,
} from './model.js';

/** `p ` or `P ` at the start of the query (SPEC-034 §3). */
const PROJECT_PREFIX = /^p\s+/i;

export type RankedCommand = {
  readonly command: Command;
  readonly section: Section;
  readonly score: number;
  /** Matched title characters, for highlighting. */
  readonly indices: readonly number[];
};

export type RankedSection = { readonly section: Section; readonly items: readonly RankedCommand[] };

export type Booster = { boost(id: string): number };

/** Calls `read`, or returns `fallback` if it throws: one broken command never breaks the menu. */
function safely<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** Whether the command is offered now. A broken `when` hides its command. */
export const isOffered = (command: Command, ctx: CommandContext): boolean =>
  safely(() => command.when?.(ctx) ?? true, false);

/** Every source's commands; a source that throws contributes none. */
export const collect = (sources: readonly CommandSource[], ctx: CommandContext): Command[] =>
  sources.flatMap((source) => safely(() => source(ctx), []));

/**
 * With an empty query: Suggested (commands that act on the context) first, then the other sections
 * in order (§4.2). With a query: only matches, best first within each section.
 */
export function rankCommands(
  allCommands: readonly Command[],
  rawQuery: string,
  ctx: CommandContext,
  frecency: Booster,
): RankedSection[] {
  // SPEC-034 §3: `p ` limits the menu to projects. Projects only show for a typed query, so the
  // empty menu stays the list of things to do.
  const prefixed = PROJECT_PREFIX.test(rawQuery);
  const query = prefixed ? rawQuery.replace(PROJECT_PREFIX, '') : rawQuery;
  const commands = allCommands.filter((command) =>
    prefixed
      ? command.section === 'projects'
      : command.section !== 'projects' || query.trim() !== '',
  );
  const bySection = new Map<Section, RankedCommand[]>();
  const seen = new Set<string>();
  type Entry = {
    command: Command;
    applies: boolean;
    match: NonNullable<ReturnType<typeof matchCommand>>;
  };
  const entries: Entry[] = [];
  for (const command of commands) {
    if (seen.has(command.id) || !isOffered(command, ctx)) continue;
    seen.add(command.id);
    const match = matchCommand(query, command.title, command.keywords);
    if (match === null) continue;
    entries.push({
      command,
      applies: safely(() => command.appliesTo?.(ctx) ?? false, false),
      match,
    });
  }
  const scoreOf = (entry: Entry, base: number) =>
    base * (entry.applies ? 2 : 1) * frecency.boost(entry.command.id);
  // SPEC-012 §3.8, AC-16: a destructive command ranks first only when its title matches the query
  // better than any other command does. Otherwise it drops out of Suggested into its own section,
  // so a keyword match ("deleted") never puts "Delete issue" under the cursor.
  const bestOther = Math.max(
    0,
    ...entries
      .filter((entry) => entry.command.destructive !== true)
      .map((e) => scoreOf(e, e.match.score)),
  );
  for (const entry of entries) {
    const { command, match } = entry;
    // SPEC-005 §4.2 (changed 2026-11-26): an empty query never pre-suggests a command that opted out
    // (`suggest: false`) or a destructive one. Typing brings them back, ×2 included.
    const quiet =
      query.trim() === '' && (command.suggest === false || command.destructive === true);
    let section: Section = entry.applies && !quiet ? 'suggested' : command.section;
    let score = scoreOf(entry, match.score);
    if (command.destructive === true) {
      const titleScore = matchCommand(query, command.title)?.score ?? 0;
      if (scoreOf(entry, titleScore) <= bestOther) {
        section = command.section;
        // Just under the best other command (the 0.99 only has to break the tie, so it stays below
        // an equal score but above anything lower; SPEC-012 §3.8). With no other match there is
        // nothing to stay under: keep the score, so it never collapses to 0 (scores only order).
        const own = match.score * frecency.boost(command.id);
        score = bestOther > 0 ? Math.min(own, bestOther * 0.99) : own;
      }
    }
    const list = bySection.get(section) ?? [];
    list.push({ command, section, score, indices: match.indices });
    bySection.set(section, list);
  }
  return SECTIONS.flatMap((section) => {
    const items = bySection.get(section);
    if (items === undefined) return [];
    // Stable: equal scores keep source order, so an empty query lists commands as declared.
    return [{ section, items: [...items].sort((a, b) => b.score - a.score) }];
  });
}

export type RankedItem = { readonly item: PageItem; readonly indices: readonly number[] };

/** A nested page's items matching the query, best first. */
export function rankPageItems(page: CommandPage, query: string): RankedItem[] {
  return safely(() => page.items(), [])
    .flatMap((item) => {
      const match = matchCommand(query, item.title, item.keywords);
      return match === null ? [] : [{ item, indices: match.indices, score: match.score }];
    })
    .sort((a, b) => b.score - a.score)
    .map(({ item, indices }) => ({ item, indices }));
}
