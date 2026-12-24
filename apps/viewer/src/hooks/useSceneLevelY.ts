/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { sceneLevelY } from '@/lib/level-arrival';
import { useViewerStore } from '@/store';

/** The Exploded lifts the scene holds now. Built again only when the lifts change, not on each step of a move by hand (#14935). */
export function useSceneLevelY(): ReadonlyMap<number, number> {
  const models = useViewerStore((s) => s.models);
  const appliedEntityLevelOffsets = useViewerStore((s) => s.appliedEntityLevelOffsets);
  const levelOffsetsBeforePending = useViewerStore((s) => s.levelOffsetsBeforePending);
  return useMemo(() => sceneLevelY({ models, appliedEntityLevelOffsets, levelOffsetsBeforePending }), [models, appliedEntityLevelOffsets, levelOffsetsBeforePending]);
}
