/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fits every ViewCube face label under `root` to its room (`data-room`, in
 * CSS px), measuring the text as drawn (its font, fallback glyphs and
 * capitals included): `maxPx` wherever the word fits, smaller only when it
 * does not, never below `minPx`; a word still too wide at `minPx` closes up
 * its letter spacing instead. Each label is an inline-block, so its
 * `offsetWidth` is the text's width, unaffected by the cube's 3D transform.
 *
 * Self-contained (no imports, no outer references): the Chrome test runs this
 * same function in the page.
 */
export function fitViewCubeLabels(root: ParentNode, maxPx = 11, minPx = 9): void {
  const labels = root.querySelectorAll<HTMLElement>('[data-viewcube-label]');
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    const room = Number(label.dataset.room);
    label.style.fontSize = `${maxPx}px`;
    label.style.letterSpacing = '0px';
    const width = label.offsetWidth;
    if (!(room > 0) || width <= room) continue;
    const px = Math.max(minPx, Math.floor(((maxPx * room) / width) * 10) / 10);
    label.style.fontSize = `${px}px`;
    const shrunk = label.offsetWidth;
    if (shrunk > room) {
      const chars = Array.from(label.textContent ?? '').length || 1;
      label.style.letterSpacing = `${Math.floor(((room - shrunk) / chars) * 100) / 100}px`;
    }
  }
}
