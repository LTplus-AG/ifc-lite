/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser lazy hook for non-spatial hierarchy grouping builders (`type`,
 * `ifc-type`, `material`, `groups`), mirroring `usePresentationLayerBuilder`.
 */

import { useEffect, useState } from 'react';
import type * as Impl from './nonSpatialTreeBuilders.impl.js';

export type NonSpatialTreeBuilders = typeof Impl;

let cached: NonSpatialTreeBuilders | undefined;
let pending: Promise<NonSpatialTreeBuilders> | undefined;

function loadBuilders(): Promise<NonSpatialTreeBuilders> {
  if (cached) return Promise.resolve(cached);
  pending ??= import('./nonSpatialTreeBuilders.impl.js').then(
    (mod) => { cached = mod; return mod; },
    (error: unknown) => { pending = undefined; throw error; },
  );
  return pending;
}

export function useNonSpatialTreeBuilders(enabled: boolean): {
  builders: NonSpatialTreeBuilders | undefined;
  ready: boolean;
} {
  const [loaded, setLoaded] = useState<NonSpatialTreeBuilders | undefined>(() => cached);
  useEffect(() => {
    if (!enabled || cached) return;
    let active = true;
    void loadBuilders().then(
      (mod) => { if (active) setLoaded(mod); },
      (error: unknown) => { console.warn('[hierarchy] non-spatial tree builders unavailable:', error); },
    );
    return () => { active = false; };
  }, [enabled]);
  const builders = cached ?? loaded;
  return { builders, ready: !enabled || Boolean(builders) };
}
