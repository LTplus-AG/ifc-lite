/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MapPin } from 'lucide-react';
import { WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';

export interface CityCoverageLocation {
  name: string;
  lat: number;
  lon: number;
  epsg: number;
  verticalCrs?: string;
}

// The catalog supplies the coverage and layers. These named points offer a
// useful starting map view inside that coverage, including a global example.
const CITY_STARTS = [
  { name: 'Amsterdam', lat: 52.3731, lon: 4.8922, epsg: 28992, providers: ['pdok', '3dbag'] },
  { name: 'Berlin', lat: 52.5163, lon: 13.3777, epsg: 25833, providers: ['berlin'] },
  { name: 'Helsinki', lat: 60.1695, lon: 24.9525, epsg: 3879, providers: ['helsinki'] },
  { name: 'London', lat: 51.5007, lon: -0.1246, epsg: 27700, providers: ['environment-agency'] },
  { name: 'Manhattan', lat: 40.7580, lon: -73.9855, epsg: 32618, providers: ['copernicus', 'overture'] },
  { name: 'Paris', lat: 48.8584, lon: 2.2945, epsg: 2154, providers: ['ign'] },
  { name: 'Vienna', lat: 48.2085, lon: 16.3731, epsg: 31256, providers: ['stadt-wien'] },
  { name: 'Zürich', lat: 47.3769, lon: 8.5417, epsg: 2056, providers: ['swisstopo'] },
];

const DISCOVERABLE_DATASETS = WORLDWIDE_CONTEXT_CATALOG.datasets.filter(dataset =>
  dataset.rights.display === 'allow' && dataset.health !== 'unavailable' && dataset.status !== 'retired' &&
  dataset.coverage.confidence !== 'no-data' && dataset.layers.some(layer => layer === 'terrain' || layer === 'buildings'));

export const CITY_COVERAGE = CITY_STARTS.flatMap(({ name, lat, lon, epsg, providers }) => {
  const datasets = DISCOVERABLE_DATASETS.filter(dataset =>
    providers.includes(dataset.providerId) &&
    dataset.coverage.bounds.some(([west, south, east, north]) =>
      west <= lon && lon <= east && south <= lat && lat <= north));
  const terrain = datasets.find(dataset => dataset.layers.includes('terrain'));
  const buildings = datasets.some(dataset => dataset.layers.includes('buildings') &&
    dataset.frame.verticalCrs !== null && dataset.frame.verticalCrs === terrain?.frame.verticalCrs);
  const location: CityCoverageLocation = { name, lat, lon, epsg, verticalCrs: terrain?.frame.verticalCrs ?? undefined };
  return terrain || buildings ? [{ location, terrain: !!terrain, buildings, global: providers.includes('copernicus') }] : [];
});

const EXAMPLE_PROVIDERS = new Set(CITY_STARTS.flatMap(city => city.providers));
const OTHER_PROVIDER_IDS = [...new Set(DISCOVERABLE_DATASETS.map(dataset => dataset.providerId))]
  .filter(provider => !EXAMPLE_PROVIDERS.has(provider)).sort();

export function CityCoverage({ onPick, query = '' }: { onPick?: (city: CityCoverageLocation) => void; query?: string }) {
  const { t } = useTranslation();
  const term = query.trim().toLowerCase();
  const cities = CITY_COVERAGE.filter(({ location }) =>
    [location.name, String(location.epsg), location.name === 'Manhattan' ? 'New York' : '',
      location.name === 'Paris' ? 'Eiffel Tower' : ''].some(label => label.toLowerCase().includes(term)));
  const providers = OTHER_PROVIDER_IDS.filter(id => id.toLowerCase().includes(term));
  if (!cities.length && !providers.length) return null;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{t('siteContext.cityCoverage.description')}</p>
      <ul className="grid grid-cols-2 gap-1">
        {cities.map(({ location, terrain, buildings, global }) => {
          const layers = global ? t('siteContext.cityCoverage.global') : [
            terrain && t('siteContext.category.terrain'), buildings && t('siteContext.category.buildings'),
          ].filter(Boolean).join(' · ');
          return (
            <li key={location.name} className="min-w-0">
              {onPick ? (
                <Button type="button" variant="outline" size="sm" className="h-auto w-full justify-start whitespace-normal px-2 py-1.5 text-left" onClick={() => onPick(location)}>
                  <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="min-w-0">
                    <span className="block">{location.name}</span>
                    <span className="block text-2xs font-normal text-muted-foreground">{layers}</span>
                    <span className="block text-2xs font-normal text-muted-foreground">
                      {location.verticalCrs ? t('siteContext.cityCoverage.height', { crs: location.verticalCrs }) : t('siteContext.cityCoverage.heightUnknown')}
                    </span>
                  </span>
                </Button>
              ) : (
                <p className="text-xs">{location.name} <span className="text-muted-foreground">· {layers}{location.verticalCrs && ` · ${t('siteContext.cityCoverage.height', { crs: location.verticalCrs })}`}</span></p>
              )}
            </li>
          );
        })}
      </ul>
      {providers.length > 0 && (
        <details open={term ? true : undefined} className="space-y-1">
          <summary className="cursor-pointer text-xs text-muted-foreground">{t('siteContext.cityCoverage.otherSources')}</summary>
          <ul className="space-y-1 text-xs">
            {providers.map(provider => (
              <li key={provider}>
                <span className="font-medium">{provider}</span>
                <ul className="text-muted-foreground">
                  {DISCOVERABLE_DATASETS.filter(dataset => dataset.providerId === provider).map(dataset => {
                    const bounds = dataset.coverage.bounds[0];
                    const epsg = Number(dataset.frame.crs?.match(/^EPSG:(\d+)$/)?.[1]);
                    return (
                      <li key={dataset.datasetId} className="space-y-1">
                        <p>{dataset.quality.geometry} · {dataset.frame.verticalCrs
                          ? t('siteContext.cityCoverage.height', { crs: dataset.frame.verticalCrs }) : t('siteContext.cityCoverage.heightUnknown')}</p>
                        {onPick && bounds && Number.isInteger(epsg) && epsg !== 4326 && (
                          <Button type="button" variant="outline" size="sm" onClick={() => {
                            const [west, south, east, north] = bounds;
                            onPick({ name: provider, lon: (west + east) / 2, lat: (south + north) / 2, epsg,
                              verticalCrs: dataset.frame.verticalCrs ?? undefined });
                          }}>{t('siteContext.cityCoverage.previewArea', { provider })}</Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
