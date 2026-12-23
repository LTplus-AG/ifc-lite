/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useMemo } from 'react';
import { useSceneTriangleCounts } from '@/hooks/useSceneTriangleCounts';
import { contentsTriangleCount } from '@/lib/container-triangle-counts';
import { modelTriangleCount, modelTrianglesReady } from '@/lib/model-triangle-counts';
import { useViewerStore, type EntityRef } from '@/store';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { InspectorRow } from './inspector-ui';

/** Unavailable geometry (null) is distinct from zero. */
function CountRow({ count, modelIds }: { count: number | null; modelIds: readonly string[] }) {
  const { t, locale } = useTranslation();
  const models = useViewerStore(state => state.models);
  // #14111: an unbounded stream never finishes geometry, so say why there is no count.
  const streaming = count === null && modelIds.some(id => models.get(id)?.isUnboundedStreaming === true);
  return <InspectorRow label={t('properties.modelMetadata.triangles')}
    value={count !== null ? formatLocaleNumber(locale, count)
      : streaming ? t('properties.modelMetadata.trianglesStreaming') : '—'} copy={false} />;
}

/** The triangles of the given entities with everything they contain (#14563):
 * a storey, building, site or assembly shows a total, any other object its own
 * pieces. No number shows until every model involved has finished loading. */
export function ContentsTriangleCountRow({ refs }: { refs: readonly EntityRef[] }) {
  const models = useViewerStore(state => state.models);
  const geometryResult = useViewerStore(state => state.geometryResult);
  const ifcDataStore = useViewerStore(state => state.ifcDataStore);
  const mutationViews = useViewerStore(state => state.mutationViews);
  const mutationVersion = useViewerStore(state => state.mutationVersion);
  const counts = useSceneTriangleCounts();
  const ready = refs.every(({ modelId }) => modelTrianglesReady({ models, geometryResult }, modelId, counts));
  const count = useMemo(
    () => ready && counts ? contentsTriangleCount({ models, ifcDataStore, mutationViews }, refs, counts) : null,
    // An edit can move elements between containers without replacing the views.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready, counts, models, ifcDataStore, mutationViews, mutationVersion, refs],
  );
  return <CountRow count={count} modelIds={refs.map(ref => ref.modelId)} />;
}

function ModelTriangleCountRow({ modelId }: { modelId: string }) {
  useViewerStore(state => state.models);
  useViewerStore(state => state.geometryResult);
  useViewerStore(state => state.mutationVersion);
  const counts = useSceneTriangleCounts();
  return <CountRow count={modelTriangleCount(useViewerStore.getState(), modelId, counts)} modelIds={[modelId]} />;
}

function ObjectTriangleCountRow({ modelId, globalId }: { modelId: string; globalId: number }) {
  const expressId = useViewerStore(state => state.resolveGlobalIdInModel(modelId, globalId)?.expressId ?? globalId);
  const refs = useMemo(() => [{ modelId, expressId }], [modelId, expressId]);
  return <ContentsTriangleCountRow refs={refs} />;
}

/** A whole model's total, or one object's with everything it contains. Both
 * count each instanced occurrence. */
export function TriangleCountRow({ modelId, globalId }: { modelId: string; globalId?: number }) {
  return globalId === undefined ? <ModelTriangleCountRow modelId={modelId} />
    : <ObjectTriangleCountRow modelId={modelId} globalId={globalId} />;
}
