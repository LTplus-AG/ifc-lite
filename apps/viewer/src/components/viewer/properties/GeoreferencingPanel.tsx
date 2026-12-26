/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Georeferencing panel - displays and allows editing of IfcProjectedCRS
 * and IfcMapConversion entities with field-specific editing assistance.
 *
 * Rows (`./georef-rows`, #5812), `TerrainHeightButton`, the georef-check diagnosis, the IfcSite location rows
 * (`./georef-diagnosis-gate`, #10608, #10659), and the collapsible CRS/conversion sections (`./georef-sections`)
 * live in their own modules so this file stays within the 400-line budget.
 */

import { PlainButton } from '@/components/ui/plain-button';
import { newMutationBatchId } from '@/store/slices/mutation-batch-tags';
import { useState, useCallback, useMemo } from 'react';
import { Globe, Search } from 'lucide-react';
import { TEXT_LINK_CLASS } from '@/components/ui/text-link';
import { computeAngleToGridNorth, type GeoreferenceInfo, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { posthog } from '@/lib/analytics';
import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import { EpsgLookupDialog, type EpsgResult } from './EpsgLookupDialog';
import { FederationAlignmentControls } from './FederationAlignmentControls';
import { PrecisionGridBadge } from './PrecisionGridBadge';
import { LocationMap, type PickedPosition } from './location-map-gate';
import { computeOrthogonalHeightForBaseAltitude } from '@/lib/geo/cesium-placement';
import {
  detectScaleUnitMismatch,
  foreignPositionFields,
  mergeMapConversion,
  mapUnitDisplaySuffix,
  mergeProjectedCRS,
  resolveEpsetMapUnitScale,
  supportsStandardGeoreferencing,
} from '@/lib/geo/effective-georef';
import { detectDoubleGeoreference } from '@/lib/geo/double-georeference';
import { reloadModelsForAlignment } from './georef-realign';
import { useIfc } from '@/hooks/useIfc';
import { resolveInstancedExportGate } from '@/utils/instancedExport';
import { useTranslation } from '@/i18n';
import { GeorefReadOnlyNotices, isReadOnlyCoordinateOperation } from './georef-notices';
import { WorldViewSettings } from './world-view-settings';
import { SiteContextSection } from '../site-context/SiteContextSection';
import { FloodCheckSection } from '../site-context/FloodCheckSection';
import { CrsAssumedBadge } from './crs-assumed-badge';
import { VisualPlacement } from './VisualPlacement';
import { beginGeorefEdit, declareVerticalDatum, epsgFields, isVerticalDatumTarget, saveGeorefField } from './georef-authoring';
import { GeorefEmptyState } from './georef-empty-state';
import { GeorefCompleteRow } from './georef-complete-row';
import { GeorefDiagnosis, GeorefSiteLocation } from './georef-diagnosis-gate';
import {
  DoubleGeorefNotice,
  GeorefReloadBanner,
  MapConversionSection,
  ProjectedCrsSection,
} from './georef-sections';

// ── Main Panel ─────────────────────────────────────────────────────────

export interface GeoreferencingPanelProps {
  georef: GeoreferenceInfo | null;
  modelId?: string;
  enableEditing?: boolean;
  schemaVersion?: string;
  /** CoordinateInfo from the model's geometry (for map position calculation) */
  coordinateInfo?: CoordinateInfo;
  /** GeometryResult for KMZ export */
  geometryResult?: GeometryResult | null;
  /** IFC project length unit → metres (e.g. 0.001 for mm models). Default 1. */
  lengthUnitScale?: number;
  /** IfcBuildingStorey elevations (express id → metres, viewer-Y aligned).
   *  Used to anchor the model's ground floor to terrain. */
  storeyElevations?: Map<number, number>;
  /** False where site context and the runoff check have their own tab. */
  showSurroundings?: boolean;
}

export function GeoreferencingPanel({ georef, modelId, enableEditing, schemaVersion, coordinateInfo, geometryResult, lengthUnitScale, storeyElevations, showSurroundings = true }: GeoreferencingPanelProps) {
  const { t, locale } = useTranslation();
  const georefMutations = useViewerStore(s => s.georefMutations);
  const setGeorefField = useViewerStore(s => s.setGeorefField);
  const setGeorefFields = useViewerStore(s => s.setGeorefFields);
  const cesiumEnabled = useViewerStore(s => s.cesiumEnabled);
  const cesiumSourceModelId = useViewerStore(s => s.cesiumSourceModelId);
  const heightsAreEllipsoidal = useViewerStore(s => !!modelId && s.cesiumEllipsoidalModelIds.has(modelId));
  const models = useViewerStore(s => s.models);
  const siteContextModels = useViewerStore(s => s.siteContextModels);
  const loading = useViewerStore(s => s.loading);
  const { addModel } = useIfc();
  // This model's global-id bracket, scoping `LocationMap`'s KMZ export
  // (`withInstancedMeshes`) to just its own GPU-instanced occurrences — without
  // it, a federation of more than one loaded model leaks every OTHER model's
  // instanced geometry into this model's export (PR #2878 review). See
  // `resolveInstancedExportGate`'s doc for why `canExportKmz` must withhold
  // the export, rather than fall through to `instancedModelRange: null`
  // (no filter), when this panel's model id didn't resolve and more than
  // one model is loaded.
  const { instancedModelRange, canExport: canExportKmz } = useMemo(
    () => resolveInstancedExportGate(modelId, models),
    [modelId, models],
  );
  // Only show terrain actions when this panel's model is the one backing the Cesium overlay
  const isActiveCesiumModel = !!modelId && modelId === cesiumSourceModelId;
  const [crsOpen, setCrsOpen] = useState(false);
  const [conversionOpen, setConversionOpen] = useState(false);
  const [showReloadPrompt, setShowReloadPrompt] = useState(false);

  useViewerStore(s => s.mutationVersion);

  const mutations = modelId ? georefMutations?.get(modelId) : undefined;
  const canUseStandardGeoreferencing = supportsStandardGeoreferencing(schemaVersion, georef);

  const mergedCRS = useMemo((): ProjectedCRS | undefined => {
    const merged = mergeProjectedCRS(georef?.projectedCRS, mutations?.projectedCRS, lengthUnitScale ?? 1);
    if (!merged) return merged;
    // `mergeProjectedCRS` alone doesn't know the georeference's `source`, so an
    // IFC2x3 `ePSet_MapConversion` file with no explicit ePset MapUnit leaves
    // `mapUnitScale` undefined here -- which `resolveMapUnitToMetreScale` then
    // reads as "treat offsets as metres" instead of the buildingSMART
    // convention (project length unit). Every other consumer routes through
    // `getEffectiveGeoreference`, which applies this same correction; this
    // panel built its own `georef` via `extractGeoreferencingOnDemand` and
    // never did, so `detectDoubleGeoreference` below was scaling a millimetre
    // project's eastings/northings by 1 instead of 0.001 -- 1000x off.
    return {
      ...merged,
      mapUnitScale: resolveEpsetMapUnitScale(georef?.source, merged.mapUnitScale, lengthUnitScale ?? 1),
    };
  }, [georef?.projectedCRS, georef?.source, mutations?.projectedCRS, lengthUnitScale]);

  const mergedConversion = useMemo((): MapConversion | undefined => {
    return mergeMapConversion(
      georef?.mapConversion,
      mutations?.mapConversion,
      mutations?.explicitMapConversion,
      mutations?.implicitMapConversion,
      foreignPositionFields(georef, mergedCRS),
    );
  }, [georef, mergedCRS, mutations?.mapConversion, mutations?.explicitMapConversion, mutations?.implicitMapConversion]);

  const angleToGridNorth = useMemo(() => {
    return computeAngleToGridNorth(mergedConversion?.xAxisAbscissa, mergedConversion?.xAxisOrdinate);
  }, [mergedConversion]);

  const scaleMismatch = useMemo(() => {
    if (!mergedConversion) return null;
    return detectScaleUnitMismatch(mergedConversion, mergedCRS?.mapUnitScale, lengthUnitScale);
  }, [mergedConversion, mergedCRS?.mapUnitScale, lengthUnitScale]);

  // Geometry already at absolute map coordinates AND a MapConversion repeating
  // the same offset (#2526). `effectiveMapConversionForGeometry` has ALREADY
  // neutralised the duplicate for every geometry consumer by the time this
  // runs — this is the note that says so, and it fires on exactly the same
  // predicate, so the panel can never disagree with the model on screen.
  const doubleGeoref = useMemo(() => {
    return detectDoubleGeoreference(
      mergedConversion,
      mergedCRS,
      coordinateInfo,
      lengthUnitScale ?? 1,
    );
  }, [mergedConversion, mergedCRS, coordinateInfo, lengthUnitScale]);

  const mapUnitSuffix = mapUnitDisplaySuffix(mergedCRS?.mapUnit);

  /**
   * Given a target world altitude (metres) for the model's ground floor
   * (the storey nearest elevation 0, falling back to bounds.min.y when
   * no storeys are present), return the IfcMapConversion.OrthogonalHeight
   * value (in map units, rounded to 0.01) that puts the ground floor there,
   * inverting the Cesium read path (RTC offset, Scale x FactorZ) so the
   * "Set OrthogonalHeight to the ground height" button lands where
   * the model is drawn.
   */
  const oHeightForBaseAltitude = useCallback((targetBaseAltitude: number): number => {
    return computeOrthogonalHeightForBaseAltitude({
      coordinateInfo,
      projectedCRS: mergedCRS,
      mapConversion: mergedConversion,
      lengthUnitScale: lengthUnitScale ?? 1,
      storeyElevations,
      targetBaseAltitude,
    });
  }, [coordinateInfo, mergedCRS, mergedConversion, lengthUnitScale, storeyElevations]);

  const isMutated = useCallback((entity: 'projectedCRS' | 'mapConversion', field: string): boolean => {
    if (!mutations) return false;
    const entityMuts = mutations[entity];
    if (!entityMuts) return false;
    return field in entityMuts;
  }, [mutations]);

  const requestAlignmentReload = useCallback(() => {
    if (models.size > 1) {
      setShowReloadPrompt(true);
    }
  }, [models.size]);

  const reloadForAlignment = useCallback(async () => {
    if (await reloadModelsForAlignment(addModel, { t, locale })) setShowReloadPrompt(false);
  }, [addModel, locale, t]);

  const handleSave = useCallback((entity: 'projectedCRS' | 'mapConversion', field: string, value: string | number) => {
    if (!modelId || !setGeorefField) return;
    const oldValue = entity === 'projectedCRS'
      ? mergedCRS?.[field as keyof ProjectedCRS]
      : mergedConversion?.[field as keyof MapConversion];
    if (!saveGeorefField(modelId, t, entity, field, value, oldValue as string | number | undefined)) return;
    posthog.capture('georeference_set', { method: 'crs_field', entity, field });
    requestAlignmentReload();
  }, [t, modelId, setGeorefField, mergedCRS, mergedConversion, requestAlignmentReload]);

  // Handle angle edit: compute and set both XAxisAbscissa and XAxisOrdinate
  const handleAngleChange = useCallback((abscissa: number, ordinate: number) => {
    if (!modelId || !setGeorefFields || !beginGeorefEdit(modelId, t)) return;
    setGeorefFields(modelId, 'mapConversion', [
      { field: 'xAxisAbscissa', value: abscissa, oldValue: mergedConversion?.xAxisAbscissa },
      { field: 'xAxisOrdinate', value: ordinate, oldValue: mergedConversion?.xAxisOrdinate },
    ]);
    posthog.capture('georeference_set', { method: 'true_north' });
    requestAlignmentReload();
  }, [t, modelId, setGeorefFields, mergedConversion, requestAlignmentReload]);

  // Handle position picked from the map (reverse-projected easting/northing + optional terrain height)
  const handleApplyPosition = useCallback((position: PickedPosition) => {
    if (!modelId || !setGeorefFields || !beginGeorefEdit(modelId, t)) return;
    const fields: Array<{ field: string; value: number; oldValue?: number }> = [
      { field: 'eastings', value: position.easting, oldValue: mergedConversion?.eastings },
      { field: 'northings', value: position.northing, oldValue: mergedConversion?.northings },
    ];
    if (position.terrainHeight !== null) {
      // position.terrainHeight is the world altitude where the user wants the
      // base of the model — translate to OrthogonalHeight using the same
      // bounds/shift accounting as the auto-clamp path.
      fields.push({
        field: 'orthogonalHeight',
        value: oHeightForBaseAltitude(position.terrainHeight),
        oldValue: mergedConversion?.orthogonalHeight,
      });
    }
    setGeorefFields(modelId, 'mapConversion', fields);
    posthog.capture('georeference_set', {
      method: 'map_pick',
      has_terrain_height: position.terrainHeight !== null,
    });
    setConversionOpen(true);
    requestAlignmentReload();
  }, [t, modelId, setGeorefFields, mergedConversion, requestAlignmentReload, oHeightForBaseAltitude]);

  const initializeMapConversionDefaults = useCallback((batch?: string) => {
    if (!modelId || !setGeorefFields || !beginGeorefEdit(modelId, t)) return;
    setGeorefFields(modelId, 'mapConversion', [
      { field: 'eastings', value: mergedConversion?.eastings ?? 0, oldValue: mergedConversion?.eastings },
      { field: 'northings', value: mergedConversion?.northings ?? 0, oldValue: mergedConversion?.northings },
      { field: 'orthogonalHeight', value: mergedConversion?.orthogonalHeight ?? 0, oldValue: mergedConversion?.orthogonalHeight },
      { field: 'xAxisAbscissa', value: mergedConversion?.xAxisAbscissa ?? 1, oldValue: mergedConversion?.xAxisAbscissa },
      { field: 'xAxisOrdinate', value: mergedConversion?.xAxisOrdinate ?? 0, oldValue: mergedConversion?.xAxisOrdinate },
      { field: 'scale', value: mergedConversion?.scale ?? 1, oldValue: mergedConversion?.scale },
    ], batch);
    setConversionOpen(true);
    requestAlignmentReload();
  }, [t, modelId, setGeorefFields, mergedConversion, requestAlignmentReload]);

  const handleEpsgSelect = useCallback((result: EpsgResult) => {
    if (!modelId || !setGeorefFields || !beginGeorefEdit(modelId, t)) return;
    const fieldUpdates = epsgFields(result, mergedCRS);
    // The CRS and its default conversion are one undo step: undoing only the conversion would leave a CRS with no position.
    const batch = newMutationBatchId();
    setGeorefFields(modelId, 'projectedCRS', fieldUpdates, batch);
    if (!mergedConversion && !mutations?.mapConversion) {
      initializeMapConversionDefaults(batch);
    }
    setCrsOpen(true);
    requestAlignmentReload();
  }, [t, modelId, setGeorefFields, mergedCRS, mergedConversion, mutations, initializeMapConversionDefaults, requestAlignmentReload]);

  const hasData = mergedCRS || mergedConversion;
  const editable = enableEditing && !!modelId && canUseStandardGeoreferencing && !isReadOnlyCoordinateOperation(georef);
  const canConfirmVerticalDatum = !!mergedCRS && editable && !!modelId && isVerticalDatumTarget(modelId, siteContextModels);
  const handleConfirmVerticalDatum = canConfirmVerticalDatum
    ? (verticalCrs: string) => { declareVerticalDatum(modelId, t, verticalCrs, mergedCRS.verticalDatum); }
    : undefined;

  // No georeferencing: the add row (or why it cannot be added) and the sections that need it (#10603).
  if (!hasData && !georef?.hasGeoreference) {
    return <GeorefEmptyState key={modelId} storeyElevations={storeyElevations} coordinateInfo={coordinateInfo} lengthUnitScale={lengthUnitScale} onPlaced={requestAlignmentReload} georef={georef} modelId={modelId} editable={editable === true} schemaNotice={!canUseStandardGeoreferencing} showSurroundings={showSurroundings} />;
  }

  return (
    <div>
      {showReloadPrompt && (
        <GeorefReloadBanner
          loading={loading}
          onReload={reloadForAlignment}
          onDismiss={() => setShowReloadPrompt(false)}
        />
      )}
      <GeorefReadOnlyNotices georef={georef} schemaNotice={!canUseStandardGeoreferencing && !mergedCRS && !mergedConversion} />
      {/* Federation alignment badge + anchor / re-align controls; hidden for one model (alignment is a federation concept). */}
      {modelId && models.size > 1 && <FederationAlignmentControls modelId={modelId} />}
      {/* CRS summary — always visible */}
      <div className="px-3 py-1.5 flex flex-wrap items-center gap-2">
        <Globe className="h-3 w-3 text-muted-foreground shrink-0" />
        {mergedCRS?.name && (
          <span className="text-xs font-mono font-medium text-foreground">{mergedCRS.name}</span>
        )}
        {!mergedCRS?.name && (
          <span className="text-xs text-muted-foreground">{t('properties.georef.noProjectedCrs')}</span>
        )}
        {mergedCRS?.description && (
          <span className="min-w-12 flex-1 truncate text-xs font-mono text-muted-foreground">{mergedCRS.description}</span>
        )}
        {mergedCRS?.name && <><PrecisionGridBadge crsName={mergedCRS.name} /><CrsAssumedBadge crsName={mergedCRS.name} /></>}
        {editable && (
          <EpsgLookupDialog onSelect={handleEpsgSelect}>
            <PlainButton className={`relative ml-auto flex shrink-0 items-center gap-1 text-xs ${TEXT_LINK_CLASS} after:absolute after:inset-x-0 after:-top-1.5 after:-bottom-1.5 after:content-['']`}>
              <Search className="h-2.5 w-2.5" />
              {t('properties.georef.epsgButton')}
            </PlainButton>
          </EpsgLookupDialog>
        )}
      </div>
      {editable && modelId && mergedConversion && <VisualPlacement modelId={modelId} />}
      <LocationMap
        dataStore={modelId ? models.get(modelId)?.ifcDataStore ?? undefined : undefined}
        mapConversion={mergedConversion}
        projectedCRS={mergedCRS}
        coordinateInfo={coordinateInfo}
        // Withhold geometry (rather than fall through to an unfiltered, leaky export) when this
        // panel's model id hasn't resolved and more than one model is loaded — see `canExportKmz`.
        geometryResult={canExportKmz ? geometryResult : null}
        instancedModelRange={instancedModelRange}
        modelName={modelId ? models.get(modelId)?.name : undefined} lengthUnitScale={lengthUnitScale} editable={editable}
        heightsAreEllipsoidal={heightsAreEllipsoidal}
        onApplyPosition={editable ? handleApplyPosition : undefined} />
      {showSurroundings && modelId && <SiteContextSection modelId={modelId} editable={editable === true} onConfirmVerticalDatum={handleConfirmVerticalDatum} />}
      {modelId && <GeorefDiagnosis modelId={modelId} editable={editable} mapUnitScale={mergedCRS?.mapUnitScale} shownInPanel={{ doubleGeoref: !!doubleGeoref, scaleMismatch: !!scaleMismatch }} />}

      {/* Doubly-georeferenced model (#2526). Informational, not a warning, and
          deliberately without an action: the model on screen is already
          correct — `effectiveMapConversionForGeometry` neutralised the
          duplicated conversion before anything was placed. An alarm here would
          tell the user their model is thousands of km out while they are
          looking at it in the right place, and a "fix it" button would only
          bake OUR substituted rotation into their authored data. Sits above the
          collapsibles because it explains a difference between the file and the
          view, which must not be hidden behind a collapsed section. */}
      {doubleGeoref && <DoubleGeorefNotice doubleGeoref={doubleGeoref} />}

      {/* IfcProjectedCRS */}
      {mergedCRS && (
        <ProjectedCrsSection
          mergedCRS={mergedCRS}
          open={crsOpen}
          onToggle={() => setCrsOpen(!crsOpen)}
          editable={editable}
          isMutated={isMutated}
          onSave={handleSave}
        />
      )}

      {!mergedCRS && editable && mergedConversion && <GeorefCompleteRow modelId={modelId} missing="crs" onEpsgSelect={handleEpsgSelect} />}

      {/* IfcMapConversion */}
      {mergedConversion && (
        <MapConversionSection
          mergedConversion={mergedConversion}
          open={conversionOpen}
          onToggle={() => setConversionOpen(!conversionOpen)}
          modelId={modelId}
          editable={editable}
          mapUnitSuffix={mapUnitSuffix}
          angleToGridNorth={angleToGridNorth}
          scaleMismatch={scaleMismatch}
          isMutated={isMutated}
          onSave={handleSave}
          onAngleChange={handleAngleChange}
          onApplyTerrainHeight={(h) => handleSave('mapConversion', 'orthogonalHeight', oHeightForBaseAltitude(h))}
        />
      )}

      {modelId && <GeorefSiteLocation modelId={modelId} editable={editable} />}
      {!mergedConversion && editable && mergedCRS && <GeorefCompleteRow modelId={modelId} missing="conversion" onAddCoordinates={() => initializeMapConversionDefaults()} />}

      {/* World-view settings — only when the Cesium overlay is active */}
      {cesiumEnabled && isActiveCesiumModel && mergedConversion && (
        <WorldViewSettings
          onSetOrthogonalHeight={editable && modelId ? (h) => handleSave('mapConversion', 'orthogonalHeight', oHeightForBaseAltitude(h)) : undefined}
        />
      )}

      {showSurroundings && modelId && <FloodCheckSection key={modelId} modelId={modelId} />}
    </div>
  );
}
