/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * LocationMap — a compact MapLibre GL JS minimap of the declared
 * georeference origin, with the independently transformed geometry footprint.
 *
 * Features:
 *   - Place/drag pin on map to edit the georeference origin
 *   - Search for places via Nominatim geocoding
 *   - Query terrain elevation at pin location
 *   - Apply pin position back to IfcMapConversion (eastings/northings/height)
 *   - Links to Google Maps, OpenStreetMap, and Google Earth (KMZ export)
 */

import { DatumNotice, isRefusedDatumCode, useDatumNoticeCode } from './DatumNotice';
import { useCallback, useMemo, useRef } from 'react';
import { Map as MapIcon, MapPinOff, Search } from 'lucide-react';
import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import type { IfcDataStore, MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { IconButton } from '@/components/ui/icon-button';
import { toast } from '@/components/ui/toast';
import { formatLocaleNumber, useTranslation } from '@/i18n';
import { trackExportCompleted } from '@/lib/analytics';
import { downloadBlob, modelExportFilename } from '@/lib/export/download';
import { buildKmzForResolvedGeoref, kmzDocumentName } from '@/lib/geo/kmz-export';
import type { KmzProcessor } from '@/lib/geo/kmz-exporter';
import { readSiteLocationReference } from '@/lib/geo/site-location-disagreement';
import type { InstancedModelRange } from '@/utils/instancedExport';
import { LocationGeoreferenceNotices } from './location-georeference-notices';
import { mapInkClass, mapInkStyle } from './location-map-ink';
import { LocationMapLinks } from './location-map-links';
import { LocationMapSearchBar } from './location-map-search';
import { LocationMapPickedBar } from './LocationMapPickedBar';
import { LOCATION_MAP_HEIGHT, LocationMapWaiting } from './LocationMapWaiting.js';
import { useLocationGeoreference } from './use-location-georeference';
import { useLocationMapEditing, type PickedPosition } from './use-location-map-editing';
import { useLocationMapInstance } from './use-location-map-instance';

export type { PickedPosition };

export interface LocationMapProps {
  dataStore?: IfcDataStore;
  mapConversion?: MapConversion;
  projectedCRS?: ProjectedCRS;
  /** Coordinate info from the model's GeometryResult (includes bounds and RTC offset) */
  coordinateInfo?: CoordinateInfo;
  /** Geometry result for KMZ export (optional — KMZ button hidden if not provided) */
  geometryResult?: GeometryResult | null;
  /**
   * This model's global-id bracket (`{ idOffset, maxExpressId }`), scoping the KMZ
   * export's `withInstancedMeshes` restoration of GPU-instanced occurrences to just
   * this model. `null` mirrors the pre-#2255 "isPrimary" behavior (no filter, take
   * every loaded model's instanced occurrences) — correct only when this panel's
   * model IS the sole model loaded. In a multi-model federation, passing `null`
   * leaks every OTHER loaded model's instanced geometry into this one export.
   * Callers with more than one model loaded must pass the displayed model's own
   * range instead.
   */
  instancedModelRange?: InstancedModelRange | null;
  modelName?: string; // the displayed model's; the KMZ download and its document are named after it (#5833, #12221)
  /** IFC project length unit → metres (e.g. 0.001 for mm models). Default 1 (metres). */
  lengthUnitScale?: number;
  /** The model's heights are ellipsoidal, so an applied ground height gets the geoid height added (#1355). */
  heightsAreEllipsoidal?: boolean;
  /** Whether georeference origin editing is enabled */
  editable?: boolean;
  /** Prompt for an origin when this model has a newly selected CRS. */
  startPicking?: boolean;
  initialArea?: import('@ifc-lite/data').EpsgAreaOfUse;
  onPinChange?: (picked: boolean) => void;
  /** Called when the user applies a new origin and optional terrain height */
  onApplyPosition?: (position: PickedPosition) => void;
  /**
   * wasm seam for the KMZ export, forwarded to `buildKmzForResolvedGeoref`.
   * Production leaves it undefined and gets the real `GeometryProcessor`;
   * `LocationMap.kmz.test.tsx` passes a stub so the Google Earth button can be
   * driven end to end under `tsx --test`, where the engine cannot load. Same
   * seam `buildKmz` has always exposed to `kmz-exporter.test.ts`, one level up
   * — without it this call site is untestable, which is exactly how it drifted
   * out of sync with the Export KMZ dialog (#2526 follow-up).
   */
  createKmzProcessor?: () => KmzProcessor;
}

export function LocationMap({
  mapConversion, projectedCRS, coordinateInfo, geometryResult, dataStore,
  lengthUnitScale = 1, heightsAreEllipsoidal, editable, startPicking, initialArea, onPinChange, onApplyPosition, createKmzProcessor,
  instancedModelRange = null, modelName = '',
}: LocationMapProps) {
  const { t, locale } = useTranslation();
  const mapRef = useRef<InstanceType<typeof import('maplibre-gl').Map> | null>(null);
  const pickedMarkerRef = useRef<InstanceType<typeof import('maplibre-gl').Marker> | null>(null);
  const pickingOrigin = !!(editable && startPicking && projectedCRS && mapConversion);

  const siteReference = useMemo(() => readSiteLocationReference(dataStore), [dataStore]);
  const { latLon, mapState, errorKey, geometryDistanceKm, locationKind, siteDistanceMetres } = useLocationGeoreference(
    pickingOrigin ? undefined : mapConversion, projectedCRS, coordinateInfo, lengthUnitScale, siteReference,
  );
  const datumNoticeCode = useDatumNoticeCode(projectedCRS);

  const editing = useLocationMapEditing({
    editable, pickingOrigin, projectedCRS, lengthUnitScale, heightsAreEllipsoidal, onApplyPosition, onPinChange, mapRef, pickedMarkerRef,
  });

  const map = useLocationMapInstance({
    mapRef, pickedMarkerRef, mapConversion: pickingOrigin ? undefined : mapConversion, projectedCRS, coordinateInfo,
    lengthUnitScale, latLon, locationKind, pickingOrigin, initialArea,
    handleMapClick: editing.handleMapClick, onMapCreated: editing.handleMapCreated,
  });

  const googleMapsUrl = useMemo(() => {
    if (!latLon) return null;
    return `https://www.google.com/maps?q=${latLon.lat},${latLon.lon}`;
  }, [latLon]);

  const openStreetMapUrl = useMemo(() => {
    if (!latLon) return null;
    return `https://www.openstreetmap.org/?mlat=${latLon.lat}&mlon=${latLon.lon}#map=17/${latLon.lat}/${latLon.lon}`;
  }, [latLon]);

  const handleExportKmz = useCallback(async () => {
    if (!latLon || !geometryResult || !mapConversion || !projectedCRS) return;
    try {
      // Embed as COLLADA: Google Earth's <Model> only loads COLLADA, and clampToGround keeps it on the
      // terrain so the MSL orthogonal height no longer floats it (#1427).
      //
      // Placement is NOT computed here. This used to call `buildKmz` directly with the authored axis
      // and a raw `orthogonalHeight`, which skipped all three corrections the Export KMZ dialog got:
      // the map-absolute guard (#2526), the map-unit altitude scaling, and the RTC Z fold-back. Same
      // model, two buttons, two different files. `buildKmzForResolvedGeoref` is now the single source
      // for both (#2526 follow-up).
      const kmz = await buildKmzForResolvedGeoref({
        conversion: mapConversion,
        crs: projectedCRS,
        coordinateInfo,
        lengthUnitScale: lengthUnitScale ?? 1,
        // The COMPLETE mesh set is derived inside the builder — passing
        // `geometryResult.meshes` here dropped every GPU-instanced occurrence
        // from the exported file (#2577). The Location panel only ever shows
        // the primary model's georeference.
        geometryResult,
        // Scopes the instanced-occurrence restoration to THIS model's global-id
        // bracket (see `instancedModelRange` prop doc). Callers with only one
        // model loaded may still pass `null`; a multi-model federation must pass
        // the displayed model's own `{ idOffset, maxExpressId }` or every other
        // loaded model's instanced occurrences leak into this one export (PR
        // #2878 review).
        instancedModelRange,
        name: kmzDocumentName(modelName), // as the Export KMZ dialog names it; it was always "IFC Model", a GLB or a .3dm included (#12221)
      }, createKmzProcessor);
      if (typeof kmz === 'string') {
        toast.error(t('properties.locationMap.kmzExportFailedWithReason', { reason: kmz }));
        return;
      }
      downloadBlob(new Blob([kmz as BlobPart], { type: 'application/vnd.google-earth.kmz' }), modelExportFilename(modelName, 'kmz'));
      trackExportCompleted({ format: 'kmz', surface: 'location_map' });
    } catch (err) {
      toast.error(t('properties.locationMap.kmzExportFailedUnknown', { message: err instanceof Error ? err.message : t('properties.locationMap.unknownError') }));
    }
  }, [latLon, geometryResult, mapConversion, projectedCRS, coordinateInfo, lengthUnitScale, createKmzProcessor, instancedModelRange, modelName, t]);

  // Nothing to show if no georeferencing data
  if (!mapConversion || !projectedCRS) {
    return null;
  }

  return (
    <div className="border-t border-border">
      {/* Header with search */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5">
        <MapIcon className="h-3 w-3 text-muted-foreground shrink-0" />
        <span className="text-xs font-semibold text-foreground flex-1">
          {t('properties.locationMap.heading')}
        </span>
        {latLon && !editing.searchOpen && (
          <span className="text-xs font-mono text-muted-foreground" title={t(locationKind === 'geometry' ? 'properties.locationMap.geometryLatLon' : 'properties.locationMap.latLon')}>
            {formatLocaleNumber(locale, latLon.lat, { minimumFractionDigits: 5, maximumFractionDigits: 5 })}, {formatLocaleNumber(locale, latLon.lon, { minimumFractionDigits: 5, maximumFractionDigits: 5 })}
          </span>
        )}
        {editable && (
          <IconButton
            label={t('properties.locationMap.searchTooltip')} size="icon-xs"
            onClick={editing.toggleSearch}
            className="text-muted-foreground hover:text-foreground"
          >
            <Search className="h-3 w-3" />
          </IconButton>
        )}
      </div>
      {pickingOrigin && !editing.pickedLatLon && !map.mapUnavailable && (
        <p className="px-3 pb-1.5 text-xs text-muted-foreground">
          {t('properties.locationMap.pickNewOrigin')}
        </p>
      )}
      {/* Search bar + results dropdown (#5817: the dropdown is now a Radix
          Popover) — extracted to `location-map-search.tsx`. */}
      {editable && editing.searchOpen && (
        <LocationMapSearchBar
          query={editing.searchQuery}
          onQueryChange={editing.setSearchQuery}
          results={editing.searchResults}
          onResultsChange={editing.setSearchResults}
          loading={editing.searchLoading}
          placeholder={t('properties.locationMap.searchPlaceholder')}
          onSelect={editing.handleSearchSelect}
          onClose={editing.closeSearch}
        />
      )}

      <DatumNotice crs={projectedCRS} />
      <LocationGeoreferenceNotices locationKind={locationKind}
        geometryDistanceKm={geometryDistanceKm} siteDistanceMetres={siteDistanceMetres} />

      {/* Map container */}
      {!pickingOrigin && mapState === 'loading' && !map.mapReady && (
        <LocationMapWaiting label={t('properties.locationMap.resolvingCoordinates')} />
      )}

      {!pickingOrigin && mapState === 'error' && !isRefusedDatumCode(datumNoticeCode) && (
        <div className="flex items-center justify-center h-15 bg-muted gap-2 px-3">
          <MapPinOff className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <span className="text-xs text-muted-foreground">{errorKey && t(errorKey)}</span>
        </div>
      )}

      {(pickingOrigin || mapState === 'ready' || (mapState === 'loading' && (latLon || map.mapReady))) && (
        <>
          {map.mapUnavailable ? (
            /* No WebGL context on this device. Everything that does not need a
               GPU stays: the coordinate readout above, the external map links
               and the KMZ export below, and — in edit mode — place search,
               which still drives the reverse projection and the Apply button. */
            <div className={`flex flex-col items-center justify-center bg-muted gap-1.5 px-4 text-center ${LOCATION_MAP_HEIGHT}`}>
              <MapPinOff className="h-4 w-4 text-muted-foreground" />
              <span className="text-xs text-muted-foreground">
                {t('properties.locationMap.unavailableOnDevice')}
              </span>
              <span className="text-xs text-muted-foreground max-w-60">
                {map.mapUnavailable === 'map_load_failed' ? t('properties.locationMap.mapLoadFailed') : t('properties.locationMap.graphicsUnavailable')}
              </span>
            </div>
          ) : (
            <div className="relative">
              {!map.mapReady && <LocationMapWaiting label={t('commandPalette.availability.loading')} />}
              <div
                ref={map.containerRef}
                hidden={!map.mapReady}
                className={`${LOCATION_MAP_HEIGHT} w-full ${pickingOrigin ? '[&_.maplibregl-canvas]:cursor-crosshair' : ''} ${mapInkClass(map.darkBasemap)} [&_.maplibregl-ctrl-attrib]:!text-2xs [&_.maplibregl-ctrl-attrib]:!bg-popover/40 [&_.maplibregl-ctrl-attrib]:!py-0 [&_.maplibregl-ctrl-attrib]:!px-1 [&_.maplibregl-ctrl-attrib]:!shadow-none [&_.maplibregl-ctrl-attrib]:!text-muted-foreground [&_.maplibregl-ctrl-attrib_a]:!text-muted-foreground [&_.maplibregl-ctrl-attrib]:!leading-normal`}
                style={mapInkStyle(map.darkBasemap)}
              />
              {/* Edit mode hint overlay */}
              {editable && !pickingOrigin && !editing.pickedLatLon && map.mapReady && (
                <div className="absolute top-2 left-2 bg-popover/90 backdrop-blur-sm px-2 py-1 text-xs text-muted-foreground pointer-events-none shadow-sm border border-border/50">
                  {t('properties.locationMap.clickToPlacePin')}
                </div>
              )}
            </div>
          )}

          {/* Picked position info bar */}
          {editing.pickedLatLon && editable && (
            <LocationMapPickedBar
              pickedLatLon={editing.pickedLatLon}
              projectedCoords={editing.projectedCoords}
              projectionLoading={editing.projectionLoading}
              pickedGround={editing.pickedGround}
              heightsAreEllipsoidal={heightsAreEllipsoidal}
              elevationLoading={editing.elevationLoading}
              onApply={onApplyPosition ? editing.handleApply : undefined}
              onClear={editing.handleClearPick}
            />
          )}

          <LocationMapLinks
            googleMapsUrl={googleMapsUrl}
            openStreetMapUrl={openStreetMapUrl}
            geometryLocation={locationKind === 'geometry'}
            onExportKmz={latLon && geometryResult ? handleExportKmz : undefined}
            onToggleStyle={map.mapUnavailable ? undefined : map.handleStyleToggle}
          />
        </>
      )}
    </div>
  );
}
