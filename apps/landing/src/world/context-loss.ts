/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Browsers take the graphics card away from a page now and then, and mostly give it back. */

/** Milliseconds a visitor looks at a page without a picture before it is given up. */
const GRACE = 6000;

interface Turns {
  lost(): void;
  back(): void;
  /** It did not come back in time. */
  gone(): void;
}

/** The canvas carries `data-lost` until there is a picture on it again, so the page can show something in its place. */
type Canvas = EventTarget & Pick<Element, 'toggleAttribute'>;

interface Page extends EventTarget {
  readonly hidden: boolean;
}

/**
 * Returns what must be called with every picture: the card comes back empty, and the levels take a while.
 *
 * The time does not count in a hidden tab. Phones take the context away there to save memory, and give it back once the
 * visitor returns, however long that takes.
 */
export function watchContext(canvas: Canvas, signal: AbortSignal, turns: Turns, page: Page = document): () => void {
  let lost = false;
  let empty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const count = (): void => {
    clearTimeout(timer);
    if (lost && !page.hidden) timer = setTimeout(turns.gone, GRACE);
  };
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    lost = empty = true;
    canvas.toggleAttribute('data-lost', true);
    turns.lost();
    count();
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false;
    count();
    turns.back();
  }, { signal });
  page.addEventListener('visibilitychange', count, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return () => {
    if (lost || !empty) return;
    empty = false;
    canvas.toggleAttribute('data-lost', false);
  };
}
