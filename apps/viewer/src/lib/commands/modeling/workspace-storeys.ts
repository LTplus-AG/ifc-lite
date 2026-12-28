/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The storeys the Model workspace can draw on (charter #6232, M2): per
 * editable model, bottom to top, with the live (authored) elevation and the
 * height its placement puts it at (#15348). The storey chip, its picker and PageUp / PageDown all read this one list.
 */

import type { Refusal } from '@/lib/refusal';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { derivedState } from '@/lib/derived-state';
import type { ViewerState } from '@/store';
import { effectiveStoreyElevation, effectiveStoreyIds } from '@/lib/commands/modeling/effective-storeys';
import { placedStoreyHeights, storeyRtcZ } from '@/lib/geo/storey-heights';
import { effectiveTreeEntityName } from '@/components/viewer/hierarchy/effectiveTreeEntityName';
import { resolveWorkplane } from './registry.js';

export interface WorkspaceStorey {
  readonly modelId: string;
  readonly expressId: number;
  readonly name: string;
  /** `IfcBuildingStorey.Elevation` in metres, as authored this session: the value to show, not to measure with. */
  readonly elevation: number;
  /** World height of the floor in metres (#15348); null for a relative Elevation without a datum. */
  readonly placedHeight: number | null;
}

/** The height to order and measure storeys of one model by, in metres. */
export const storeyHeight = (storey: Pick<WorkspaceStorey, 'elevation' | 'placedHeight'>): number => storey.placedHeight ?? storey.elevation;

/** Metres from the floor of `from` up to the floor of `to`. */
export const storeyRise = (from: WorkspaceStorey, to: WorkspaceStorey): number => storeyHeight(to) - storeyHeight(from);

/** Heights compared to the micrometre, so rounding in a placement chain cannot order two level storeys. */
const heightKey = (storey: WorkspaceStorey): number => Math.round(storeyHeight(storey) * 1e6);

/** Floors up to this many micrometres (5 cm) apart are level: the storeys of two buildings, say, not one above the other. */
const LEVEL_FLOORS = 50_000;

/** The next storey higher than `from`, in `storeys` lowest first. A floor level with it is passed over. */
export const storeyAbove = (storeys: readonly WorkspaceStorey[], from: WorkspaceStorey): WorkspaceStorey | undefined =>
  storeys.find((storey) => heightKey(storey) - heightKey(from) > LEVEL_FLOORS);

/** A model's storeys, lowest first. */
export function modelStoreys(s: Pick<ViewerState, 'models' | 'mutationViews'>, modelId: string): WorkspaceStorey[] {
  const model = s.models.get(modelId), store = model?.ifcDataStore;
  if (!store) return [];
  const view = s.mutationViews.get(modelId), rtcZ = storeyRtcZ(model);
  const derive = (view: MutablePropertyView | undefined) => {
    const elevations = new Map(effectiveStoreyIds(store, view).map((id) => [id, effectiveStoreyElevation(store, view, id)]));
    const heights = placedStoreyHeights(store, view, elevations, rtcZ);
    return [...elevations]
      .map(([expressId, elevation]): WorkspaceStorey => ({
        modelId,
        expressId,
        // The live Name: a storey renamed or added this session reads as it is now (#9013).
        name: effectiveTreeEntityName(store, view, expressId),
        elevation,
        placedHeight: heights.get(expressId) ?? null,
      }))
      .sort((a, b) => heightKey(a) - heightKey(b) || a.elevation - b.elevation || a.expressId - b.expressId);
  };
  return view ? derivedState(store, view, `storeys:${modelId}:${rtcZ}`, derive) : derive(view);
}

/** Models the workspace can open on: the ones carrying parsed IFC data. */
export function editableModels(s: ViewerState): { id: string; name: string }[] {
  return [...s.models.entries()]
    .filter(([, model]) => model.ifcDataStore != null)
    .map(([id, model]) => ({ id, name: model.name }));
}

/** Move the session one storey up (+1) or down (−1); false at either end. */
export function stepSessionStorey(s: ViewerState, direction: 1 | -1): boolean {
  const session = s.session;
  if (!session) return false;
  const storeys = modelStoreys(s, session.modelId);
  const at = storeys.findIndex((storey) => storey.expressId === session.storeyId);
  const next = storeys[at + direction];
  if (at < 0 || !next) return false;
  s.setSessionStorey(next.expressId);
  return true;
}

/** Why the session cannot draw right now, or null when it can. */
export type WorkplaneBlock = { kind: 'noStorey' } | ({ kind: 'refused' } & Refusal) | null;

export function sessionWorkplaneBlock(s: ViewerState): WorkplaneBlock {
  const session = s.session;
  if (!session?.workplane) return { kind: 'noStorey' };
  const plane = resolveWorkplane(s, session.modelId, session.workplane);
  return 'refused' in plane ? { kind: 'refused', ...plane.refused } : null;
}
