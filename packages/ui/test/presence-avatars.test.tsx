// @vitest-environment jsdom
// SPEC-045 §7: the people past the fourth are counted, and still named.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '../src/components/Tooltip/Tooltip.js';
import { PresenceAvatars } from '../src/components/PresenceAvatars/PresenceAvatars.js';

describe('PresenceAvatars', () => {
  it('names those behind "+n"', () => {
    const people = ['Ana', 'Leo', 'Mira', 'Noah', 'Ivy', 'Omar'].map((name) => ({
      id: name,
      name,
      editing: name === 'Omar',
    }));
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <PresenceAvatars people={people} />
      </TooltipProvider>,
    );
    expect(html).toContain('aria-label="2 more: Ivy, Omar, editing"');
  });
});
