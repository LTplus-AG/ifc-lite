/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useMemo } from 'react';
import { type IfcDataStore, type CurrentProjectUnitResult } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { entityUnitContexts } from '@/lib/units/entity-project-units';

/**
 * Current unit context must not fall back to the source snapshot after refusal (#7353).
 * With `expressId`, the units of the project that entity belongs to (#14634).
 */
export function useCurrentProjectUnits(store: IfcDataStore | null, view: MutablePropertyView | undefined, expressId?: number): CurrentProjectUnitResult {
  const revision = view?.getMutationRevision();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the mutation view is edited in place, so only its revision tells that a project unit changed
  const units = useMemo(() => entityUnitContexts(store, view), [store, view, revision]);
  return expressId === undefined ? units.file : units.of(expressId);
}
