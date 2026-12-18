/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { Spinner } from '@/components/ui/spinner';

/** One height for the map, its loading state and its fallback, so the panel does not jump between them. */
export const LOCATION_MAP_HEIGHT = 'h-45 min-h-45';

export function LocationMapWaiting({ label }: { label: string }) {
  return (
    <output className={`flex items-center justify-center bg-muted ${LOCATION_MAP_HEIGHT}`}>
      <Spinner size="md" className="text-muted-foreground" />
      <span className="text-xs text-muted-foreground ml-2">{label}</span>
    </output>
  );
}
