// SPDX-License-Identifier: MPL-2.0
import type { IfcxDataStore } from '../../hooks/ingest/federatedIfcxComposition.js';
import { maxLayers, type Result, type Side } from './pair.js';

export interface Preview {
  committed: string;
  file: string;
  count?: number;
  delta?: string;
  presentation: Result['presentation'];
}
export function readProduct(store: IfcxDataStore): string[] | undefined {
  const buffers = store._federatedBuffers;
  if (buffers && (buffers.length > maxLayers || buffers.some((b) => b.buffer.byteLength > 262144))) return;
  if (!buffers && (!store.source || store.source.byteLength > 262144)) return;
  const decoder = new TextDecoder();
  const layers = buffers?.map((b) => decoder.decode(b.buffer)) ?? [
    store.source.withMaterialized((bytes) => decoder.decode(bytes)),
  ];
  if (layers[0]?.startsWith('{"header":{"id":"portable-silencers",')) return layers;
}

export class PreviewClient {
  private worker?: Worker;
  private serial = 0;
  private unavailableUntil = 0;
  private pending?: { reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
  constructor(
    private readonly create = () =>
      new Worker(new URL('./product.worker.ts', import.meta.url), { type: 'module' }),
  ) {}
  private failed(reason: string) {
    this.unavailableUntil = Date.now() + 30000;
    this.stop(reason);
  }
  stop(reason = 'Superseded') {
    this.serial++;
    clearTimeout(this.pending?.timer);
    this.pending?.reject(new Error(reason));
    this.pending = undefined;
    this.worker?.terminate();
    this.worker = undefined;
  }
  request(layers: string[], side: Side, n?: number): Promise<Preview> {
    if (this.pending) this.stop();
    if (Date.now() < this.unavailableUntil)
      return Promise.reject(new Error('Evaluator cooling down. Retry in 30 seconds.'));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      this.pending = { reject, timer: setTimeout(() => this.failed('Product evaluation timed out'), 15000) };
      try {
        const worker = (this.worker ??= this.create());
        worker.onerror = () => {
          if (id === this.serial) this.failed('Product evaluator unavailable');
        };
        worker.onmessage = ({ data }) => {
          if (id !== this.serial || data?.id !== id) return;
          clearTimeout(this.pending?.timer);
          this.pending = undefined;
          if (data.error) reject(new Error(data.error));
          else if (
            !Array.isArray(data.result?.presentation?.records?.representations?.Body) ||
            !data.result.presentation.derived ||
            !data.result.presentation.checks ||
            typeof data.result.committed !== 'string' ||
            typeof data.result.file !== 'string' ||
            (n !== undefined && typeof data.result.delta !== 'string')
          )
            reject(new Error('Invalid evaluation'));
          else resolve(data.result);
        };
        worker.postMessage({ id, layers, side, n });
      } catch (error) {
        this.failed(error instanceof Error ? error.message : 'Failed to start evaluation');
      }
    });
  }
}

export function sameStack(a: string[] | undefined, b: string[]) {
  return a?.length === b.length && a.every((s, i) => s === b[i]);
}
export function files(layers: string[]) {
  return layers.map(
    (s, i) => new File([s], i ? 'edit-' + i + '.ifcx' : 'silencers.ifcx', { type: 'application/json' }),
  );
}
