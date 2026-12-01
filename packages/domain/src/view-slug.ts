// The cosmetic slug of a custom view's URL, `/view/:id/<slug>` (SPEC-021 §3.4 item 3). It folds
// and cuts exactly like an issue's (`issueSlug`, SPEC-011 §4.1), so the two never disagree. Only
// the id selects the view: the slug can be wrong or missing and the link still opens it.
import { issueSlug } from './issue.js';

/** The slug of a view's name; empty when the name has no letters or digits. */
export function viewSlug(name: string): string {
  return issueSlug(name);
}

/** The view's path, `/view/<id>/<slug>`, or `/view/<id>` for an empty slug. */
export function viewPath(id: string, name: string): string {
  const slug = viewSlug(name);
  return slug === '' ? `/view/${id}` : `/view/${id}/${slug}`;
}

/**
 * The view's absolute URL on the workspace's address (`SURFACE_URL` on the server, the page's
 * origin on the client). A trailing slash on the base is dropped, and a base with a path keeps it.
 */
export function viewUrl(base: string, id: string, name: string): string {
  return `${base.replace(/\/+$/, '')}${viewPath(id, name)}`;
}
