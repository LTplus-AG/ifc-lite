/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useRef } from 'react';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { materialJoinMutationSignature } from '@/lib/drawing/single-material-cut-key';

/**
 * Stable signature of live `mutationViews` edits that can affect single-material
 * cut joins (`IfcRelAssociatesMaterial`, `IfcRelDefinesByType`, `IfcMaterial*`,
 * or deleted types). Unrelated edits (e.g. wall `Name` or psets) keep the same
 * string so open drawings and section caps do not recut.
 */
export function useMaterialJoinMutationKey(legacyStore?: IfcDataStore | null): string {
  const models = useViewerStore((s) => s.models);
  const storeLegacy = useViewerStore((s) => s.ifcDataStore);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion ?? 0);
  const effectiveLegacy = legacyStore ?? storeLegacy ?? null;
  const cache = useRef<{
    models: typeof models;
    effectiveLegacy: IfcDataStore | null;
    mutationViews: typeof mutationViews;
    mutationVersion: number;
    key: string;
  } | null>(null);
  const prev = cache.current;
  if (
    prev
    && prev.models === models
    && prev.effectiveLegacy === effectiveLegacy
    && prev.mutationViews === mutationViews
    && prev.mutationVersion === mutationVersion
  ) {
    return prev.key;
  }
  const key = materialJoinMutationSignature({ models, mutationViews }, effectiveLegacy);
  cache.current = { models, effectiveLegacy, mutationViews, mutationVersion, key };
  return key;
}
