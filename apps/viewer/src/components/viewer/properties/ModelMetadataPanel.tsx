/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Model metadata panel - displays file info, schema version, entity counts,
 * coordinate system info, and project information.
 */

import { isFeatureEnabled } from '@/lib/features';
import { useMemo, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { FileBox, BookMarked, ChevronRight, MapPin } from 'lucide-react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { PropertySetCard } from './PropertySetCard';
import { GeoreferencingPanel } from './GeoreferencingPanel';
import type { PropertySet } from './encodingUtils';
import type { FederatedModel } from '@/store/types';
import { extractGeoreferencingOnDemand, extractProjectUnits, ProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { getIfcLengthUnitScale } from '@/lib/geo/effective-georef';
import { computeModelStats, streamingModelStats } from './modelMetadataStats';
import { effectiveEntityCount, effectiveMaxExpressId } from '@/lib/effective-entity-count';
import { sharedEffectivePhysicalEntityIds } from '@/lib/physical-objects';
import { useTranslation } from '@/i18n';
import { ACTION_NAME_KEYS } from '@/lib/commands/action-names';
import { formatLocaleDate, formatLocaleNumber } from '@/i18n/intlFormat';
import { InspectorHeading, InspectorRow } from './inspector-ui';
import { EXPRESS_DESCRIPTION_ATTRIBUTE, EXPRESS_GLOBAL_ID_ATTRIBUTE, EXPRESS_NAME_ATTRIBUTE } from './express-labels';
import { LandXmlModelSourceNavigation } from './LandXmlModelSourceNavigation';
import { FederationAssumptionsNotice } from './FederationAssumptionsNotice';
import { UnshownObjectsNotice } from './UnshownObjectsNotice';
import { TerrainImageryCard } from './TerrainImageryCard';
import { SiteContextCard } from './SiteContextCard';
import { classificationDetails } from './effective-classification-systems';
import { normalizeMutationModelId } from '@/sdk/adapters/model-compat';
import { useStreamingThrottled } from '@/hooks/useStreamingThrottled';
import { useLoadWindowHold } from '@/hooks/loadWindow';
import { isModelStreaming } from '@/lib/streaming-refresh';
import { TriangleCountRow } from './TriangleCountRow';
import { GaussianCaptureMetadataPanel } from './GaussianCaptureMetadataPanel';
import { modelKindLabelKey, modelSource, modelSourceTag } from '@/lib/model-source-format';

/** Model metadata. A Gaussian capture is a different component type, so
 * switching between it and an IFC model remounts rather than reorders hooks. */
export function ModelMetadataPanel({ model }: { model: FederatedModel }) {
  return model.gaussianSplat
    ? <GaussianCaptureMetadataPanel model={model} capture={model.gaussianSplat} />
    : <IfcModelMetadataPanel model={model} />;
}

/** Shown while this model's load settles; a number is never shown before it is final. */
const STAT_PENDING = '—';

/** IFC (and source-model) metadata: file info, schema version, entity counts, etc. */
function IfcModelMetadataPanel({ model }: { model: FederatedModel }) {
  const { t, locale, revision } = useTranslation();
  const location = useRef<HTMLDivElement>(null);
  const dataStore = model.ifcDataStore;
  const snapshot = useViewerStore((s) => s.siteContextModels.get(model.id)?.snapshot);
  const selectedLandXmlSource = useViewerStore((state) => state.selectedLandXmlSource);
  const setSelectedLandXmlSource = useViewerStore((state) => state.setSelectedLandXmlSource);
  // Display-unit converter overrides (issue #1573 proposal 2).
  const unitDisplayOverrides = useViewerStore((s) => s.unitDisplayOverrides);
  const fromGlobalId = useViewerStore((s) => s.fromGlobalId);
  // This model's whole-model statistics wait while it loads (loadWindow.ts):
  // computed then, they ran in the drain and finalize that end the load. A
  // model that had settled keeps its statistics while another model loads.
  const statsHeld = useLoadWindowHold().isHeld(model.id);
  const mutationView = useViewerStore((s) => s.getMutationView?.(normalizeMutationModelId(s, model.id)));
  const mutationVersion = useViewerStore((s) => s.mutationVersion);

  // Format file size
  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${formatLocaleNumber(locale, bytes)} B`;
    if (bytes < 1024 * 1024) return `${formatLocaleNumber(locale, bytes / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
    return `${formatLocaleNumber(locale, bytes / (1024 * 1024), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MB`;
  };

  // Format date
  const formatDate = (timestamp: number): string => {
    return formatLocaleDate(locale, new Date(timestamp), { dateStyle: 'short', timeStyle: 'medium' });
  };

  // A streamed model gets its tree when the scan ends, on the same data store.
  const spatialHierarchy = dataStore?.spatialHierarchy;
  // Get IfcProject data if available
  const projectData = useMemo(() => {
    if (!dataStore || !spatialHierarchy?.project) return null;
    const project = spatialHierarchy.project;
    const projectId = project.expressId;

    // Get project entity attributes
    const name = dataStore.entities.getName(projectId);
    const globalId = dataStore.entities.getGlobalId(projectId);
    const description = dataStore.entities.getDescription(projectId);

    // Get project properties (through mutation view or on-demand accessor, #15360)
    const properties: PropertySet[] = [];
    const psets = mutationView && mutationVersion >= 0
      ? mutationView.getForEntity(projectId)
      : (typeof dataStore.getProperties === 'function'
        ? dataStore.getProperties(projectId)
        : dataStore.properties?.getForEntity(projectId) ?? []);
    for (const pset of psets) {
      properties.push({
        name: pset.name,
        properties: pset.properties.map(p => ({ name: p.name, value: p.value })),
      });
    }

    return { name, globalId, description, properties };
  }, [dataStore, spatialHierarchy, mutationView, mutationVersion]);

  // Membership changes with source/overlay edits, not with each streamed
  // geometry batch. Keep it stable while the shaped count catches up.
  const physicalIds = useMemo(
    () => !statsHeld && dataStore?.spatialHierarchy ? sharedEffectivePhysicalEntityIds(dataStore, mutationView, mutationVersion) : new Set<number>(),
    [dataStore, statsHeld, mutationView, mutationVersion],
  );

  // Count storeys and elements — see `modelMetadataStats.ts` for what
  // "Elements with Geometry" means and why raw `byStorey` membership isn't it.
  // The count walks every mesh, so while this model's geometry streams it
  // follows the held geometry rather than every publish (#6411). Only this
  // model's own streaming geometry is held: another model, or this one
  // finishing, passes at once.
  const statsGeometry = useStreamingThrottled(
    { modelId: model.id, geometry: model.geometryResult, streaming: isModelStreaming(model) },
    (held, next) => held.modelId === next.modelId && held.streaming && next.streaming,
  ).geometry;
  // A streamed model's numbers come from its index, which lands on the same
  // data store: read them on every render, never through a memo.
  const streaming = model.isUnboundedStreaming === true;
  const indexed = streaming ? streamingModelStats(dataStore) : null;
  // After a failed scan no index follows, so nothing is pending any more.
  const notIndexed = model.loadState === 'error' ? t('properties.modelMetadata.notAvailable') : STAT_PENDING;
  const stats = useMemo(
    () => statsHeld || streaming ? null : computeModelStats(dataStore, statsGeometry, {
      mutationView,
      physicalIds,
      // A completed cache hit may validly contain no geometry result. That is
      // a known-empty model, unlike the same null while streaming.
      geometryReady:
        statsGeometry != null ||
        model.loadState === 'complete' ||
        model.geometryLoadState === 'complete',
      toLocalId: (globalId) => {
        if (model.id === 'legacy' || model.id === 'default' || model.id === '__legacy__') {
          return globalId;
        }
        const ref = fromGlobalId(globalId);
        return ref?.modelId === model.id ? ref.expressId : undefined;
      },
    }),
    [dataStore, statsHeld, streaming, fromGlobalId, model.geometryLoadState, statsGeometry, model.id, model.loadState, mutationView, physicalIds],
  );

  // The statistics describe the model as edited; the file rows above them stay
  // the file's, and say so once the two can differ (#9026).
  // The mutation view is mutable; its revision invalidates the cached result.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const entityCount = useMemo(() => effectiveEntityCount(dataStore, mutationView), [dataStore, mutationView, mutationVersion]);
  // The mutation view is mutable; its revision invalidates the cached result.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const maxExpressId = useMemo(() => effectiveMaxExpressId(model.maxExpressId, mutationView), [model.maxExpressId, mutationView, mutationVersion]);

  // Georeferencing is model data placed by the Placement feature; a host can switch either off (`lib/features`).
  const georefEditable = isFeatureEnabled('edit.placement') && isFeatureEnabled('edit.model');
  // Extract georeferencing info
  const georef = useMemo(() => {
    if (!dataStore) return null;
    const info = extractGeoreferencingOnDemand(dataStore as IfcDataStore);
    return info?.hasGeoreference ? info : null;
  // The parser can update georeferencing on the existing data store.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataStore, dataStore?.georeferencing]);

  // Extract length unit scale
  const unitInfo = useMemo(() => {
    if (!dataStore) return null;
    if (dataStore.lengthUnitScale === undefined && (!dataStore.source?.length || !dataStore.entityIndex)) return null;
    const scale = getIfcLengthUnitScale(dataStore);
    let unitName = t('properties.modelMetadata.unit.meters');
    if (Math.abs(scale - 0.001) < 0.0001) unitName = t('properties.modelMetadata.unit.millimeters');
    else if (Math.abs(scale - 0.01) < 0.001) unitName = t('properties.modelMetadata.unit.centimeters');
    else if (Math.abs(scale - 0.0254) < 0.001) unitName = t('properties.modelMetadata.unit.inches');
    else if (Math.abs(scale - 0.3048) < 0.01) unitName = t('properties.modelMetadata.unit.feet');
    return { scale, unitName };
  // Unit edits and reparsing update the existing store without replacing it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataStore, dataStore?.lengthUnitScale, t, revision]);

  // The file's declared units, for rendering unit suffixes on project
  // property values (issue #1573).
  const projectUnits = useMemo(() => {
    if (!dataStore?.source?.length || !dataStore?.entityIndex) return ProjectUnits.empty();
    return extractProjectUnits(dataStore.source, dataStore.entityIndex);
  }, [dataStore]);

  // Classification systems in this model's current edit session. `unresolved`
  // preserves the server-parsed no-source signal for names we cannot read.
  const classificationSystems = useMemo(() => {
    if (!dataStore) return { systems: [], unresolved: false };
    return classificationDetails(dataStore as IfcDataStore, mutationView);
  // The mutation view is mutable; its revision invalidates classifications.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataStore, mutationView, mutationVersion]);
  const landXmlStats = useMemo(() => {
    const surfaces = model.landXmlDocument?.surfaces ?? [];
    return {
      surfaces: surfaces.length,
      points: surfaces.reduce((total, surface) => total + surface.points.length + surface.sourceDataPoints.length, 0),
      overlays: surfaces.reduce(
        (total, surface) => total + surface.boundaries.length + surface.breaklines.length + surface.contours.length,
        0,
      ),
    };
  }, [model.landXmlDocument]);

  // Every load registers the placeholder schema IFC4: name the model by what it was read from.
  const source = modelSource(model);
  const sourceTag = modelSourceTag(model);
  const ifc = source.kind !== 'source'; // a loading model shows the IFC rows as pending, as before

  return (
    <div className="h-full flex flex-col bg-background">
      {/* Header: the model's name in real case, its kind and schema quietly below */}
      <div className="border-b border-border px-3 py-2.5">
        <h2 className="line-clamp-2 break-words text-row font-semibold text-foreground" title={model.name}>
          {model.name}
        </h2>
        {/* In a narrow panel the button takes its own line, and a label wider than that line wraps. */}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-2xs text-muted-foreground">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileBox className="h-3 w-3 shrink-0" />
            <span className="truncate">{t(modelKindLabelKey(source))}</span>
            {sourceTag && <>
              <span aria-hidden="true">·</span>
              <span className="shrink-0 font-mono">{sourceTag}</span>
            </>}
          </div>
          {ifc && dataStore && !snapshot && (
            <Button type="button" size="segment" variant="outline" className="ml-auto min-h-6 max-w-full gap-1 whitespace-normal px-1.5 text-left text-xs" onClick={() => {
              location.current?.scrollIntoView({ block: 'start' });
              location.current?.focus({ preventScroll: true });
            }}>
              <MapPin aria-hidden="true" />
              {t('properties.georef.locationContext')}
            </Button>
          )}
        </div>
      </div>

      {/* Above the scroll area, so that it stays in sight. */}
      <UnshownObjectsNotice model={model} />

      {/* `min-h-0` is required: without it `flex-1` falls back to
          min-height:auto and the ScrollArea grows past the panel's
          height instead of constraining the inner viewport, so the map
          (and any tall content underneath) overflowed past the right
          panel's clip box. */}
      <ScrollArea className="flex-1 min-h-0">
        <FederationAssumptionsNotice model={model} />
        {/* File Information. The length unit is an ordinary row: amber is
            reserved for real warnings (#8802). */}
        <section className="border-b border-border pb-1">
          <InspectorHeading>{t('properties.modelMetadata.fileInformationHeading')}</InspectorHeading>
          <InspectorRow label={t(mutationView?.hasPendingChanges() ? 'properties.modelMetadata.fileSizeAsLoaded' : 'properties.modelMetadata.fileSize')} value={model.processedModel && model.fileSize === 0 ? t('properties.modelMetadata.notAvailable') : formatFileSize(model.fileSize)} copy={false} />
          <InspectorRow label={t('properties.modelMetadata.loadedAt')} value={formatDate(model.loadedAt)} mono copy={false} />
          {dataStore && dataStore.parseTime != null && (
            <InspectorRow label={t('properties.modelMetadata.parseTime')} value={t('properties.modelMetadata.parseTimeValue', { ms: formatLocaleNumber(locale, dataStore.parseTime, { maximumFractionDigits: 0 }) })} copy={false} />
          )}
          {unitInfo && (
            <InspectorRow
              label={t('properties.modelMetadata.lengthUnitHeading')}
              value={t('properties.modelMetadata.lengthUnitValue', { unitName: unitInfo.unitName, scale: formatLocaleNumber(locale, unitInfo.scale, { maximumFractionDigits: 6 }) })}
              mono={false}
              copy={false}
            />
          )}
        </section>

        {/* IfcProject Data — placed near the top so the model's name,
            description, and project-level psets are the first thing users
            see after file info. Previously the section was at the bottom
            of the panel (below the map), which buried critical project
            identity below scrollable georeferencing content. */}
        {projectData && (
          <section className="border-b border-border">
            <InspectorHeading>{t('properties.modelMetadata.projectInformationHeading')}</InspectorHeading>
            <div className="pb-1">
              {projectData.name && <InspectorRow label={EXPRESS_NAME_ATTRIBUTE} value={projectData.name} />}
              {projectData.description && <InspectorRow label={EXPRESS_DESCRIPTION_ATTRIBUTE} value={projectData.description} />}
              {projectData.globalId && <InspectorRow label={EXPRESS_GLOBAL_ID_ATTRIBUTE} value={projectData.globalId} mono copyLabel={t(ACTION_NAME_KEYS.copyGlobalId)} />}
            </div>

            {/* Project Properties */}
            {projectData.properties.length > 0 && (
              <div className="border-t border-border">
                {projectData.properties.map((pset, index) => (
                  // Pset names are not unique per entity (two IfcPropertySet
                  // entities may legitimately share a Name); index disambiguates.
                  <PropertySetCard key={`${pset.name}-${index}`} pset={pset} projectUnits={projectUnits} unitDisplayOverrides={unitDisplayOverrides} />
                ))}
              </div>
            )}
          </section>
        )}

        {/* IFC entity statistics or truthful source-record counts. A non-IFC
            source (GLB, .3dm, point cloud) has no storeys or express ids, and its
            store's entities and spatial tree are synthetic, so only its triangles are counted. */}
        <section className="border-b border-border pb-1">
          <InspectorHeading>{ifc ? t('properties.modelMetadata.statisticsHeading') : t('properties.modelMetadata.sourceStatisticsHeading')}</InspectorHeading>
          {model.sourceSchema ? <>
            <InspectorRow label={t('properties.modelMetadata.sourceSurfaces')} value={formatLocaleNumber(locale, landXmlStats.surfaces)} copy={false} />
            <InspectorRow label={t('properties.modelMetadata.sourcePoints')} value={formatLocaleNumber(locale, landXmlStats.points)} copy={false} />
            <InspectorRow label={t('properties.modelMetadata.sourceOverlays')} value={formatLocaleNumber(locale, landXmlStats.overlays)} copy={false} />
          </> : streaming ? <>
            <InspectorRow label={t('properties.modelMetadata.totalEntities')} value={indexed ? formatLocaleNumber(locale, indexed.entities) : notIndexed} copy={false} />
            <InspectorRow label={t('properties.modelMetadata.buildingStoreys')} value={!indexed ? notIndexed
              : indexed.storeys === undefined ? t('properties.modelMetadata.notAvailable') : formatLocaleNumber(locale, indexed.storeys)} copy={false} />
            <InspectorRow label={t('properties.modelMetadata.elementsWithGeometry')} value={t('properties.modelMetadata.trianglesStreaming')} copy={false} />
          </> : ifc && <>
              <InspectorRow
                label={t('properties.modelMetadata.totalEntities')}
                value={entityCount != null ? formatLocaleNumber(locale, entityCount) : t('properties.modelMetadata.notAvailable')}
                copy={false}
              />
              <InspectorRow label={t('properties.modelMetadata.buildingStoreys')} value={stats ? formatLocaleNumber(locale, stats.storeys) : STAT_PENDING} copy={false} />
              <InspectorRow label={t('properties.modelMetadata.elementsWithGeometry')} value={stats ? formatLocaleNumber(locale, stats.elementsWithGeometry) : STAT_PENDING} copy={false} />
          </>}
          <TriangleCountRow modelId={model.id} />
          {ifc && <InspectorRow label={t('properties.modelMetadata.maxExpressId')} value={!streaming ? formatLocaleNumber(locale, maxExpressId)
            : indexed ? formatLocaleNumber(locale, indexed.maxExpressId) : notIndexed} copy={false} />}
        </section>

        {model.sourceSchema && model.landXmlDocument && <TerrainImageryCard model={model} />}
        <SiteContextCard model={model} />

        {model.sourceSchema && model.landXmlDocument && <LandXmlModelSourceNavigation
          modelId={model.id}
          document={model.landXmlDocument}
          selected={selectedLandXmlSource}
          onSelect={setSelectedLandXmlSource}
        />}

        {/* Classification Systems — lists every system found in this
            model (not just one), matching the request that a model can
            carry several (Uniclass, OmniClass, a national system, ...). */}
        {ifc && <section className="border-b border-border pb-1">
          <InspectorHeading>{t('properties.modelMetadata.classificationSystemsHeading')}</InspectorHeading>
          {classificationSystems.unresolved && (
            <p className="flex min-h-7 items-center gap-2 px-3 text-xs text-muted-foreground">
              <BookMarked className="h-3.5 w-3.5 shrink-0" />
              {t('properties.modelMetadata.classificationUnresolved')}
            </p>
          )}
          {!classificationSystems.unresolved && classificationSystems.systems.length === 0 && (
            <p className="flex min-h-7 items-center gap-2 px-3 text-xs text-muted-foreground">
              <BookMarked className="h-3.5 w-3.5 shrink-0" />
              {t(streaming ? 'properties.modelMetadata.trianglesStreaming' : 'properties.modelMetadata.noClassificationSystems')}
            </p>
          )}
          {classificationSystems.systems.map(({ id, name, fields }) => {
            const title = (
              <>
                <BookMarked className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 break-words">{name}</span>
              </>
            );
            const row = 'flex min-h-7 items-center gap-2 px-3 py-1 text-xs text-foreground';
            return fields.length === 0 ? <p key={id} className={row}>{title}</p> : (
              <details key={model.id + '/' + id} className="group/system">
                <summary className={row + ' cursor-pointer list-none hover:bg-muted focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden'}>
                  {title}
                  <ChevronRight aria-hidden="true" className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground group-open/system:rotate-90" />
                </summary>
                {fields.map(([label, value]) => (
                  <InspectorRow key={label} label={label} value={value} valueClassName="whitespace-pre-wrap [overflow-wrap:anywhere] py-1" />
                ))}
              </details>
            );
          })}
        </section>}

        {/* Georeferencing — kept at the bottom because it embeds a
            tall location map; placing it earlier would push the
            statistics + project metadata below the fold. */}
        {!snapshot && <div ref={location} tabIndex={-1}><GeoreferencingPanel georef={georef} modelId={model.id} enableEditing={georefEditable} schemaVersion={model.schemaVersion} coordinateInfo={model.geometryResult?.coordinateInfo} geometryResult={model.geometryResult} lengthUnitScale={unitInfo?.scale} storeyElevations={dataStore?.spatialHierarchy?.storeyElevations} /></div>}
      </ScrollArea>
    </div>
  );
}
