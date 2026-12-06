/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useLayoutEffect, useState } from 'react';
import type { ChartSpec } from '@ifc-lite/charts';
import { useViewerStore } from '@/store';
import type { Lens } from '@/store/slices/lensSlice';
import type { ArtifactEditorTarget } from '@/store/slices/uiSlice';

type State = ReturnType<typeof useViewerStore.getState>;
function useEditorRequest<T>(
  kind: ArtifactEditorTarget['kind'],
  resolve: (state: State, target: ArtifactEditorTarget) => T | undefined,
  edit: (item: T | null) => void,
  editingId: string | undefined,
): { version: number; canSave: (id: string) => boolean } {
  const pending = useViewerStore(state => state.pendingArtifactEditor);
  const [version, setVersion] = useState(0);
  const [owner, setOwner] = useState<ArtifactEditorTarget | null>(null);
  const [handled, setHandled] = useState<ArtifactEditorTarget | null>(null);
  const ownerExists = useViewerStore(state => !owner || (Boolean(resolve(state, owner)) &&
    (owner.kind !== 'chart' || state.activeDashboardId === owner.dashboardId)));
  if (pending?.kind === kind && pending !== handled) {
    const item = resolve(useViewerStore.getState(), pending);
    setHandled(pending);
    setOwner(item ? pending : null);
    edit(item ?? null);
    setVersion(value => value + 1);
  } else if (pending?.kind !== kind && owner) {
    // A saved editor cannot become a new draft or carry its chart into another dashboard (#7167).
    if (editingId !== owner.id) setOwner(null);
    else if (!ownerExists) { setOwner(null); edit(null); }
  }
  useLayoutEffect(() => {
    const state = useViewerStore.getState();
    if (pending?.kind !== kind || pending !== handled || state.pendingArtifactEditor !== pending) return;
    if (pending.kind === 'chart' && resolve(state, pending)) state.setActiveDashboardId(pending.dashboardId);
    if (useViewerStore.getState().pendingArtifactEditor === pending) state.setPendingArtifactEditor(null);
  }, [pending, handled, kind, resolve]);
  const canSave = useCallback((id: string) => {
    if (!owner || owner.id !== id) return true;
    const state = useViewerStore.getState();
    return Boolean(resolve(state, owner)) && (owner.kind !== 'chart' || state.activeDashboardId === owner.dashboardId);
  }, [owner, resolve]);
  return { version, canSave };
}

const savedLens = (state: State, target: ArtifactEditorTarget): Lens | undefined =>
  target.kind === 'lens' ? state.savedLenses.find(lens => lens.id === target.id) : undefined;
const savedChart = (state: State, target: ArtifactEditorTarget): ChartSpec | undefined => {
  if (target.kind !== 'chart') return undefined;
  const dashboard = state.dashboards.find(item => item.id === target.dashboardId);
  const chart = dashboard?.charts.find(item => item.id === target.id);
  return chart;
};

export function useLensEditorRequest(edit: (lens: Lens | null) => void, editingId: string | undefined): { version: number; canSave: (id: string) => boolean } {
  return useEditorRequest('lens', savedLens, edit, editingId);
}
export function useChartEditorRequest(edit: (chart: ChartSpec | null) => void, editingId: string | undefined): { version: number; canSave: (id: string) => boolean } {
  return useEditorRequest('chart', savedChart, edit, editingId);
}
