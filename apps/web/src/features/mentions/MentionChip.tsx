// A mention as it reads now (SPEC-041 §7). The wrapper (the chip's box) is the editor's and
// `DocView`'s; this is what goes in it, kept current as the replica and the lookups change.
import { MENTION_FALLBACK_LABEL, type MentionRef } from '@surface/domain';
import { StatusIcon, type StatusIconProps } from '@surface/ui';
import { useRouter } from '@tanstack/react-router';
import { use, useCallback, type MouseEvent, type ReactNode } from 'react';
import { AppContext } from '../../app/context.js';
import { useReactive } from '../../command-menu/reactive.js';
import { structurallyEqual } from '../../app/equal.js';
import { isColorHue } from '../issues/issue-view.js';
import { ProjectIcon } from '../planning/projects/ProjectIcon.js';
import styles from './mentions.module.css';
import { mentionResolverFor, type ChipView } from './resolver.js';

export const TITLE_LIMIT = 40;

export function cutTitle(title: string): string {
  const letters = [...title];
  return letters.length <= TITLE_LIMIT
    ? title
    : `${letters.slice(0, TITLE_LIMIT).join('').trimEnd()}…`;
}

export function useChipView(mention: MentionRef): ChipView {
  const app = use(AppContext);
  const { kind, id } = mention;
  const read = useCallback((): ChipView => {
    const store = app?.readyStore;
    if (app === null || store === null || store === undefined) {
      return { state: 'inaccessible', label: MENTION_FALLBACK_LABEL[kind] };
    }
    return mentionResolverFor(store, app.session?.userId ?? null).view({ kind, id });
  }, [app, kind, id]);
  return useReactive(read, structurallyEqual);
}

const hue = (color: string | null): Pick<StatusIconProps, 'color'> =>
  color !== null && isColorHue(color) ? { color } : {};

export function MentionChip({
  mention,
  linked,
}: {
  readonly mention: MentionRef;
  /** Read mode: a link in the tab order. In the editor the chip is text. */
  readonly linked: boolean;
}) {
  const view = useChipView(mention);
  const router = useRouter({ warn: false });
  const follow = (href: string) => (event: MouseEvent) => {
    // A plain click stays in the app; a modified one is the browser's.
    if (router === null || router === undefined || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void router.navigate({ href });
  };
  const chip = (href: string, title: string, children: ReactNode, data: object = {}) =>
    linked ? (
      // A browser copying part of the chip keeps this link: the two `data-mention-*` make it
      // paste as the chip, not as the address and title (SPEC-041 §5).
      <a
        className={styles.chip}
        href={href}
        title={title}
        onClick={follow(href)}
        data-mention-kind={mention.kind}
        data-mention-id={mention.id}
        {...data}
      >
        {children}
      </a>
    ) : (
      <span className={styles.chip} title={title} {...data}>
        {children}
      </span>
    );

  switch (view.state) {
    case 'user':
      return chip(
        view.href,
        view.deactivated ? `${view.name} (deactivated)` : view.name,
        view.label,
        {
          ...(view.me ? { 'data-me': true } : {}),
          ...(view.deactivated ? { 'data-muted': true } : {}),
        },
      );
    case 'issue': {
      const closed = view.status.category === 'completed' || view.status.category === 'canceled';
      return chip(
        view.href,
        `${view.label} (${view.status.name})`,
        <>
          <StatusIcon
            category={view.status.category}
            label={view.status.name}
            {...hue(view.status.color)}
          />
          <span className={styles.identifier}>{view.identifier}</span>{' '}
          <span className={closed ? styles.closed : undefined}>{cutTitle(view.title)}</span>
        </>,
      );
    }
    case 'project':
      return chip(
        view.href,
        view.label,
        <>
          <ProjectIcon icon={view.icon} color={view.color} />
          <span>{cutTitle(view.label)}</span>
        </>,
      );
    case 'loading':
      return (
        <span aria-busy="true" className={styles.loading}>
          {view.label}
        </span>
      );
    case 'offline':
    case 'inaccessible':
      return <span className={styles.chip}>{view.label}</span>;
  }
}

/** For `DocView`'s `renderMention`. */
export const renderMentionChip = (mention: MentionRef): ReactNode => (
  <MentionChip mention={mention} linked />
);
