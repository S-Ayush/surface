// Commands act on the target they are listed for (SPEC-022 §3.11, PLAN-022 S29's requirement), not
// on whatever row has focus. While a command of a source is checked or run, its target is known
// here; the feature hooks that register app commands read it in their `when` and `run`.
import type {
  Command,
  CommandContext,
  CommandSource,
  CommandTarget,
} from '../../command-menu/model.js';
import type { UiContext } from '@surface/operations';

let current: Exclude<CommandTarget, { readonly kind: 'global' }> | undefined;

export function withTarget<T>(target: CommandTarget, run: () => T): T {
  const before = current;
  current = target.kind === 'global' ? undefined : target;
  try {
    return run();
  } finally {
    current = before;
  }
}

/** The ids of the target being checked or run, when it is one of `kinds`. */
export function targetedIds(...kinds: readonly UiContext[]): readonly string[] | undefined {
  return current !== undefined && kinds.includes(current.kind) ? current.ids : undefined;
}

/** The kind of the target being checked or run. */
export const targetedKind = (): UiContext | undefined => current?.kind;

/** True when the command is for something of this kind other than `id`: a page's own stays out. */
export function targetsAnother(kind: UiContext, id: string): boolean {
  const ids = targetedIds(kind, ...(kind === 'issue' ? (['issues'] as const) : []));
  return ids !== undefined && (ids.length !== 1 || ids[0] !== id);
}

/** The source with every check and run made under the context's own target. */
export function targeted(source: CommandSource): CommandSource {
  const bound =
    <T>(fn: (ctx: CommandContext) => T) =>
    (ctx: CommandContext): T =>
      withTarget(ctx.target, () => fn(ctx));
  return (ctx) =>
    bound(source)(ctx).map((command): Command => ({
      ...command,
      ...(command.when === undefined ? {} : { when: bound(command.when) }),
      ...(command.run === undefined ? {} : { run: bound(command.run) }),
      ...(command.page === undefined ? {} : { page: bound(command.page) }),
    }));
}
