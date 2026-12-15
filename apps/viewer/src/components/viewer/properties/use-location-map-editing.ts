/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pin placement, place search, reverse projection, and terrain elevation state
 * for `LocationMap`.
 */

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { ProjectedCRS } from '@ifc-lite/parser';
import { useChanged } from '@/hooks/useChanged';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { queryTerrainElevation, reprojectFromLatLon, type LatLon } from '@/lib/geo/reproject';
import { geocodeSearch, type GeocodeResult } from './location-map-geocode';
import { pickedPinElement } from './location-map-ink';
import { loadMaplibre } from './location-map-lifecycle';

/** Position picked on the map, ready to be applied to IfcMapConversion */
export interface PickedPosition {
  easting: number;
  northing: number;
  terrainHeight: number | null;
}

export interface UseLocationMapEditingParams {
  editable: boolean | undefined;
  projectedCRS: ProjectedCRS | undefined;
  lengthUnitScale: number;
  onApplyPosition: ((position: PickedPosition) => void) | undefined;
  mapRef: MutableRefObject<InstanceType<typeof import('maplibre-gl').Map> | null>;
  pickedMarkerRef: MutableRefObject<InstanceType<typeof import('maplibre-gl').Marker> | null>;
}

export function useLocationMapEditing({
  editable,
  projectedCRS,
  lengthUnitScale,
  onApplyPosition,
  mapRef,
  pickedMarkerRef,
}: UseLocationMapEditingParams) {
  const editableRef = useRef(editable);

  // Picked position state (user-placed pin)
  const [pickedLatLon, setPickedLatLon] = useState<LatLon | null>(null);
  const [pickedElevation, setPickedElevation] = useState<number | null>(null);
  const [elevationLoading, setElevationLoading] = useState(false);
  const [projectedCoords, setProjectedCoords] = useState<{ easting: number; northing: number } | null>(null);

  // Search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GeocodeResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const debouncedQuery = useDebouncedValue(searchQuery, 400);

  if (useChanged([editable]) && !editable) {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    setSearchLoading(false);
    setPickedLatLon(null);
    setProjectedCoords(null);
    setPickedElevation(null);
    setElevationLoading(false);
  }

  // Keep editableRef in sync; remove the MapLibre picked marker when leaving edit mode
  useEffect(() => {
    editableRef.current = editable;
    if (!editable) {
      pickedMarkerRef.current?.remove();
      pickedMarkerRef.current = null;
    }
  }, [editable, pickedMarkerRef]);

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

  if (useChanged([pickedLatLon, projectedCRS, lengthUnitScale])) {
    setProjectedCoords(null);
    if (!pickedLatLon || !projectedCRS) {
      setPickedElevation(null);
      setElevationLoading(false);
    } else {
      setElevationLoading(true);
    }
  }

  useEffect(() => {
    if (!pickedLatLon || !projectedCRS) return;

    let cancelled = false;

    // Reverse-project to get IfcMapConversion eastings/northings
    // The pin edits the declared origin, so do not subtract the mesh centre (#6677).
    reprojectFromLatLon(pickedLatLon, projectedCRS, lengthUnitScale).then(coords => {
      if (!cancelled) setProjectedCoords(coords);
    });

    // Query terrain elevation
    queryTerrainElevation(pickedLatLon).then(elev => {
      if (!cancelled) {
        setPickedElevation(elev);
        setElevationLoading(false);
      }
    });

    return () => { cancelled = true; };
  }, [pickedLatLon, projectedCRS, lengthUnitScale]);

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
        const lngLat = marker.getLngLat();
        setPickedLatLon({ lat: lngLat.lat, lon: lngLat.lng });
      });
      pickedMarkerRef.current = marker;
    }
  }, [mapRef, pickedMarkerRef]);

  // Handle map click to place pin (reads editable from ref to avoid stale closure)
  const handleMapClick = useCallback((e: { lngLat: { lat: number; lng: number } }) => {
    if (!editableRef.current) return;
    const pos = { lat: e.lngLat.lat, lon: e.lngLat.lng };
    setPickedLatLon(pos);
    // These two chains reach maplibre only to move a marker, so a failed chunk
    // is not worth degrading the panel for: the pin state above is already set
    // and the coordinate readout still updates. Without a handler the rejection
    // would surface as an uncaught error (see lib/chunk-version-skew.ts).
    loadMaplibre()
      .then(ml => updatePickedMarker(pos, ml))
      .catch(err => console.warn('[location-map] could not update the picked marker:', err));
  }, [updatePickedMarker]);

  // Handle search result selection
  const handleSearchSelect = useCallback((result: GeocodeResult) => {
    const pos = { lat: result.lat, lon: result.lon };
    setPickedLatLon(pos);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);

    loadMaplibre()
      .then(ml => {
        updatePickedMarker(pos, ml);
        mapRef.current?.flyTo({ center: [pos.lon, pos.lat], zoom: 16, duration: 1200 });
      })
      .catch(err => console.warn('[location-map] could not move to the search result:', err));
  }, [updatePickedMarker, mapRef]);

  // Handle apply position (waits for elevation to finish loading)
  const handleApply = useCallback(() => {
    if (!projectedCoords || !onApplyPosition || elevationLoading) return;
    onApplyPosition({
      easting: Math.round(projectedCoords.easting * 1000) / 1000,
      northing: Math.round(projectedCoords.northing * 1000) / 1000,
      terrainHeight: pickedElevation,
    });
    // Clear picked state after applying
    pickedMarkerRef.current?.remove();
    pickedMarkerRef.current = null;
    setPickedLatLon(null);
    setProjectedCoords(null);
    setPickedElevation(null);
  }, [projectedCoords, pickedElevation, onApplyPosition, elevationLoading, pickedMarkerRef]);

  // Clear picked pin
  const handleClearPick = useCallback(() => {
    pickedMarkerRef.current?.remove();
    pickedMarkerRef.current = null;
    setPickedLatLon(null);
    setProjectedCoords(null);
    setPickedElevation(null);
  }, [pickedMarkerRef]);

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
    pickedElevation,
    elevationLoading,
    projectedCoords,
    searchOpen,
    searchQuery,
    searchResults,
    searchLoading,
    setSearchQuery,
    setSearchResults,
    toggleSearch,
    closeSearch,
    handleMapClick,
    handleSearchSelect,
    handleApply,
    handleClearPick,
  };
}
