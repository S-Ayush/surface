// What a context menu lists (SPEC-022 §3.11 "Which commands", AC-31): the commands `Mod+K` lists
// for the target's context, outside the Navigation source and the `global` context, in the
// table's order, destructive ones last. The menu has no item of its own: every entry is a Command
// from a source, checked with the same `when` (context, `ui.available`, permission pre-check) that
// `Mod+K` uses (`isOffered`), and run through the same `execute`.
import type { MenuEntry } from '@surface/ui';
import type { Presentation } from './context-targets.js';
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

/** A name also covers its per-item ids: `favorite:team` is `favorite:team:<id>`. */
const names = (id: string, command: Command): boolean =>
  command.id === id || command.id.startsWith(`${id}:`);

/** Stable sort by the table's `order`; commands it does not name follow, by section, then source order. */
function sortCommands(commands: readonly Command[], order: readonly string[]): Command[] {
  const rank = (command: Command): number => {
    const named = order.findIndex((id) => names(id, command));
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
  /** `order` is then the whole menu, not just its order. */
  only = false,
): ContextMenuCommands {
  const seen = new Set<string>();
  const listed: Command[] = [];
  for (const command of collect(sources, ctx)) {
    // As `rankCommands` does: the first copy that is offered counts, a hidden copy does not
    // shadow a later one.
    if (seen.has(command.id) || !isOffered(command, ctx)) continue;
    seen.add(command.id);
    if (inContextMenu(command, ctx) && (!only || order.some((id) => names(id, command)))) {
      listed.push(command);
    }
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

const hint = (command: Command) => {
  const shortcut = hintOf(command);
  return shortcut === undefined ? {} : { shortcut };
};

/** The choices of a command that opens a list page ("Leave team…", "Change role…"). */
function pageOptions(command: Command, ctx: CommandContext | undefined): MenuEntry[] | undefined {
  if (command.page === undefined || ctx === undefined) return undefined;
  const page = command.page(ctx);
  if (page.body !== undefined || page.searchOnly === true) return undefined;
  const items = page.items();
  if (items.length === 0) return undefined;
  return items.map((choice) => ({
    type: 'item',
    id: choice.id,
    label: choice.title,
    onSelect: () => {
      void choice.run();
    },
  }));
}

/** The most choices a submenu draws when the command has a page to search instead. */
export const SUBMENU_LIMIT = 20;

/** What a command's submenu offers, if it is one. */
export const optionsOf = (
  command: Command,
  shown: Presentation | undefined,
  ctx: CommandContext | undefined,
): readonly MenuEntry[] | undefined => shown?.options ?? pageOptions(command, ctx);

/**
 * The menu's entries: the header, the commands, a separator, then the destructive commands. A
 * command with choices is a submenu; commands of one group share a submenu.
 */
export function toMenuEntries(
  header: string,
  commands: ContextMenuCommands,
  choose: (command: Command) => void,
  present: (command: Command) => Presentation | undefined = () => undefined,
  ctx?: CommandContext,
  /** The submenu's choices as the host runs them. */
  bind: (command: Command, options: readonly MenuEntry[]) => readonly MenuEntry[] = (_, o) => o,
): MenuEntry[] {
  const groups = new Map<string, MenuEntry[]>();
  const build = (list: readonly Command[]): MenuEntry[] => {
    const entries: MenuEntry[] = [];
    const last: MenuEntry[] = [];
    for (const command of list) {
      const shown = present(command);
      const icon = shown?.icon === undefined ? {} : { icon: shown.icon };
      const listed = optionsOf(command, shown, ctx);
      // Too many for a submenu (projects, labels, people): the command's page has a search.
      const options =
        listed !== undefined && listed.length > SUBMENU_LIMIT && command.page !== undefined
          ? undefined
          : listed;
      const entry: MenuEntry =
        options === undefined || options.length === 0
          ? {
              type: 'item',
              label: shown?.label ?? command.title,
              ...icon,
              ...hint(command),
              onSelect: () => {
                choose(command);
              },
            }
          : {
              type: 'submenu',
              label: shown?.label ?? command.title,
              ...icon,
              ...hint(command),
              items: bind(command, options),
            };
      const group = shown?.group;
      if (group === undefined) {
        entries.push(entry);
        continue;
      }
      const known = groups.get(group.label);
      if (known !== undefined) {
        known.push(entry);
        continue;
      }
      const members = [entry];
      groups.set(group.label, members);
      (group.atEnd === true ? last : entries).push({
        type: 'submenu',
        label: group.label,
        ...(group.icon === undefined ? {} : { icon: group.icon }),
        items: members,
      });
    }
    return [...entries, ...last];
  };
  const regular = build(commands.regular);
  const destructive = build(commands.destructive);
  return [
    { type: 'label', label: header },
    ...regular,
    ...(regular.length > 0 && destructive.length > 0
      ? [{ type: 'separator' } satisfies MenuEntry]
      : []),
    ...destructive,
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
