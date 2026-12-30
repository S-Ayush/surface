// The Search page's ordering and Include archived, remembered per device (SPEC-023 §3.2 item 7).
import type { SearchOrder } from '../../search/types.js';

type Kv = Pick<Storage, 'getItem' | 'setItem'>;

export const ORDER_LABELS: readonly { readonly value: SearchOrder; readonly label: string }[] = [
  { value: 'relevance', label: 'Most relevant' },
  { value: 'updatedAt', label: 'Last updated' },
  { value: 'createdAt', label: 'Last created' },
];

export interface SearchDisplay {
  readonly order: SearchOrder;
  readonly includeArchived: boolean;
}

const KEY = 'surface.searchDisplay';
const DEFAULT: SearchDisplay = { order: 'relevance', includeArchived: true };

function storageOrNull(): Kv | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readSearchDisplay(storage: Kv | null = storageOrNull()): SearchDisplay {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? 'null');
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT;
    const order = 'order' in parsed ? parsed.order : undefined;
    const archived = 'includeArchived' in parsed ? parsed.includeArchived : undefined;
    return {
      order: ORDER_LABELS.find((o) => o.value === order)?.value ?? DEFAULT.order,
      includeArchived: typeof archived === 'boolean' ? archived : DEFAULT.includeArchived,
    };
  } catch {
    return DEFAULT;
  }
}

export function saveSearchDisplay(
  display: SearchDisplay,
  storage: Kv | null = storageOrNull(),
): void {
  try {
    storage?.setItem(KEY, JSON.stringify(display));
  } catch {
    // Not remembered; the page still shows the choice.
  }
}
