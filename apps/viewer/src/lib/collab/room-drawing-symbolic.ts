/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore, IfcSourceBytes } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { getWholeSourceForWorker, parseSymbolicFlatWithOutcome } from '@/lib/overlay-parse';
import type { FlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';
import { buildSymbolicDrawingLines } from '@/lib/overlay-parse/symbolic-drawing-lines';
import { tagGridAxisLines } from '@/lib/overlay-parse/grid-axes-from-flat';
import { placeMutatedSymbolic, placementMutationKey } from '@/lib/model-placement/symbolic-placement-transform';
import { getLegacySourceMutationView } from '@/sdk/adapters/model-compat';
import { useViewerStore } from '@/store';
import { placeRoomSymbolic, roomSymbolicSource } from './room-symbolic-source';
import {
  overlayRtcContextFor,
  overlayRtcContextForFrame,
  type OverlayRtcContext,
} from '@/lib/overlay-parse/rtc-context';

const STORE_IDENTITIES = new WeakMap<object, number>();
let nextStoreIdentity = 1;
const BASE_DRAWING_FLAT_CACHE = new WeakMap<object, Map<string, FlatSymbolic>>();

export function drawingStoreIdentity(store: object | null | undefined): string {
  if (!store) return '';
  let id = STORE_IDENTITIES.get(store);
  if (id === undefined) {
    id = nextStoreIdentity++;
    STORE_IDENTITIES.set(store, id);
  }
  return String(id);
}

export function mutationViewForStore(store: object): MutablePropertyView | null {
  const state = useViewerStore.getState();
  for (const [modelId, model] of state.models) {
    if (model.ifcDataStore === store) return state.mutationViews.get(modelId) ?? null;
  }
  if (state.ifcDataStore === store) return getLegacySourceMutationView(state);
  return null;
}

async function cachedBaseDrawingFlat(
  source: IfcSourceBytes,
  rtc: Exclude<OverlayRtcContext, { mode: 'pending' }>,
): Promise<{ kind: 'success' | 'failure'; flat: FlatSymbolic }> {
  const byKey = BASE_DRAWING_FLAT_CACHE.get(source);
  const cached = byKey?.get(rtc.key);
  if (cached) return { kind: 'success', flat: cached };
  const outcome = await parseSymbolicFlatWithOutcome(
    getWholeSourceForWorker({ source }),
    false,
    'all',
    rtc.frame,
  );
  if (outcome.kind === 'success') {
    let entries = byKey;
    if (!entries) {
      entries = new Map();
      BASE_DRAWING_FLAT_CACHE.set(source, entries);
    }
    entries.set(rtc.key, outcome.flat);
  }
  return outcome;
}

/** Parse native symbolic rows for the current room or mutated local binding into 2D drawing lines. */
export async function roomDrawingSymbolic(
  store: { source: IfcSourceBytes },
  rtc: OverlayRtcContext = roomDrawingRtcContext(store),
) {
  const roomSource = roomSymbolicSource(store);
  if (rtc.mode === 'pending') {
    throw new Error('RTC frame is still pending');
  }
  const outcome = await cachedBaseDrawingFlat(roomSource?.source ?? store.source, rtc);
  let flat = outcome.flat;
  if (roomSource) {
    flat = placeRoomSymbolic(flat, roomSource, rtc.mode === 'explicit' ? rtc.frame : undefined);
  } else {
    const view = mutationViewForStore(store);
    if (view) {
      flat = placeMutatedSymbolic(flat, store as IfcDataStore, view, rtc.mode === 'explicit' ? rtc.frame : undefined);
    }
  }
  const drawing = buildSymbolicDrawingLines(flat, 0);
  tagGridAxisLines(flat, drawing.lines);
  return { ...drawing, complete: outcome.kind === 'success' };
}

/** Snapshot the source/frame authority once for both a drawing key and parse. */
export function roomDrawingRtcContext(store: object): OverlayRtcContext {
  const roomSource = roomSymbolicSource(store);
  return roomSource
    ? overlayRtcContextForFrame(roomSource.rtcFrame)
    : overlayRtcContextFor(store);
}

/** Stable drawing-cache identity including the exact producer frame and placement edits. */
export function roomDrawingContextKey(
  store: object,
  rtc: OverlayRtcContext = roomDrawingRtcContext(store),
): string | null {
  const roomSource = roomSymbolicSource(store);
  if (roomSource) {
    // Placement/owner bindings live on RoomSymbolicSource, not its portable
    // byte source. A reconstructed binding may reuse the bytes but must not
    // reuse drawing lines placed for the previous binding.
    return `${drawingStoreIdentity(roomSource)}|${rtc.mode === 'pending' ? 'standalone' : rtc.key}`;
  }
  if (rtc.mode === 'pending') return null;
  const pm = placementMutationKey(store as IfcDataStore, mutationViewForStore(store));
  return pm === '0'
    ? `${drawingStoreIdentity(store)}|${rtc.key}`
    : `${drawingStoreIdentity(store)}|${rtc.key}|pm:${pm}`;
}
