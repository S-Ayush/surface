// Markup comparisons for the leak tests: the page's HTML with React's generated ids made equal.
// Not a test file.
//
// `useId` hands out `_r_<counter in base 32>_` (React 19, `react-dom-client` `mountId`, with the
// default `identifierPrefix`). The counter is one per module, so two mounts in one test file never
// get the same ids, whatever the root or prefix: the ids must be normalised instead. Each distinct
// generated id becomes `[id-N]`, N by first appearance, so a label that points at the wrong
// element, a missing, extra, swapped or repeated id still changes the markup.

/** The attributes whose value is an id or a list of ids. Nothing else is touched. */
const ID_ATTRIBUTES = [
  'id',
  'for',
  'form',
  'list',
  'headers',
  'aria-labelledby',
  'aria-describedby',
  'aria-controls',
  'aria-owns',
  'aria-details',
  'aria-errormessage',
  'aria-flowto',
  'aria-activedescendant',
] as const;

/** What `useId` produces: `_r_` + a counter in base 32 without leading zeros + `_`. */
const GENERATED_ID = /^_r_(?:0|[1-9a-v][0-9a-v]*)_$/;

/**
 * `root`'s HTML with the generated ids replaced. `reserved` is text that must stay visible if it
 * ever turns up in an id (team keys, names, user ids): an id containing any of it is left as it is
 * even when it looks generated, so a private name in an id still shows up in the comparison.
 */
export function markupWithStableIds(root: Element, reserved: readonly string[] = []): string {
  const copy = root.cloneNode(true);
  if (!(copy instanceof Element)) throw new Error('Expected an element to compare.');
  const lowered = reserved.map((word) => word.toLowerCase());
  const placeholders = new Map<string, string>();
  const replace = (token: string): string => {
    // A page that already holds a placeholder could be mistaken for a normalised one.
    if (/^\[id-\d+\]$/.test(token)) throw new Error(`The page holds the placeholder ${token}.`);
    if (!GENERATED_ID.test(token)) return token;
    if (lowered.some((word) => word !== '' && token.toLowerCase().includes(word))) return token;
    const known = placeholders.get(token);
    if (known !== undefined) return known;
    const next = `[id-${String(placeholders.size + 1)}]`;
    placeholders.set(token, next);
    return next;
  };
  for (const element of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of ID_ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value === null) continue;
      element.setAttribute(name, value.split(/\s+/).map(replace).join(' '));
    }
  }
  return copy.innerHTML;
}
