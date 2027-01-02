/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The dashboard's datasets, one per chart source, each rebuilt only when
 * the store fields its adapter reads change: the federation for
 * `elements` (plus the basket for `basket` scope, plus every visibility
 * channel for `visible`), the clash run + reviews for `clash`, the BCF
 * project for `bcf`, the schedule + playback cursor for `schedule`, the
 * validation report for `ids`, the comparison for `compare`.
 */
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ChartDataset, ChartScope, ChartSource, ElementFieldBinding } from '@ifc-lite/charts';
import { useViewerStore } from '@/store';
import { useInstancedMembershipRevision } from '@/hooks/useSceneTriangleCounts';
import { instancedPassDrawn } from '@/lib/visibility/visible-bounds';
import { buildElementsDataset } from '@/lib/charts/datasets/elements';
import { buildClashDataset } from '@/lib/charts/datasets/clash';
import { buildBcfDataset } from '@/lib/charts/datasets/bcf';
import { buildScheduleDataset } from '@/lib/charts/datasets/schedule';
import { buildIdsDataset } from '@/lib/charts/datasets/ids';
import { buildCompareDataset } from '@/lib/charts/datasets/compare';

export type ChartDatasets = Record<ChartSource, ChartDataset>;

/** Module-level so a caller that passes no fields does not hand the memo a fresh `[]` every render. */
const NO_FIELDS: readonly ElementFieldBinding[] = [];

export function useChartDatasets(scope: ChartScope, elementFields: readonly ElementFieldBinding[] = NO_FIELDS): ChartDatasets {
  const models = useViewerStore((s) => s.models);
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const pinboardEntities = useViewerStore((s) => s.pinboardEntities);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const unitDisplayOverrides = useViewerStore((s) => s.unitDisplayOverrides);
  const visible = scope.kind === 'visible';
  // Along with the model and edit subscriptions, these cover the live inputs
  // of visibilityFingerprint for a visible scope.
  const visibility = useViewerStore(useShallow((s) => (visible
    ? {
        hidden: s.hiddenEntities,
        isolated: s.isolatedEntities,
        classFilter: s.classFilter,
        lensHidden: s.lensHiddenIds,
        storeys: s.selectedStoreys,
        types: s.typeVisibility,
        structuralViewMode: s.structuralViewMode,
        instancedDrawn: instancedPassDrawn(s),
        legacyStore: s.models.size === 0 ? s.ifcDataStore : null,
        legacyGeometry: s.models.size === 0 ? s.geometryResult : null,
        meshCount: s.geometryResult?.meshes.length ?? 0,
        activeBasketViewId: s.activeBasketViewId,
        owned: s.chartVisibilityOwned,
      }
    : null)));
  const instancedRevision = useInstancedMembershipRevision(visibility?.instancedDrawn ?? false);
  // Chart saves and report text edits recreate the bindings array. Its full
  // ordered JSON determines the columns, including units and value kinds.
  const elementFieldsKey = JSON.stringify(elementFields);
  const elements = useMemo(
    () => buildElementsDataset(scope, elementFields, { models, activeModelId, pinboardEntities, mutationViews, mutationVersion, unitDisplayOverrides }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- elementFieldsKey captures the bindings; the builder reads visibility from the store
    [scope, elementFieldsKey, models, activeModelId, pinboardEntities, visibility, instancedRevision, mutationViews, mutationVersion, unitDisplayOverrides],
  );

  const clashInputs = useViewerStore(useShallow((s) => ({ clashResult: s.clashResult, clashReviews: s.clashReviews, clashGroups: s.clashGroups, clashRunSeq: s.clashRunSeq, resolveGlobalIdInModel: s.resolveGlobalIdInModel })));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- element names come from the mutation views, which are edited in place
  const clash = useMemo(() => buildClashDataset({ ...clashInputs, models, mutationViews }), [clashInputs, models, mutationViews, mutationVersion]);

  const bcfProject = useViewerStore((s) => s.bcfProject);
  const bcf = useMemo(() => { void mutationVersion; return buildBcfDataset({ bcfProject, models, ifcDataStore, mutationViews }); }, [bcfProject, models, ifcDataStore, mutationViews, mutationVersion]);

  const scheduleInputs = useViewerStore(useShallow((s) => ({ scheduleData: s.scheduleData, scheduleSourceModelId: s.scheduleSourceModelId, playbackTime: s.playbackTime, animationEnabled: s.animationEnabled })));
  const schedule = useMemo(() => buildScheduleDataset({ ...scheduleInputs, activeModelId, models }), [scheduleInputs, activeModelId, models]);

  const idsValidationReport = useViewerStore((s) => s.idsValidationReport);
  const ids = useMemo(() => buildIdsDataset({ idsValidationReport, models, activeModelId }), [idsValidationReport, models, activeModelId]);

  const compareInputs = useViewerStore(useShallow((s) => ({ compareResult: s.compareResult, compareRunSeq: s.compareRunSeq })));
  const compare = useMemo(() => buildCompareDataset(compareInputs), [compareInputs]);

  return useMemo(() => ({ elements, clash, bcf, schedule, ids, compare }), [elements, clash, bcf, schedule, ids, compare]);
}
