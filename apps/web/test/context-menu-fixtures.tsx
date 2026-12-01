// Fixtures for the context menu tests (PLAN-022 S28): a fake item type that lives only in the
// tests, fake commands and sources, and a mounted host. The real registry has no item type yet
// (S29 to S33 add them), so the mechanism is tested with these.
import { observable, runInAction } from 'mobx';
import { act, StrictMode, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import { ContextMenuHost } from '../src/command-menu/ContextMenuHost.js';
import {
  contextTargetProps,
  type ContextTargetRegistry,
  type ContextTargetType,
} from '../src/command-menu/context-targets.js';
import type {
  Command,
  CommandContext,
  CommandSource,
  CommandTarget,
} from '../src/command-menu/model.js';
import { context } from './command-fixtures.js';

/** A command that acts on whatever target it is asked about, unless `over` says otherwise. */
export function fakeCommand(id: string, over: Partial<Command> = {}): Command {
  return {
    id,
    title: id,
    section: 'settings',
    appliesTo: () => true,
    run: vi.fn(),
    ...over,
  };
}

export const sourceOf =
  (...commands: readonly Command[]): CommandSource =>
  () =>
    commands;

/**
 * The fake item type. Its items are "widgets" held in a MobX map, the stand-in for the replica: a
 * widget that leaves the map is gone, like a row that left the store. It maps to the `draft`
 * command context, which no real menu uses yet.
 */
export function widgetType(
  widgets: Map<string, string>,
  over: Partial<ContextTargetType> = {},
): ContextTargetType {
  return {
    type: 'widget',
    contexts: ['draft'],
    describe: (id) => {
      const name = widgets.get(id);
      return name === undefined ? null : { label: name };
    },
    ...over,
  };
}

export const replica = (entries: readonly [string, string][]) =>
  observable.map<string, string>(new Map(entries));

export const removeFromReplica = (widgets: Map<string, string>, id: string) => {
  runInAction(() => {
    widgets.delete(id);
  });
};

export const widgetProps = (id: string) => contextTargetProps('widget', id);

/** A `contextmenu` event as a browser makes it. `at: null` is the keyboard's: no pointer position. */
export function contextMenuEvent(at: { x: number; y: number } | null = { x: 40, y: 50 }) {
  return new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    ...(at === null ? { clientX: 0, clientY: 0 } : { clientX: at.x, clientY: at.y }),
  });
}

export function fire(target: EventTarget, at: { x: number; y: number } | null = { x: 40, y: 50 }) {
  const event = contextMenuEvent(at);
  target.dispatchEvent(event);
  return event;
}

export type MountedHost = {
  readonly container: HTMLElement;
  rerender: (node: ReactNode) => Promise<void>;
  unmount: () => Promise<void>;
};

export type HostOptions = {
  registry: ContextTargetRegistry;
  sources: readonly CommandSource[];
  onOpenPage?: (command: Command, target: CommandTarget) => void;
  /** Builds the command context; defaults to a signed-in member with the given target. */
  build?: (target: CommandTarget) => CommandContext;
  children?: ReactNode;
  /** Render under React's Strict Mode (effects run twice). */
  strict?: boolean;
  /** Mount this many hosts (the app has one; two must still open one menu per event). */
  hosts?: number;
};

/** Mounts the host beside `children` (the items). Unmount in `afterEach`. */
export async function mountHost(options: HostOptions): Promise<MountedHost> {
  const container = document.createElement('div');
  document.body.append(container);
  const root: Root = createRoot(container);
  const hosts = Array.from({ length: options.hosts ?? 1 }, (_, index) => (
    <ContextMenuHost
      key={index}
      sources={options.sources}
      context={options.build ?? ((target) => context({ target }))}
      store={null}
      onOpenPage={options.onOpenPage ?? (() => undefined)}
      targets={options.registry}
    />
  ));
  let gone = false;
  const render = (children: ReactNode) => {
    const tree = (
      <>
        <main id="main" tabIndex={-1}>
          {children}
        </main>
        {hosts}
      </>
    );
    return options.strict === true ? <StrictMode>{tree}</StrictMode> : tree;
  };
  await act(async () => {
    root.render(render(options.children));
    await Promise.resolve();
  });
  return {
    container,
    rerender: async (node) => {
      await act(async () => {
        root.render(render(node));
        await Promise.resolve();
      });
    },
    unmount: async () => {
      if (gone) return;
      gone = true;
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
      container.remove();
    },
  };
}

export async function inAct(change: () => unknown): Promise<void> {
  await act(async () => {
    change();
    await Promise.resolve();
  });
}
