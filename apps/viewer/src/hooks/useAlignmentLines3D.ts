/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Always-on extraction of IfcAlignment centerlines for the 3D viewport.
 *
 * IfcAlignment carries its geometry in the `Axis` curve (an IfcAlignmentCurve
 * or IfcPolyline), not a `Representation`, so it never produces a mesh in the
 * streaming batch mesher. Instead of rendering it as a triangulated ribbon —
 * which reads as a thin solid strip — the WASM `parseAlignmentLines` API
 * samples the directrix into a flat 3D line-list in renderer Y-up world space,
 * which we feed to `renderer.setLineOverlay('alignment', …)`. This matches how IfcGrid
 * axes and IfcAnnotation curves render as thin lines.
 *
 * Unlike annotations there is no visibility toggle: alignment lines render
 * whenever a loaded model has alignments. The parse runs once per source and
 * exact RTC frame, and is cached module-globally for compatible consumers.
 */

import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import { buildRenderPointTransform, overlayAlignmentMap, type RenderPointTransform } from '@/lib/model-placement/render-point-transform';
import type { InstancePointMap } from '@ifc-lite/renderer/core';
import { useEffect, useMemo, useState } from 'react';
import { useViewerStore } from '@/store';
import { useShallow } from 'zustand/react/shallow';
import type { IfcDataStore } from '@ifc-lite/parser';
import { sourceKey } from './source-key.js';
import { hasEntityType } from './has-entity-type.js';
import { getOverlaySourceForWorker, parseOverlayLines } from '@/lib/overlay-parse';
import { overlayRtcContextFor } from '@/lib/overlay-parse/rtc-context';
import type { RtcFrame } from '@ifc-lite/geometry';
import { anchorWorldLineVertices, type RendererLineVertices } from '@/lib/renderer/line-overlay-rte';

const EMPTY_F32 = new Float32Array(0);

/** Renderer-owned local line payload, partitioned when a span exceeds 8,192m. */
export type AlignmentLines3D = RendererLineVertices;

// ─── Shared parse cache ──────────────────────────────────────────────────────
// One WASM walk per source/frame pair; cached so compatible re-renders and
// federated views don't re-parse.
const PARSE_CACHE = new Map<string, Float32Array>();
const PARSE_INFLIGHT = new Map<string, Promise<void>>();

type CacheListener = () => void;
const CACHE_LISTENERS = new Set<CacheListener>();
function notifyCacheChange(): void {
  for (const fn of CACHE_LISTENERS) fn();
}

async function parseAlignmentLinesFor(
  store: IfcDataStore,
  frame?: RtcFrame,
): Promise<Float32Array> {
  const source = store.source;
  if (!source || source.byteLength === 0) return EMPTY_F32;
  // Most models (all buildings) have no alignments. Skip the full-source WASM
  // scan — it copies the entire IFC source into the WASM heap on the main thread
  // just to find none (~0.5s on a 170MB file).
  if (!hasEntityType(store, 'IfcAlignment', 'IfcAlignmentCurve')) return EMPTY_F32;
  // Off the main thread (#2183): this decodes the whole source and grows a
  // WASM heap that never shrinks. See lib/overlay-parse.
  // Include IFCGRID so IFC2x3/IFC4 IfcGridPlacement alignments resolve their owning grid frame.
  const rawSource = getOverlaySourceForWorker(store, source, frame !== undefined, {
    rootTypes: ['IFCALIGNMENT', 'IFCALIGNMENTCURVE', 'IFCGRID'],
  });
  const workerSource = rawSource instanceof Promise ? await rawSource : rawSource;
  const verts = await parseOverlayLines('alignment-lines', workerSource, frame);
  return verts.length > 0 ? verts : EMPTY_F32;
}

function ensureParseFor(stores: IfcDataStore[]): void {
  for (const store of stores) {
    const rtc = overlayRtcContextFor(store);
    if (rtc.mode === 'pending') continue;
    const source = sourceKey(store);
    if (!source) continue;
    const key = `${source}|${rtc.key}`;
    if (PARSE_CACHE.has(key)) continue;
    if (PARSE_INFLIGHT.has(key)) continue;

    const promise = (async () => {
      try {
        const verts = await parseAlignmentLinesFor(store, rtc.frame);
        PARSE_CACHE.set(key, verts);
        notifyCacheChange();
      } catch (error) {
        // Cache empty on failure so we don't retry a doomed parse every tick.
        console.warn('[useAlignmentLines3D] parse failed:', error);
        PARSE_CACHE.set(key, EMPTY_F32);
        notifyCacheChange();
      } finally {
        PARSE_INFLIGHT.delete(key);
      }
    })();
    PARSE_INFLIGHT.set(key, promise);
  }
}

/** Read the active store set from the viewer store. Federation-aware. */
function useActiveStores(): { id: string; store: IfcDataStore; alignmentMap?: InstancePointMap }[] {
  const { models, ifcDataStore, geometryResult, loading } = useViewerStore(
    useShallow((s) => ({
      models: s.models,
      ifcDataStore: s.ifcDataStore,
      geometryResult: s.geometryResult,
      loading: s.loading,
    })),
  );
  return useMemo(() => {
    const out: { id: string; store: IfcDataStore; alignmentMap?: InstancePointMap }[] = [];
    if (models.size > 0) {
      for (const [id, m] of models) if (m.ifcDataStore) out.push({ id, store: m.ifcDataStore, alignmentMap: overlayAlignmentMap(m) });
    } else if (ifcDataStore) {
      out.push({ id: '', store: ifcDataStore });
    }
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a settled load or RTC frame must hand the parse effect a new array, or a store it skipped as pending is never parsed
  }, [models, ifcDataStore, geometryResult, loading]);
}

/**
 * Sample every loaded model's IfcAlignment centerlines into a single flat
 * `[x0,y0,z0, x1,y1,z1, …]` line-list in renderer world space (Y-up,
 * RTC-subtracted, metres). Returns a stable empty array when no model carries
 * an alignment. Always parses (no toggle) — see the file header.
 */
export function useAlignmentLines3D(): AlignmentLines3D {
  const stores = useActiveStores();
  const placement = useViewerStore((state) => state.modelPlacement);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    ensureParseFor(stores.map(({ store }) => store));
    const listener: CacheListener = () => setVersion((v) => v + 1);
    CACHE_LISTENERS.add(listener);
    return () => {
      CACHE_LISTENERS.delete(listener);
    };
  }, [stores]);

  return useMemo(() => {
    void version; // depend on parse-completion ticks
    const arrays: { vertices: Float32Array; transform: RenderPointTransform | null }[] = [];
    let total = 0;
    for (const { id, store, alignmentMap } of stores) {
      const rtc = overlayRtcContextFor(store);
      if (rtc.mode === 'pending') continue;
      const source = sourceKey(store);
      if (!source) continue;
      const key = `${source}|${rtc.key}`;
      const cached = PARSE_CACHE.get(key);
      if (cached && cached.length > 0) {
        const transform = buildRenderPointTransform({
          alignmentMap,
          rotation: placementFor(placement, id).rotation,
          translation: displayedTranslation(placement, id),
        });
        arrays.push({ vertices: cached, transform });
        total += cached.length;
      }
    }
    if (total === 0) return EMPTY_F32;
    // Anchor all source frames before Float32 materialisation. A conditional
    // world-f32 fast path would reintroduce a precision cliff above the 8,192m
    // normal-site envelope. Source deltas are subtracted in f64 so a 15.625 mm
    // placement residual survives the line upload. A camera cannot render
    // arbitrarily separated sources in one RTE frame, and the renderer
    // deliberately rejects such an invalid frame.
    const world: number[] = [];
    for (const { vertices, transform } of arrays) {
      if (!transform) {
        for (let i = 0; i < vertices.length; i++) world.push(vertices[i]);
        continue;
      }
      for (let i = 0; i + 5 < vertices.length; i += 6) {
        const a = transform(vertices[i], vertices[i + 1], vertices[i + 2]);
        const b = transform(vertices[i + 3], vertices[i + 4], vertices[i + 5]);
        if (!a || !b) continue;
        world.push(a[0], a[1], a[2], b[0], b[1], b[2]);
      }
    }
    if (world.length === 0) return EMPTY_F32;
    const directLocal = world.every((coordinate) => Math.abs(coordinate) <= 8_192)
      && world.every((coordinate, index) => index % 6 < 3
        || Math.abs(coordinate - world[index - 3]) <= 8_192);
    if (directLocal) return new Float32Array(world);
    return anchorWorldLineVertices(world);
  }, [stores, version, placement]);
}
