/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcSourceBytes } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { viewerEntityStore } from '@/components/viewer/walk/walkEntityType.js';
import type { SurfaceOptics } from './photoreal-materials.js';
import type { PhotorealVisibility } from './photoreal-scene.js';

const cache = new WeakMap<IfcSourceBytes, ReadonlyMap<number, SurfaceOptics>>();

function decodeOptics(values: Float64Array): ReadonlyMap<number, SurfaceOptics> {
  const optics = new Map<number, SurfaceOptics>();
  const select = (i: number): number | readonly [number, number, number] | undefined =>
    Number.isNaN(values[i]) ? undefined
      : Number.isNaN(values[i + 1]) ? values[i]
      : [values[i], values[i + 1], values[i + 2]];
  for (let i = 0; i + 12 < values.length; i += 13) {
    optics.set(values[i], {
      SurfaceColour: [values[i + 1], values[i + 2], values[i + 3]],
      TransmissionColour: select(i + 4),
      ReflectionColour: select(i + 7),
      DiffuseTransmissionColour: select(i + 10),
    });
  }
  return optics;
}

async function readSource(source: IfcSourceBytes, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./photoreal-optics.worker.ts', import.meta.url), { type: 'module' });
  let onAbort: (() => void) | undefined;
  try {
    const values = await new Promise<Float64Array>((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<{ values: Float64Array } | { error: string }>) => {
        if ('error' in data) reject(new Error(data.error));
        else resolve(data.values);
      };
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage(source.toTransferable());
    });
    cache.set(source, decodeOptics(values));
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}

async function readSources(sources: Set<IfcSourceBytes>, signal: AbortSignal): Promise<void> {
  for (const source of sources) {
    if (!cache.has(source)) await readSource(source, signal);
  }
}

/** Cached sources are ready synchronously, including on visibility-only rebuilds. */
export function loadPhotorealOptics(signal: AbortSignal): Promise<void> | undefined {
  const { models, ifcDataStore } = useViewerStore.getState();
  const sources = new Set<IfcSourceBytes>();
  if (ifcDataStore?.source?.byteLength && !cache.has(ifcDataStore.source)) sources.add(ifcDataStore.source);
  for (const { ifcDataStore: store } of models.values()) {
    if (store?.source?.byteLength && !cache.has(store.source)) sources.add(store.source);
  }
  if (sources.size) return readSources(sources, signal);
}

/** Style ids stay local when the viewer offsets a federated model's entity ids. */
export const lookupPhotorealOptics: NonNullable<PhotorealVisibility['surfaceOptics']> = (expressId, appearanceStyleId) => {
  const source = viewerEntityStore(expressId)?.dataStore.source;
  return source && cache.get(source)?.get(appearanceStyleId);
};
