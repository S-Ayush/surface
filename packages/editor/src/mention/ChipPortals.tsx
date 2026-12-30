// What the host draws inside each of the editor's chips (SPEC-041 §7).
import { Fragment, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ChipStore } from './chips.js';
import type { MentionProvider } from './provider.js';

export function ChipPortals({
  chips,
  provider,
}: {
  readonly chips: ChipStore;
  readonly provider: MentionProvider | undefined;
}) {
  const drawn = useSyncExternalStore(chips.subscribe, chips.snapshot);
  if (provider?.render === undefined) return null;
  return drawn.map(({ key, dom, mention }) => (
    <Fragment key={key}>{createPortal(provider.render?.(mention), dom)}</Fragment>
  ));
}
