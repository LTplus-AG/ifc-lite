/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '../../i18n/registry.js';
import { isMissingWorkerScript, recoverMissingFile } from '../missing-file.js';
import type { SerializedEntityBlocks } from './entity-block-index.js';
import { isRecoverableClosureLimitMessage, type LookupSides, type SideData } from './sparse-tile-closure.js';
import { scanTransfers } from './unbounded-scan-protocol.js';
import type { MeshResult, TileFrame, TileTask } from './unbounded-sparse-tile.js';

interface Source {
  file: File;
  shadowedRecords?: Blob;
  blocks: SerializedEntityBlocks;
  frame: TileFrame;
  wasmModule: WebAssembly.Module | null;
  scout?: SideData;
}

export type EncodedTile = Omit<MeshResult, 'tile'> & { buffer: ArrayBuffer };
export type MeshRequest =
  | { kind: 'mesh'; task: TileTask; source?: Source }
  | { kind: 'lookupDone'; sides: SideData }
  | { kind: 'lookupError'; message: string; rangeError: boolean };
export type MeshReply =
  | { kind: 'lookup'; ids: Uint32Array }
  | { kind: 'tile'; result: EncodedTile; heapBytes: number }
  | { kind: 'error'; message: string };

interface Slot {
  worker: Worker;
  completed: number;
  fail?: (reason: unknown) => void;
}

/**
 * At most two active jobs and no hidden work queue. The demand scheduler
 * chooses the next tile. Use a separate short-lived pool for the scout.
 * Each lookup must return owned columns, which are transferred to the worker.
 */
export class RecyclingMesherPool {
  private readonly slots = new Set<Slot>();
  private closed = false;

  constructor(private readonly source: Source, private readonly lookup?: LookupSides) {
    if (!source.scout && !lookup) throw new Error('IFC mesher requires an inverse index');
  }

  get available(): number {
    if (this.closed) return 0;
    let free = 2;
    for (const slot of this.slots) if (slot.fail) free--;
    return free;
  }

  private retire(slot: Slot) {
    this.slots.delete(slot);
    slot.worker.terminate();
  }

  async mesh(task: TileTask, signal: AbortSignal): Promise<EncodedTile> {
    signal.throwIfAborted();
    if (!this.available) throw new Error(this.closed ? 'IFC mesher closed' : 'No available IFC mesher');
    const slot: Slot = [...this.slots].find(s => !s.fail) ?? {
      worker: new Worker(new URL('./unbounded-mesher.worker.ts', import.meta.url), { type: 'module' }),
      completed: 0,
    };
    this.slots.add(slot);
    const { worker } = slot;
    return new Promise((resolve, reject) => {
      const finish = () => {
        signal.removeEventListener('abort', abort);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        delete slot.fail;
      };
      const fail = (error: unknown) => {
        if (slot.fail !== fail) return;
        finish();
        this.retire(slot);
        reject(error);
      };
      const abort = () => fail(signal.reason);
      slot.fail = fail;
      signal.addEventListener('abort', abort, { once: true });
      worker.onerror = event => {
        if (!isMissingWorkerScript(event)) { fail(new Error(event.message || 'IFC mesher failed')); return; }
        void recoverMissingFile({ shownByCaller: true });
        fail(new Error(translate('viewerShell.missingFile.message')));
      };
      worker.onmessageerror = () => fail(new Error('Could not deserialize IFC tile'));
      worker.onmessage = ({ data }: MessageEvent<MeshReply>) => {
        if (data.kind === 'error') return fail(new Error(data.message));
        if (data.kind === 'lookup') {
          if (!this.lookup) return fail(new Error('Unexpected lookup during scout'));
          const lookup = this.lookup;
          void Promise.resolve().then(() => lookup(data.ids)).then(sides => {
            if (slot.fail === fail) worker.postMessage({ kind: 'lookupDone', sides } satisfies MeshRequest, scanTransfers(sides));
          }).catch((err: unknown) => {
            if (slot.fail !== fail) return;
            const message = err instanceof Error ? err.message : String(err);
            const isBudget = isRecoverableClosureLimitMessage(message);
            if (isBudget) {
              worker.postMessage({ kind: 'lookupError', message, rangeError: true } satisfies MeshRequest);
            } else {
              fail(err);
            }
          });
          return;
        }
        finish();
        slot.completed++;
        if (slot.completed >= 24 || data.heapBytes > 96 * 1024 * 1024) this.retire(slot);
        resolve(data.result);
      };
      try {
        const request: MeshRequest = slot.completed ? { kind: 'mesh', task } : { kind: 'mesh', task, source: this.source };
        worker.postMessage(request);
      } catch (error) {
        fail(error);
      }
    });
  }

  dispose(): void {
    this.closed = true;
    for (const slot of this.slots) {
      if (slot.fail) slot.fail(new DOMException('IFC mesher cancelled', 'AbortError'));
      else this.retire(slot);
    }
  }
}
