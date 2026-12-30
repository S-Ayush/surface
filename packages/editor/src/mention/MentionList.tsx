/**
 * The `@` list (SPEC-041 §7): the suggestion engine's entries under section headings. The editor
 * keeps focus and owns the keys (`suggestion.ts`); this draws and takes mouse picks. It opens
 * below the cursor, or above it when there is no room.
 */
import { useLayoutEffect, useRef } from 'react';
import { optionId } from '../slashMenu.js';
import type { SuggestionState } from '../suggestion.js';
import { MENTION_SECTIONS } from './list.js';
import type { MentionCandidate } from './provider.js';

export interface MentionListProps {
  readonly id: string;
  readonly state: SuggestionState<MentionCandidate> | null;
  readonly onPick: (
    item: MentionCandidate,
    match: SuggestionState<MentionCandidate>['match'],
  ) => void;
}

export function MentionList({ id, state, onPick }: MentionListProps) {
  const list = useRef<HTMLDivElement | null>(null);
  const active = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const element = list.current;
    if (element === null || state === null) return;
    const { left, top, bottom } = state.anchor;
    const { innerWidth, innerHeight } = element.ownerDocument.defaultView ?? window;
    const above = bottom + element.offsetHeight > innerHeight && top > innerHeight - bottom;
    element.style.top = above ? 'auto' : `${String(bottom)}px`;
    element.style.bottom = above ? `${String(innerHeight - top)}px` : 'auto';
    element.style.left = `${String(Math.max(0, Math.min(left, innerWidth - element.offsetWidth)))}px`;
  }, [state]);

  const index = state?.index;
  useLayoutEffect(() => {
    // jsdom has no scrollIntoView.
    active.current?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);

  if (state === null || state.items.length === 0) return null;
  return (
    <div
      ref={list}
      id={id}
      role="listbox"
      aria-label="Mention"
      className="surface-editor-suggest surface-editor-mentions"
    >
      {MENTION_SECTIONS.map(({ kind, title }) => {
        const rows = state.items
          .map((item, position) => ({ item, position }))
          .filter(({ item }) => item.kind === kind);
        if (rows.length === 0) return null;
        return (
          <div key={kind} role="group" aria-label={title}>
            <div className="surface-editor-suggest-heading" aria-hidden="true">
              {title}
            </div>
            {rows.map(({ item, position }) => (
              <div
                key={item.id}
                id={optionId(id, position)}
                role="option"
                aria-selected={position === state.index}
                ref={position === state.index ? active : undefined}
                className="surface-editor-suggest-item surface-editor-mention-item"
                // The editor keeps focus: a click must not blur it.
                onMouseDown={(event) => {
                  event.preventDefault();
                  onPick(item, state.match);
                }}
              >
                {kind === 'user' && (
                  <span className="surface-editor-mention-avatar" aria-hidden="true">
                    {item.label.slice(0, 1).toUpperCase()}
                  </span>
                )}
                {kind === 'issue' && item.detail !== undefined && (
                  <span className="surface-editor-mention-detail">{item.detail}</span>
                )}
                <span className="surface-editor-mention-label">{item.label}</span>
                {kind === 'user' && item.detail !== undefined && (
                  <span className="surface-editor-mention-detail">{item.detail}</span>
                )}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
