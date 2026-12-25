/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useRef, useState } from 'react';
import { getEpsgAreaOfUse, lookupEpsgByCode } from '@ifc-lite/data';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/i18n';
import { mergeMapConversion, mergeProjectedCRS } from '@/lib/geo/effective-georef';
import { reprojectFromLatLon } from '@/lib/geo/reproject';
import { queryGroundHeight, type GroundHeight } from '@/lib/geo/ground-height';
import { computeOrthogonalHeightForBaseAltitude } from '@/lib/geo/cesium-placement';
import { useViewerStore } from '@/store';
import { newMutationBatchId } from '@/store/slices/mutation-batch-tags';
import type { PlacementCity } from './PlacementCities';
import { toDialogResult, type EpsgResult } from './epsg-lookup-results';
import { beginGeorefEdit, epsgFields, withGeorefMutationRuntime } from './georef-authoring';
import { startVisualPlacement } from './VisualPlacement';
import { PlacementGlobe } from './PlacementGlobe';
import { GroundHeightNote } from './ground-height-note';
import { LocationMap, type PickedPosition } from './location-map-gate';

type Choice = EpsgResult | PlacementCity;
type Props = {
  choice: Choice;
  modelId: string;
  coordinateInfo?: CoordinateInfo;
  storeyElevations?: Map<number, number>;
  lengthUnitScale?: number;
  onPlaced: () => void;
  onCancel: () => void;
};

async function preparePlacement(choice: Choice, unit: number) {
  const city = 'epsg' in choice ? choice : undefined;
  const entry = city && await lookupEpsgByCode(String(city.epsg));
  const result = 'code' in choice ? choice : entry && toDialogResult(entry);
  if (result?.kind !== 'Projected') return null;
  const area = await getEpsgAreaOfUse(result.code).catch(error => {
    console.warn('[georeference] Could not frame the coordinate system', error);
    return undefined;
  });
  const fields = epsgFields(result);
  const crs = mergeProjectedCRS(undefined, Object.fromEntries(fields.map(f => [f.field, f.value])), unit);
  if (!crs) return null;
  const origin = city ? await reprojectFromLatLon(city, crs, unit) : null;
  if (city && !origin) return null;
  const conversion = mergeMapConversion(undefined, {
    eastings: origin?.easting, northings: origin?.northing, orthogonalHeight: 0,
    xAxisAbscissa: 1, xAxisOrdinate: 0, scale: unit / (crs.mapUnitScale ?? 1),
  });
  return conversion && { fields, crs, conversion, city, area };
}

// A CRS alone has no location. Keep preview values out of exports, context
// requests and undo history until the user confirms an actual position.
export function GeorefPlacementDraft({ choice, modelId, coordinateInfo, storeyElevations, lengthUnitScale = 1, onCancel, onPlaced }: Props) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState(false);
  const [ground, setGround] = useState<GroundHeight>();
  const [useEstimate, setUseEstimate] = useState(true);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof preparePlacement>>>();
  // A placement can wait for the authoring runtime. Only the latest one of a draft that is still open may be written:
  // Cancel, another choice and closing the draft (`prepare`'s cleanup) withdraw it. Another model remounts the draft.
  const request = useRef(0);
  const withdraw = useCallback(() => { request.current += 1; }, []);
  const prepare = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    let live = true;
    const terrainRead = new AbortController();
    let frame: number | undefined;
    void preparePlacement(choice, lengthUnitScale).then(value => {
      if (!live) return;
      setPreview(value);
      if (!value) return;
      frame = requestAnimationFrame(() => element.scrollIntoView?.({ block: 'end' }));
      if (value.city) {
        void queryGroundHeight(value.city, terrainRead.signal).then(height => { if (live) setGround(height); });
      }
    }, error => {
      console.warn('[georeference] Could not prepare placement', error);
      if (live) setPreview(null);
    });
    return () => {
      live = false;
      withdraw();
      terrainRead.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [choice, lengthUnitScale, withdraw]);

  // City pins place local Z=0 at ground level. Basements may extend below it.
  // A surveyed origin always overrides the terrain estimate.
  const cityHeight = useEstimate && ground?.ok ? Math.round(ground.height / (preview?.crs.mapUnitScale ?? 1) * 100) / 100 : 0;
  function apply({ easting, northing, terrainHeight }: PickedPosition, height?: number, refine = false) {
    if (!preview || !Number.isFinite(easting) || !Number.isFinite(northing)) return;
    const { crs, conversion, fields } = preview;
    const orthogonalHeight = height ?? (terrainHeight === null ? 0 : computeOrthogonalHeightForBaseAltitude({
      coordinateInfo, storeyElevations, projectedCRS: crs, mapConversion: conversion, lengthUnitScale, targetBaseAltitude: terrainHeight,
    }));
    if (!Number.isFinite(orthogonalHeight)) return;
    withdraw();
    const asked = request.current;
    withGeorefMutationRuntime(modelId, t, () => {
      if (!beginGeorefEdit(modelId, t)) return;
      const batch = newMutationBatchId();
      const { setGeorefFields } = useViewerStore.getState();
      // Position first so store completion never invents an intermediate zero origin.
      setGeorefFields(modelId, 'mapConversion', [
        { field: 'eastings', value: easting }, { field: 'northings', value: northing },
        { field: 'orthogonalHeight', value: orthogonalHeight }, { field: 'scale', value: conversion.scale ?? 1 },
        { field: 'xAxisAbscissa', value: 1 }, { field: 'xAxisOrdinate', value: 0 },
      ], batch);
      setGeorefFields(modelId, 'projectedCRS', fields, batch);
      onPlaced();
      if (refine) startVisualPlacement(modelId);
    }, { isCurrent: () => request.current === asked });
  }

  return (
    <div ref={prepare} className="space-y-2 pb-3 text-xs">
      <div className="flex items-center justify-between gap-2 px-3 pt-2">
        <strong>{choice.name}</strong>
        <Button type="button" variant="ghost" size="sm" onClick={() => { withdraw(); onCancel(); }}>{t('common.cancel')}</Button>
      </div>
      {!preview ? (
        <output className="block px-3">{t(preview === null ? 'properties.locationMap.pickProjectionFailed' : 'properties.locationMap.resolvingCoordinates')}</output>
      ) : (
        <>
          <p className="px-3 font-mono text-muted-foreground">{preview.crs.name} · {preview.crs.mapUnit} {preview.crs.verticalDatum}</p>
          <PlacementGlobe modelId={modelId} coordinateInfo={coordinateInfo} storeyElevations={storeyElevations} lengthUnitScale={lengthUnitScale}
            crs={preview.crs} conversion={preview.conversion} city={preview.city} area={preview.area}
            onApply={({ draft }) => apply({
              easting: draft.eastings, northing: draft.northings, terrainHeight: null,
            }, draft.orthogonalHeight, true)} />
          {preview.city && !picked && (
            <div className="space-y-1 px-3">
              <p>{t('properties.locationMap.elevation')} · {cityHeight} {preview.crs.mapUnit}</p>
              {ground?.ok ? (
                <Checkbox checked={useEstimate} onCheckedChange={setUseEstimate}
                  label={<span className="text-xs text-muted-foreground">{t('properties.georef.estimateOrigin')}</span>}
                />
              ) : (
                <output className="text-muted-foreground">{t(ground ? 'properties.georef.noHeight' : 'properties.georef.loadingHeight')}</output>
              )}
              {ground && <GroundHeightNote ground={ground} />}
            </div>
          )}
          <LocationMap editable startPicking={!preview.city} initialArea={preview.city ? undefined : preview.area} projectedCRS={preview.crs} mapConversion={preview.conversion}
            coordinateInfo={coordinateInfo} lengthUnitScale={lengthUnitScale} onApplyPosition={apply} onPinChange={setPicked} />
          {preview.city && !picked && (
            <div className="px-3">
              <Button type="button" size="sm" className="w-full" onClick={() => apply({
                easting: preview.conversion.eastings, northing: preview.conversion.northings, terrainHeight: null,
              }, cityHeight)}>{t('properties.georef.placeAt', { city: preview.city.name })}</Button>
            </div>
          )}
          <details className="px-3">
            <summary className="cursor-pointer py-1">{t('properties.georef.exactOrigin')}</summary>
            <form className="space-y-2" onSubmit={event => {
              event.preventDefault();
              const value = (name: string) => {
                const input = event.currentTarget.elements.namedItem(name);
                return input instanceof HTMLInputElement ? input.valueAsNumber : NaN;
              };
              apply({ easting: value('easting'), northing: value('northing'), terrainHeight: null }, value('height'));
            }}>
              {(['easting', 'northing', 'height'] as const).map(field => (
                <label key={field} className="grid grid-cols-2 items-center">
                  {t(field === 'height' ? 'properties.locationMap.elevation' : field === 'easting' ? 'properties.locationMap.easting' : 'properties.locationMap.northing')}
                  <Input type="number" name={field} step="any" required defaultValue={field === 'height' ? cityHeight
                    : preview.city ? preview.conversion[field === 'easting' ? 'eastings' : 'northings'] : undefined} />
                </label>
              ))}
              <Button type="submit" size="sm">{t('common.apply')}</Button>
            </form>
          </details>
        </>
      )}
    </div>
  );
}
