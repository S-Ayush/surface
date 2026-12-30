// The hooks that hand mentions to the editor, and to plain-text previews.
import type { DocNodeJSON } from '@surface/domain';
import { docToText } from '@surface/editor/schema';
import type { MentionProvider } from '@surface/editor';
import { use, useCallback, useMemo } from 'react';
import { AppContext } from '../../app/context.js';
import { useReactive } from '../../command-menu/reactive.js';
import { useCurrentSearch } from '../../search/current.js';
import { mentionProvider, type MentionScope } from './provider.js';
import { mentionResolverFor } from './resolver.js';

function useMentionStore() {
  const app = use(AppContext);
  const read = useCallback(() => app?.readyStore ?? null, [app]);
  const store = useReactive(read, Object.is);
  return { store, me: app?.session?.userId ?? null };
}

/** Undefined without a replica: then there is no `@` list. */
export function useMentionProvider(scope: MentionScope = {}): MentionProvider | undefined {
  const { store, me } = useMentionStore();
  const search = useCurrentSearch();
  const { issueId, teamId, projectId } = scope;
  return useMemo(() => {
    if (store === null) return undefined;
    return mentionProvider(
      { pool: store.pool, resolver: mentionResolverFor(store, me), search: () => search },
      {
        ...(issueId === undefined ? {} : { issueId }),
        ...(teamId === undefined ? {} : { teamId }),
        ...(projectId === undefined ? {} : { projectId }),
      },
    );
  }, [store, me, search, issueId, teamId, projectId]);
}

/** A document as one line of text, mentions reading as their chips do. */
export function useMentionText(doc: DocNodeJSON | undefined): string {
  const { store, me } = useMentionStore();
  const read = useCallback(() => {
    if (doc === undefined) return '';
    const resolver = store === null ? undefined : mentionResolverFor(store, me);
    return docToText(doc, resolver?.label).trim();
  }, [doc, store, me]);
  return useReactive(read, Object.is);
}
