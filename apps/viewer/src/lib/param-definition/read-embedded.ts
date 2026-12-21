/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxDataStore } from '@/hooks/ingest/federatedIfcxComposition';
import { oneShotWorkerRun, type OneShotWorkerLike } from '@/lib/workers/one-shot-worker';
import type { ViewerState } from '@/store';
import type { EmbeddedDefinition } from './embedded-definitions.js';

export type EmbeddedResponse = { definitions: EmbeddedDefinition[] } | { error: string };

interface EmbeddedWorker extends OneShotWorkerLike<EmbeddedResponse> {
  postMessage(layers: Uint8Array[], transfer: Transferable[]): void;
}

/** The loaded IFCX stores, once each: the layers of one composition share a store. */
export function ifcxStores({ models, ifcDataStore }: Pick<ViewerState, 'models' | 'ifcDataStore'>): IfcxDataStore[] {
  const stores = new Set([ifcDataStore, ...[...models.values()].map((model) => model.ifcDataStore)]);
  return [...stores].filter((store): store is IfcxDataStore => (store as { schemaVersion?: string } | null)?.schemaVersion === 'IFC5');
}

/** Copies of the bytes: the model keeps its own, and these move to the worker. */
function layerBytes(store: IfcxDataStore): Uint8Array[] {
  return store._federatedBuffers?.map(({ buffer }) => new Uint8Array(buffer.slice(0)))
    ?? [store.source.withMaterialized((bytes) => new Uint8Array(bytes))];
}

const createWorker = (): EmbeddedWorker =>
  new Worker(new URL('./embedded-definitions.worker.ts', import.meta.url), { type: 'module' });

export function readEmbeddedDefinitions(store: IfcxDataStore, signal?: AbortSignal): Promise<EmbeddedDefinition[]> {
  return oneShotWorkerRun<EmbeddedWorker, EmbeddedResponse, EmbeddedDefinition[]>({
    createWorker,
    signal,
    createStartError: (error) => error,
    createCrashError: (event) => new Error(event.message || 'Reading the model stopped'),
    onMessage: (message, { resolve, reject }) => ('error' in message ? reject(new Error(message.error)) : resolve(message.definitions)),
    post: (worker) => {
      const layers = layerBytes(store);
      worker.postMessage(layers, layers.map((layer) => layer.buffer as ArrayBuffer));
    },
  });
}
