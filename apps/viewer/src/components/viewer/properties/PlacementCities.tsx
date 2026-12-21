/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MapPin } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface PlacementCity {
  name: string;
  alias?: string;
  lat: number;
  lon: number;
  epsg: number;
}

// Starting views for navigation. A shortcut does not imply data coverage.
export const PLACEMENT_CITIES: readonly PlacementCity[] = [
  { name: 'Amsterdam', lat: 52.3731, lon: 4.8922, epsg: 28992 },
  { name: 'Berlin', lat: 52.5163, lon: 13.3777, epsg: 25833 },
  { name: 'Helsinki', lat: 60.1695, lon: 24.9525, epsg: 3879 },
  { name: 'London', lat: 51.5007, lon: -0.1246, epsg: 27700 },
  { name: 'Manhattan', alias: 'New York', lat: 40.7580, lon: -73.9855, epsg: 32618 },
  { name: 'Paris', alias: 'Eiffel Tower', lat: 48.8584, lon: 2.2945, epsg: 2154 },
  { name: 'Vienna', lat: 48.2085, lon: 16.3731, epsg: 31256 },
  { name: 'Zürich', lat: 47.3769, lon: 8.5417, epsg: 2056 },
];

function epsgCode(city: PlacementCity) {
  return `EPSG:${city.epsg}`;
}

function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

export function PlacementCities({ query, onPick }: { query: string; onPick: (city: PlacementCity) => void }) {
  const term = normalize(query);
  const cities = PLACEMENT_CITIES.filter(city =>
    [city.name, city.alias ?? '', epsgCode(city)].some(label => normalize(label).includes(term)));
  if (!cities.length) return null;
  return (
    <ul className="grid grid-cols-2 gap-1">
      {cities.map(city => (
        <li key={city.name} className="min-w-0">
          <Button type="button" variant="outline" size="sm" className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left"
            onClick={() => onPick(city)}>
            <MapPin aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{city.name}
              <span className="block text-2xs font-normal text-muted-foreground">{epsgCode(city)}</span>
            </span>
          </Button>
        </li>
      ))}
    </ul>
  );
}
