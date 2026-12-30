// A comment the page was opened for, when its address can't say so: the Inbox's detail (SPEC-040
// §7). The timeline treats it like a comment link: it opens the thread, scrolls and highlights,
// once.
import { createContext } from 'react';

export const LinkedCommentContext = createContext<string | undefined>(undefined);
