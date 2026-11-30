// What a context menu lists (SPEC-022 §3.11 "Which commands", AC-31): the commands `Mod+K` lists
// for the target's context, outside the Navigation source and the `global` context, in the
// table's order, destructive ones last. The menu has no item of its own: every entry is a Command
// from a source, checked with the same `when` (context, `ui.available`, permission pre-check) that
// `Mod+K` uses (`isOffered`), and run through the same `execute`.
import type { MenuEntry } from '@surface/ui';
import type { Command, CommandContext, CommandSource } from './model.js';
import { SECTIONS } from './model.js';
import { collect, isOffered } from './ranking.js';

/**
 * Whether a command belongs in an item's menu at all. `matchesContext` lets a `global` command
 * match any target, so membership is stricter: the command must act on the target itself
 * (`appliesTo`: the operation's `ui.contexts` or a property command's targets name its kind, never
 * `global`), and the Navigation source is out by section and by id.
 */
export function inContextMenu(command: Command, ctx: CommandContext): boolean {
  if (ctx.target.kind === 'global') return false;
  // The menu has no item of its own: an entry without a command id is not a command (AC-35).
  if (command.id === '') return false;
  if (command.section === 'navigation' || command.id.startsWith('nav:')) return false;
  try {
    return command.appliesTo?.(ctx) === true;
  } catch {
    return false;
  }
}

export type ContextMenuCommands = {
  /** In the table's order, then the unnamed ones in command-menu group order. */
  readonly regular: readonly Command[];
  /** Delete…, Remove…, Discard…: after a separator. */
  readonly destructive: readonly Command[];
};

const sectionIndex = (command: Command): number => SECTIONS.indexOf(command.section);

/** Stable sort by the table's `order`; commands it does not name follow, by section, then source order. */
function sortCommands(commands: readonly Command[], order: readonly string[]): Command[] {
  const rank = (command: Command): number => {
    const named = order.indexOf(command.id);
    return named >= 0 ? named : order.length + sectionIndex(command);
  };
  return commands
    .map((command, index) => ({ command, index }))
    .sort((a, b) => rank(a.command) - rank(b.command) || a.index - b.index)
    .map(({ command }) => command);
}

/** The commands of `ctx.target`'s menu, from the same sources as the command menu. */
export function contextMenuCommands(
  sources: readonly CommandSource[],
  ctx: CommandContext,
  order: readonly string[] = [],
): ContextMenuCommands {
  const seen = new Set<string>();
  const listed: Command[] = [];
  for (const command of collect(sources, ctx)) {
    // As `rankCommands` does: the first copy that is offered counts, a hidden copy does not
    // shadow a later one.
    if (seen.has(command.id) || !isOffered(command, ctx)) continue;
    seen.add(command.id);
    if (inContextMenu(command, ctx)) listed.push(command);
  }
  const sorted = sortCommands(listed, order);
  return {
    regular: sorted.filter((command) => command.destructive !== true),
    destructive: sorted.filter((command) => command.destructive === true),
  };
}

export const countCommands = (commands: ContextMenuCommands): number =>
  commands.regular.length + commands.destructive.length;

/** The first shortcut, shown as the item's key hint. */
const hintOf = (command: Command): string | readonly string[] | undefined => command.shortcuts?.[0];

/** The menu's entries: the header, the commands, a separator, then the destructive commands. */
export function toMenuEntries(
  header: string,
  commands: ContextMenuCommands,
  choose: (command: Command) => void,
): MenuEntry[] {
  const item = (command: Command): MenuEntry => {
    const shortcut = hintOf(command);
    return {
      type: 'item',
      label: command.title,
      ...(shortcut === undefined ? {} : { shortcut }),
      onSelect: () => {
        choose(command);
      },
    };
  };
  return [
    { type: 'label', label: header },
    ...commands.regular.map(item),
    ...(commands.regular.length > 0 && commands.destructive.length > 0
      ? [{ type: 'separator' } satisfies MenuEntry]
      : []),
    ...commands.destructive.map(item),
  ];
}

/** Same ids, titles, hints and header: nothing the menu shows changed. */
export function sameMenu(
  a: { header: string; commands: ContextMenuCommands },
  b: { header: string; commands: ContextMenuCommands },
): boolean {
  const flat = (c: ContextMenuCommands) =>
    [...c.regular, ...c.destructive].map(
      (command) => `${command.id}|${command.title}|${JSON.stringify(command.shortcuts ?? [])}`,
    );
  const left = flat(a.commands);
  const right = flat(b.commands);
  return (
    a.header === b.header &&
    left.length === right.length &&
    left.every((value, i) => value === right[i]) &&
    a.commands.regular.length === b.commands.regular.length
  );
}
