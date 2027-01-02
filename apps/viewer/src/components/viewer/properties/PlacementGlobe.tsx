/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useRef, useState } from 'react';
import { Earth, MapPin, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled } from '@/lib/features';
import { useViewerStore } from '@/store';
import { showsGoogleMaps } from '@/store/slices/cesiumSlice';
import { probeMapWebglSupport } from '@/lib/geo/map-webgl-support';
import type { LatLon } from '@/lib/geo/reproject';
import type { GeocodeResult } from './location-map-geocode';
import { insideArea, projectSite, type GlobeProject, type GlobeSite } from './globe-site';
import type { GroundPick, PlacementScene } from './placement-globe-scene';
import { GROUND_HEIGHT_TIMEOUT_MS, type GroundHeight } from '@/lib/geo/ground-height';
import { GroundHeightNote } from './ground-height-note';

type Props = GlobeProject & { onApply: (site: GlobeSite) => void };
type Status = 'loading' | 'ready' | 'locating' | 'outside' | 'failed' | 'pinOnly' | 'preview'
  | Extract<GroundHeight, { ok: false }>;

function GlobeContents(props: Props) {
  const { t } = useTranslation();
  const project = useRef(props).current;
  const city = project.city;
  const scene = useRef<PlacementScene | null>(null);
  const version = useRef(0);
  const searchVersion = useRef(0);
  /** Stops the terrain requests of the pin being placed. */
  const reads = useRef<AbortController>(null);
  const [site, setSite] = useState<GlobeSite>();
  const [status, setStatus] = useState<Status>('loading');
  const [results, setResults] = useState<GeocodeResult[]>();
  const [warning, setWarning] = useState(false);
  const [searching, setSearching] = useState(false);

  async function pick(point: LatLon, forceFlight = false, refine?: GroundPick) {
    const globe = scene.current;
    if (!globe) return;
    const request = ++version.current;
    reads.current?.abort();
    ++searchVersion.current;
    setSearching(false);
    setResults(undefined);
    setSite(undefined);
    if (!insideArea(point, project.area)) {
      globe.clear();
      setStatus('outside');
      return;
    }
    setStatus('locating');
    const fly = forceFlight || !globe.near();
    const read = new AbortController();
    reads.current = read;
    // A pick can read the ground twice, under the click and under the pin; one limit covers both.
    const signal = AbortSignal.any([read.signal, AbortSignal.timeout(GROUND_HEIGHT_TIMEOUT_MS)]);
    try {
      // Invalidate the old pin before waiting for terrain, so Apply cannot
      // save the previous location while an oblique pick is resolving.
      const contact = await refine?.(signal);
      if (request !== version.current) return;
      const next = await projectSite(contact ?? point, project, signal);
      if (request !== version.current) return;
      if (!next) {
        globe.clear();
        setStatus('outside');
        return;
      }
      // The ray intersects a plane sampled under the click, which can be far
      // from the refined pin. Only the pin's own height can anchor this pick.
      if (refine && !next.ground.ok) {
        globe.clear();
        setStatus(next.ground);
        return;
      }
      setSite(next);
      const shown = await globe.preview(next, fly);
      if (request === version.current) setStatus(shown ? 'preview' : 'pinOnly');
    } catch (error) {
      console.warn('[placement] Globe preview failed', error);
      if (request !== version.current) return;
      globe.clear();
      setSite(undefined);
      setStatus('failed');
    }
  }
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const mountScene = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    let retired = false;
    void import('./placement-globe-scene').then(async ({ openPlacementGlobe }) => {
      if (retired) return;
      const globe = await openPlacementGlobe(element, project, (p, refine) => pickRef.current(p, false, refine),
        () => retired, () => { if (!retired) setWarning(true); });
      if (!globe) return;
      if (retired) { globe.dispose(); return; }
      scene.current = globe;
      setStatus('ready');
      if (project.city) pickRef.current(project.city, true);
    }).catch(error => {
      console.warn('[placement] Could not open globe', error);
      if (!retired) setStatus('failed');
    });
    return () => {
      retired = true;
      ++version.current;
      reads.current?.abort();
      ++searchVersion.current;
      scene.current?.dispose();
      scene.current = null;
    };
  }, [project]);

  return (
    <DialogContent viewportBounds="both" className="flex h-dvh max-w-none flex-col gap-0 overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 pr-12">
        <div>
          <DialogTitle className="flex items-center gap-2 text-base"><Earth className="size-4" />
            {t('properties.globe.title')} · {project.crs.name}
          </DialogTitle>
          <DialogDescription className="text-xs">{t('properties.globe.help')}</DialogDescription>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={() => scene.current?.region()}>{t('properties.globe.region')}</Button>
          {city && <Button size="sm" variant="outline" onClick={() => pick(city, true)}>{city.name}</Button>}
          <Button size="sm" variant="outline" disabled={!site} onClick={() => {
            const globe = scene.current;
            if (globe && site) globe.fly(site.point, globe.range, site.ground.ok ? site.ground.height : 0);
          }}><MapPin />{t('properties.globe.site')}</Button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0" ref={mountScene} />
        <div className="absolute inset-x-3 top-3 max-w-sm rounded-md border bg-background p-1 shadow-md">
          <form className="flex gap-1" onSubmit={event => {
            event.preventDefault();
            const input = event.currentTarget.elements.namedItem('place');
            const globe = scene.current;
            if (!globe || !(input instanceof HTMLInputElement) || !input.value.trim()) return;
            const request = ++searchVersion.current;
            setSearching(true);
            void globe.search(input.value).catch(error => {
              console.warn('[placement] Address lookup failed', error);
              return [];
            }).then(hits => {
              if (request !== searchVersion.current) return;
              setResults(hits);
              setSearching(false);
            });
          }}>
            <Input name="place" placeholder={t('properties.locationMap.searchPlaceholder')} aria-label={t('properties.locationMap.searchTooltip')}
              className="h-8" onChange={() => { ++searchVersion.current; setSearching(false); setResults(undefined); }} />
            <Button type="submit" size="sm" disabled={searching || !scene.current} aria-label={t('properties.locationMap.searchTooltip')}><Search /></Button>
          </form>
          {results?.map(hit => <Button key={hit.display_name} variant="ghost" size="sm" className="h-auto w-full justify-start whitespace-normal text-left"
            onClick={() => pick(hit, true)}>{hit.display_name}</Button>)}
          {results?.length === 0 && <output className="block p-2 text-xs">{t('properties.globe.noResults')}</output>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
        <div className="space-y-1">
          {typeof status === 'string'
            ? <output className="block">{t(`properties.globe.${status}`)}</output>
            : <GroundHeightNote ground={status} />}
          {warning && <p>{t('properties.globe.noTiles')}</p>}
          {site && <p className="font-mono tabular-nums">
            {t('properties.globe.coordinates', {
              lat: site.point.lat.toFixed(6), lon: site.point.lon.toFixed(6),
              east: site.draft.eastings.toFixed(3), north: site.draft.northings.toFixed(3),
              height: site.draft.orthogonalHeight.toFixed(3), unit: project.crs.mapUnit ?? '',
            })} · {site.ground.ok
              ? t('properties.globe.ground', { value: site.ground.height.toFixed(1) }) : t('properties.globe.noTerrain')}
          </p>}
          {site && <GroundHeightNote ground={site.ground} />}
        </div>
        <Button disabled={!site || status === 'locating'} onClick={() => site && props.onApply(site)}>{t('properties.globe.apply')}</Button>
      </div>
    </DialogContent>
  );
}

export function PlacementGlobe(props: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const openGlobe = useCallback(() => {
    if (probeMapWebglSupport().supported) setOpen(true);
    else setUnsupported(true);
  }, []);
  const autoOpen = useCallback((button: HTMLButtonElement | null) => {
    if (button) openGlobe();
  }, [openGlobe]);
  // Google Maps may not be shown beside another map.
  const google = useViewerStore(showsGoogleMaps);
  if (!isFeatureEnabled('privacy.third-party') || unsupported || google) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <div className="px-3">
        <Button size="sm" className="w-full" ref={autoOpen} onClick={openGlobe}><Earth />{t('properties.globe.title')}</Button>
      </div>
      {open && <GlobeContents {...props} />}
    </Dialog>
  );
}
