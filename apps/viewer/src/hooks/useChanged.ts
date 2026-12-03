/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';

/**
 * True on the render where any of `deps` differs (`Object.is`) from the last
 * render that saw them. For adjusting state during render when an input
 * changes, instead of in an effect, which commits once with the stale state
 * first (#12305):
 *
 *   if (useChanged([modelId, entityId])) setNavStack([]);
 *
 * The caller's setState runs during render, so React re-renders before
 * committing. The first render reports no change: seed `useState` instead.
 */
export function useChanged(deps: readonly unknown[]): boolean {
  const [seen, setSeen] = useState(deps);
  const changed = deps.length !== seen.length || deps.some((value, i) => !Object.is(value, seen[i]));
  if (changed) setSeen(deps);
  return changed;
}
