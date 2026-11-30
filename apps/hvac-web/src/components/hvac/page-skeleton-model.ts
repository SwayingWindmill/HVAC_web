// Slot rules for the shared page skeleton (DESIGN.md §5.2): the big-number strip carries 3–6 numbers and at
// most four of them use the metric-lg size; the rest step down to metric-md.

export const BIG_NUMBER_MAX_ITEMS = 6;
export const BIG_NUMBER_MAX_LARGE = 4;

export type BigNumberSize = 'lg' | 'md';

export interface BigNumberRequest {
  /** Ask for the small size explicitly; by default a number asks for the large one. */
  readonly size?: BigNumberSize;
}

/**
 * Sizes for each strip item in order: large requests are honoured left to right until four are used.
 * More than six numbers means the page answers more than one question; that is a page bug, so it throws.
 */
export function planBigNumberSizes(items: readonly BigNumberRequest[]): BigNumberSize[] {
  if (items.length > BIG_NUMBER_MAX_ITEMS) {
    throw new Error(`big-number strip holds at most ${BIG_NUMBER_MAX_ITEMS} numbers, got ${items.length}; split the page (DESIGN.md §5.1)`);
  }
  let large = 0;
  return items.map((item) => {
    if (item.size === 'md' || large >= BIG_NUMBER_MAX_LARGE) return 'md';
    large += 1;
    return 'lg';
  });
}

export type PageStatusTone = 'normal' | 'critical' | 'major' | 'minor' | 'warning' | 'info';

