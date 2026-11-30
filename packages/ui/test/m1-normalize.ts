/**
 * Markup with the generated parts removed, so two renders compare on structure: CSS Modules hash
 * each class (`_root_980132` becomes `root`) and the hash changes with the file's path and content.
 */
export function normalize(html: string): string {
  return html.replace(/\b_([A-Za-z0-9]+)_[a-z0-9]{6}\b/g, '$1');
}
