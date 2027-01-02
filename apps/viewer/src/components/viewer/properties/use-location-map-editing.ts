/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pin placement, place search, reverse projection, and terrain elevation state
 * for `LocationMap`.
 */

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { resolveCrs, type CrsTransformer } from '@ifc-lite/geo';
import { extractWktHorizontalCrs, extractWktSpatialMetadata } from '@ifc-lite/geo/wkt';
import type { ProjectedCRS } from '@ifc-lite/parser';
import { useChanged } from '@/hooks/useChanged';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { resolveMapUnitToMetreScale } from '@/lib/geo/geo-scale';
import { reprojectFromLatLon, type LatLon } from '@/lib/geo/reproject';
import { queryGroundHeight, type GroundHeight } from '@/lib/geo/ground-height';
import { groundInModelFrame } from '@/lib/geo/ground-in-model-frame';
import { syncDatumNotice, useCrsNetworkEpoch } from './DatumNotice';
import { geocodeSearch, type GeocodeResult } from './location-map-geocode';
import { pickedPinElement } from './location-map-ink';
import { loadMaplibre } from './location-map-lifecycle';

/** Position picked on the map, ready to be applied to IfcMapConversion */
export interface PickedPosition {
  easting: number;
  northing: number;
  /** Ground height in the model's own height frame (metres). */
  terrainHeight: number | null;
}

export interface UseLocationMapEditingParams {
  editable: boolean | undefined;
  pickingOrigin: boolean;
  projectedCRS: ProjectedCRS | undefined;
  lengthUnitScale: number;
  heightsAreEllipsoidal?: boolean;
  onPinChange?: (picked: boolean) => void;
  onApplyPosition: ((position: PickedPosition) => void) | undefined;
  mapRef: MutableRefObject<InstanceType<typeof import('maplibre-gl').Map> | null>;
  pickedMarkerRef: MutableRefObject<InstanceType<typeof import('maplibre-gl').Marker> | null>;
}

const DATUM_ALIAS_GEOGRAPHIC_CODES = new Set([4326, 4269, 4267, 4258]);

function hasUtmMetadata(crs: ProjectedCRS): boolean {
  return Boolean(
    crs.mapZone?.trim()
    || /UTM\s+zone\s+\d{1,2}[NS]/i.test(crs.description ?? '')
    || /UTM\s+zone\s+\d{1,2}[NS]/i.test(crs.mapProjection ?? ''),
  );
}

function projectFromTransformer(
  latLon: LatLon,
  crs: ProjectedCRS,
  lengthUnitScale: number,
  transformer: CrsTransformer | null,
): Promise<{ easting: number; northing: number } | null> {
  if (!transformer) {
    return hasUtmMetadata(crs)
      ? reprojectFromLatLon(latLon, crs, lengthUnitScale)
      : Promise.resolve(null);
  }
  const horizontalWkt = crs.wellKnownText?.trim() ? extractWktHorizontalCrs(crs.wellKnownText) : undefined;
  const resolvedFromWkt = Boolean(
    horizontalWkt
    && (
      transformer.definition.startsWith('IFC-WKT:')
      || (!/^\s*BOUNDCRS\s*[[(]/i.test(horizontalWkt) && extractWktSpatialMetadata(horizontalWkt).horizontalId !== undefined)
    ),
  );
  if (
    hasUtmMetadata(crs)
    && !resolvedFromWkt
    && (
      transformer.epsg === null
      || (transformer.kind === 'geographic' && DATUM_ALIAS_GEOGRAPHIC_CODES.has(transformer.epsg))
    )
  ) {
    return reprojectFromLatLon(latLon, crs, lengthUnitScale);
  }
  const projected = transformer.fromWgs84([latLon.lon, latLon.lat]);
  if (!projected) return Promise.resolve(null);
  const mapScale = transformer.kind === 'geographic'
    ? 1 : resolveMapUnitToMetreScale(crs.mapUnitScale, lengthUnitScale);
  return Promise.resolve({ easting: projected[0] / mapScale, northing: projected[1] / mapScale });
}

function mapPosition({ lat, lng }: { lat: number; lng: number }): LatLon {
  // MapLibre can report longitudes from repeated world copies.
  const lon = lng < -180 || lng > 180 ? ((lng + 180) % 360 + 360) % 360 - 180 : lng;
  return { lat, lon };
}

export function useLocationMapEditing({
  editable,
  pickingOrigin,
  projectedCRS,
  lengthUnitScale,
  heightsAreEllipsoidal,
  onApplyPosition,
  onPinChange,
  mapRef,
  pickedMarkerRef,
}: UseLocationMapEditingParams) {
  const editableRef = useRef(editable);

  // Picked position state (user-placed pin)
  const [pickedLatLon, setPickedLatLon] = useState<LatLon | null>(null);
  const pendingPin = useRef<{ position: LatLon; zoomTo: boolean } | null>(null);
  const [pickedGround, setPickedGround] = useState<GroundHeight | null>(null);
  const [elevationLoading, setElevationLoading] = useState(false);
  const [projectedCoords, setProjectedCoords] = useState<{ easting: number; northing: number } | null>(null);
  const [projectionLoading, setProjectionLoading] = useState(false);

  // Search state
  const [searchOpen, setSearchOpen] = useState(pickingOrigin);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GeocodeResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const debouncedQuery = useDebouncedValue(searchQuery, 400);
  const pickingChanged = useChanged([pickingOrigin]);
  const editableChanged = useChanged([editable]);

  if (pickingChanged || (editableChanged && !editable)) {
    setSearchOpen(pickingOrigin);
    setSearchQuery('');
    setSearchResults([]);
    setSearchLoading(false);
    setPickedLatLon(null);
    setProjectedCoords(null);
    setPickedGround(null);
    setElevationLoading(false);
    setProjectionLoading(false);
  }

  // Keep editableRef in sync; remove the MapLibre picked marker when leaving edit mode
  useEffect(() => {
    editableRef.current = editable;
    pendingPin.current = null;
    pickedMarkerRef.current?.remove();
    pickedMarkerRef.current = null;
  }, [editable, pickingOrigin, pickedMarkerRef]);

  if (useChanged([debouncedQuery])) {
    if (debouncedQuery.trim()) {
      setSearchLoading(true);
    } else {
      setSearchResults([]);
      setSearchLoading(false);
    }
  }

  // Geocode search
  useEffect(() => {
    if (!debouncedQuery.trim()) return;
    let cancelled = false;
    geocodeSearch(debouncedQuery).then(results => {
      if (!cancelled) {
        setSearchResults(results);
        setSearchLoading(false);
      }
    });
    return () => { cancelled = true; };
  }, [debouncedQuery]);

  const networkEpoch = useCrsNetworkEpoch();
  const settledGroundRef = useRef<{ latLon: LatLon; crs: ProjectedCRS; scale: number } | null>(null);
  const projectionInputChanged = useChanged([pickedLatLon, projectedCRS, lengthUnitScale]);
  const networkRestarted = useChanged([networkEpoch]);

  if (projectionInputChanged) {
    setProjectedCoords(null);
    setPickedGround(null);
    setProjectionLoading(!!pickedLatLon && !!projectedCRS);
    setElevationLoading(!!pickedLatLon && !!projectedCRS);
  } else if (networkRestarted && pickedLatLon && projectedCRS) {
    setProjectedCoords(null);
    setProjectionLoading(true);
  }

  useEffect(() => {
    onPinChange?.(!!pickedLatLon);
    if (!pickedLatLon || !projectedCRS) {
      settledGroundRef.current = null;
      return;
    }

    let cancelled = false;
    const settled = settledGroundRef.current;
    const needsGroundQuery = !settled
      || settled.latLon !== pickedLatLon
      || settled.crs !== projectedCRS
      || settled.scale !== lengthUnitScale;
    const terrainRead = needsGroundQuery ? new AbortController() : null;

    // Reverse-project to get IfcMapConversion eastings/northings.
    // The pin edits the declared origin, so do not subtract the mesh centre (#6677).
    // Resolve once and share that exact transformer with DatumNotice so the
    // warning cannot clear while Apply still holds approximate coordinates.
    void (async () => {
      try {
        const transformer = await resolveCrs({
          name: projectedCRS.name,
          wkt: projectedCRS.wellKnownText,
        });
        if (cancelled) return;
        syncDatumNotice(projectedCRS, transformer);
        const coords = await projectFromTransformer(pickedLatLon, projectedCRS, lengthUnitScale, transformer);
        if (cancelled) return;
        setProjectedCoords(coords);
        setProjectionLoading(false);
      } catch (err) {
        if (cancelled) return;
        console.warn('[location-map] could not project the picked position:', err);
        setProjectionLoading(false);
      }
    })();

    if (terrainRead) {
      queryGroundHeight(pickedLatLon, terrainRead.signal).then(ground => {
        if (!cancelled) {
          settledGroundRef.current = { latLon: pickedLatLon, crs: projectedCRS, scale: lengthUnitScale };
          setPickedGround(ground);
          setElevationLoading(false);
        }
      });
    }

    return () => { cancelled = true; terrainRead?.abort(); };
  }, [pickedLatLon, projectedCRS, lengthUnitScale, networkEpoch, onPinChange]);

  // Place or move the picked marker on the map
  const updatePickedMarker = useCallback((pos: LatLon, maplibregl: typeof import('maplibre-gl')) => {
    if (!mapRef.current) return;
    if (pickedMarkerRef.current) {
      pickedMarkerRef.current.setLngLat([pos.lon, pos.lat]);
    } else {
      const marker = new maplibregl.Marker({ element: pickedPinElement(), draggable: true })
        .setLngLat([pos.lon, pos.lat])
        .addTo(mapRef.current);
      marker.on('dragend', () => {
        const position = mapPosition(marker.getLngLat());
        pendingPin.current = { position, zoomTo: false };
        setPickedLatLon(position);
      });
      pickedMarkerRef.current = marker;
    }
  }, [mapRef, pickedMarkerRef]);

  const handleMapCreated = useCallback((library: typeof import('maplibre-gl')) => {
    const pin = pendingPin.current;
    if (!pin || !mapRef.current) return;
    const { position, zoomTo } = pin;
    updatePickedMarker(position, library);
    if (zoomTo) mapRef.current.flyTo({ center: [position.lon, position.lat], zoom: 16, duration: 1200 });
  }, [mapRef, updatePickedMarker]);

  const placePin = useCallback((position: LatLon, zoomTo: boolean) => {
    const pin = { position, zoomTo };
    pendingPin.current = pin;
    setPickedLatLon(position);
    if (!mapRef.current) return;
    loadMaplibre().then(library => {
      if (pendingPin.current === pin) handleMapCreated(library);
    }).catch(err => console.warn('[location-map] could not update the picked marker:', err));
  }, [handleMapCreated, mapRef]);

  // Handle map click to place pin (reads editable from ref to avoid stale closure)
  const handleMapClick = useCallback((e: { lngLat: { lat: number; lng: number } }) => {
    if (!editableRef.current) return;
    placePin(mapPosition(e.lngLat), false);
  }, [placePin]);

  // Handle search result selection
  const handleSearchSelect = useCallback((result: GeocodeResult) => {
    placePin({ lat: result.lat, lon: result.lon }, true);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
  }, [placePin]);

  const handleClearPick = useCallback(() => {
    pendingPin.current = null;
    pickedMarkerRef.current?.remove();
    pickedMarkerRef.current = null;
    setPickedLatLon(null);
    setProjectedCoords(null);
    setPickedGround(null);
  }, [pickedMarkerRef]);

  // Handle apply position (waits for elevation to finish loading)
  const handleApply = useCallback(() => {
    if (!pickedLatLon || !projectedCoords || !onApplyPosition || elevationLoading) return;
    onApplyPosition({
      easting: Math.round(projectedCoords.easting * 1000) / 1000,
      northing: Math.round(projectedCoords.northing * 1000) / 1000,
      terrainHeight: pickedGround?.ok ? groundInModelFrame(pickedGround.height, pickedLatLon, heightsAreEllipsoidal) : null,
    });
    handleClearPick();
  }, [pickedLatLon, projectedCoords, pickedGround, heightsAreEllipsoidal, onApplyPosition, elevationLoading, handleClearPick]);

  const toggleSearch = useCallback(() => {
    setSearchOpen(open => !open);
    setSearchQuery('');
    setSearchResults([]);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
  }, []);

  return {
    pickedLatLon,
    pickedGround,
    elevationLoading,
    projectedCoords,
    projectionLoading,
    searchOpen,
    searchQuery,
    searchResults,
    searchLoading,
    setSearchQuery,
    setSearchResults,
    toggleSearch,
    closeSearch,
    handleMapClick,
    handleMapCreated,
    handleSearchSelect,
    handleApply,
    handleClearPick,
  };
}
