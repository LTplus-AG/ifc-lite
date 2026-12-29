/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ViewerState } from '@/store';
import { modelSiteLocation } from '@/lib/geo/model-site';

/** A place chosen or resolved in the sun study. `north` is set only when the user entered the place. */
export interface StudySite { latitude: number; longitude: number; north?: number }

/**
 * The sun study's place, when it applies to this model. The study describes the
 * anchor model only: any other model keeps its own site, or the export would
 * write the sky of a different building.
 */
export function radianceStudySite(
  state: Pick<ViewerState, 'anchorModelIdOverride' | 'models' | 'solarManualSite' | 'solarSunInfo'>,
  modelId: string,
): StudySite | null {
  const anchorId = state.anchorModelIdOverride ?? state.models.keys().next().value;
  return modelId === anchorId ? state.solarManualSite ?? state.solarSunInfo : null;
}

export interface RadianceExportSky {
  date: Date;
  /** Absent: neither the study nor the model has a place, and the exporter uses its default. */
  latitude?: number;
  longitude?: number;
  /** Site elevation in metres when exporting the model's own site; omitted for manual overrides. */
  elevation?: number;
  /** Set only for an entered place. Otherwise the exporter reads north from the file, in the frame it writes. */
  northAngle?: number;
}

/** Date, place and north of the sky a Radiance export of this model writes. */
export function radianceExportSky(
  state: Pick<ViewerState, 'anchorModelIdOverride' | 'models' | 'solarManualSite' | 'solarSunInfo' | 'solarDateMs' | 'mutationViews'>,
  modelId: string,
): RadianceExportSky {
  const date = new Date(state.solarDateMs);
  const study = radianceStudySite(state, modelId);
  const store = state.models.get(modelId)?.ifcDataStore;
  const own = store ? modelSiteLocation(store, state.mutationViews.get(modelId)) : null;
  if (study) {
    const isModelOwnPlace =
      !state.solarManualSite &&
      own !== null &&
      Math.abs(study.latitude - own.latitude) < 1e-6 &&
      Math.abs(study.longitude - own.longitude) < 1e-6;
    return {
      date,
      latitude: study.latitude,
      longitude: study.longitude,
      ...(isModelOwnPlace && own.elevation !== undefined ? { elevation: own.elevation } : {}),
      northAngle: study.north,
    };
  }
  return { date, ...own };
}
