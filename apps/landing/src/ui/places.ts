/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { STOPS } from '../world/journey.js';

/** What stands behind the three buttons of a stop. */
export const DEPTHS = ['what', 'how', 'proof'] as const;
export type Depth = (typeof DEPTHS)[number];

export type Place = { stop: number; depth?: Depth } | { index: 'index' | 'guides' | 'modules' | 'results' | 'credits' };

/** Where the anchors of the page before this one lead now. Other sites link to them. */
const OLD: Record<string, Place> = {
  what: { stop: 2, depth: 'what' },
  setup: { stop: 2, depth: 'how' },
  code: { stop: 8, depth: 'how' },
  perf: { stop: 1, depth: 'proof' },
  packages: { stop: 9, depth: 'what' },
  support: { stop: 0, depth: 'proof' },
  docs: { index: 'index' },
};

/** "#storey-how" and friends. Undefined when the fragment names something else. */
export function placeOf(hash: string): Place | undefined {
  const name = hash.replace(/^#/, '');
  if (name === 'index' || name === 'guides' || name === 'modules' || name === 'results' || name === 'credits') return { index: name };
  if (Object.hasOwn(OLD, name)) return OLD[name];
  const [id, tail] = name.split('-');
  const stop = STOPS.findIndex((candidate) => candidate.id === id);
  if (stop < 0) return undefined;
  const depth = DEPTHS.find((candidate) => candidate === tail);
  return tail && !depth ? undefined : { stop, depth };
}

/** The element a place has in the plain document. */
export function elementOf(place: Place): HTMLElement | null {
  return document.getElementById('index' in place ? place.index : `${STOPS[place.stop].id}${place.depth ? `-${place.depth}` : ''}`);
}
