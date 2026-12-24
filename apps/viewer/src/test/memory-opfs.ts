/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The streaming storage worker without a browser: real dispatcher and session on files in memory. */

import { OpfsStorageClient } from '../lib/unbounded/opfs-storage-client.js';
import { signsOfLife, wrapBrowserDir, type OpfsStorageHost, type SignOfLife } from '../lib/unbounded/opfs-storage-host.js';
import { OpfsStorageController, type UnboundedManifest } from '../lib/unbounded/opfs-storage-session.js';
import { createSerializedOpfsDispatcher, type OpfsWorkerRequest } from '../lib/unbounded/opfs-worker-dispatch.js';
import type { SyncAccessHandleLike } from '../lib/unbounded/sorted-run-table.js';

const named = (name: string, message: string) => Object.assign(new Error(message), { name });
const bytesOf = (b: ArrayBuffer | ArrayBufferView) =>
  b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

/** Files shared by every tab. As in the browser, an open file is locked for everyone else, and a write is on disk at once. */
export class MemoryOpfs {
  readonly files = new Map<string, Uint8Array>();
  private readonly locks = new Map<string, object>();
  /** Called with each open; a returned promise delays it, for ever if it never settles. */
  onOpen?: (name: string) => Promise<void> | void;
  /** The same for each file read without opening it. */
  onRead?: (name: string) => Promise<void> | void;
  /** Size at which a tile segment is out of space. */
  segmentQuota = Infinity;
  /**
   * The browser dropped the site's files, as measured in Chrome 159 (#14704). `normal`: open files go on being read
   * and written, but `close()` never returns. `private`: open files fail. New files fail in both.
   */
  dropped?: 'normal' | 'private';
  /** Called when `close()` does not return: that worker is stuck. */
  onStuck?: (owner: object) => void;
  /** What a write reports instead of its length, as when it is cut short. */
  onWrite?: (name: string, bytes: number) => number | undefined;
  /** When a file was last changed, if not just now. */
  readonly changedAt = new Map<string, number>();
  /** Called after each step that changed a file. */
  onChange?: (name: string) => void;

  release(owner: object): void {
    for (const [name, holder] of this.locks) if (holder === owner) this.locks.delete(name);
  }

  private requireFolder(): void {
    if (this.dropped) throw named('NotFoundError', 'A requested file or directory could not be found at the time an operation was processed.');
  }

  private async open(owner: object, name: string): Promise<SyncAccessHandleLike> {
    await this.onOpen?.(name);
    this.requireFolder();
    if (this.locks.has(name)) throw named('NoModificationAllowedError', `${name} is locked`);
    this.locks.set(name, owner);
    if (!this.files.has(name)) this.files.set(name, new Uint8Array());
    const read = () => {
      if (this.dropped === 'private') throw named('InvalidStateError', 'getSize failed');
      return this.files.get(name) ?? new Uint8Array();
    };
    const store = (next: Uint8Array) => { this.files.set(name, next); this.onChange?.(name); };
    return {
      getSize: () => read().byteLength,
      read: (target, options) => {
        const from = read().subarray(options?.at ?? 0);
        const into = bytesOf(target);
        const count = Math.min(from.byteLength, into.byteLength);
        into.set(from.subarray(0, count));
        return count;
      },
      write: (source, options) => {
        const at = options?.at ?? 0;
        const src = bytesOf(source), reported = this.onWrite?.(name, src.byteLength);
        if (reported !== undefined) return reported;
        if (name.startsWith('tiles_cache_') && at + src.byteLength > this.segmentQuota) throw named('QuotaExceededError', `${name} is full`);
        const next = new Uint8Array(Math.max(read().byteLength, at + src.byteLength));
        next.set(read());
        next.set(src, at);
        store(next);
        return src.byteLength;
      },
      truncate: (size) => {
        const next = new Uint8Array(size);
        next.set(read().subarray(0, size));
        store(next);
      },
      flush: () => {},
      close: () => { if (this.dropped === 'normal') this.onStuck?.(owner); if (this.locks.get(name) === owner) this.locks.delete(name); },
    };
  }

  /** The part of the browser's folder that the storage worker uses. */
  folder(owner: object): FileSystemDirectoryHandle {
    const require = (name: string) => {
      this.requireFolder();
      if (!this.files.has(name)) throw named('NotFoundError', `${name} does not exist`);
    };
    const { files } = this;
    const getFileHandle = async (name: string, options?: { create?: boolean }) => {
      if (!options?.create) require(name);
      return {
        createSyncAccessHandle: () => this.open(owner, name),
        getFile: async () => {
          await this.onRead?.(name);
          require(name);
          return new File([files.get(name)!.slice()], name, { lastModified: this.changedAt.get(name) ?? Date.now() });
        },
      };
    };
    return {
      async *entries() { for (const name of [...files.keys()]) yield [name, { kind: 'file', getFile: async () => (await getFileHandle(name)).getFile() }]; },
      getDirectoryHandle: async () => this.folder(owner),
      getFileHandle,
      removeEntry: async (name: string) => {
        require(name);
        if (this.locks.has(name)) throw named('NoModificationAllowedError', `${name} is locked`);
        this.files.delete(name);
      },
    } as unknown as FileSystemDirectoryHandle;
  }

  host(owner: object, alive?: SignOfLife): OpfsStorageHost {
    const dir = wrapBrowserDir(this.folder(owner), alive);
    return {
      makeRoom: async () => {},
      makeRoomAfterScan: async () => {},
      trim: async () => {},
      markUsed: async () => {},
      getKeyDir: async () => dir,
      folderFor: key => key,
      probeSyncAccessHandle: async () => ({ supported: true }),
    };
  }
}

type StorageWorker = NonNullable<ConstructorParameters<typeof OpfsStorageClient>[1]>;

/** One storage worker. `terminate()` frees its files, like closing the tab. */
export class MemoryStorageWorker implements StorageWorker {
  onmessage: StorageWorker['onmessage'] = null;
  onerror: StorageWorker['onerror'] = null;
  onmessageerror: StorageWorker['onmessageerror'] = null;
  readonly received: OpfsWorkerRequest['kind'][] = [];
  terminated = false;
  /** Return true to keep a reply from being delivered. */
  dropReply?: (kind: OpfsWorkerRequest['kind']) => boolean;
  /** Return true for a request the browser cannot deserialize in the worker. */
  unreadable?: (request: OpfsWorkerRequest) => boolean;
  private readonly kinds = new Map<unknown, OpfsWorkerRequest['kind']>();
  private readonly dispatch;
  /** Set by a `close()` that does not return, or by a test: nothing comes from this worker any more. */
  stuck = false;
  /** The browser does not free the files at once when this worker is terminated. */
  keepsLocks = false;

  constructor(readonly opfs: MemoryOpfs) {
    const outer = opfs.onStuck;
    opfs.onStuck = owner => { if (owner === this) this.stuck = true; else outer?.(owner); };
    const alive = signsOfLife(limitMs => {
      if (!this.terminated && !this.stuck) this.onmessage?.(new MessageEvent('message', { data: { alive: limitMs } }));
    }, () => Date.now());
    this.dispatch = createSerializedOpfsDispatcher(new OpfsStorageController(opfs.host(this, alive)), (reply, transfer) => {
      // Native directory handles cross workers. Both in-memory hosts use method closures.
      const message = 'directory' in reply ? { ...reply, directory: undefined } : reply;
      const data = structuredClone(message, { transfer });
      const kind = this.kinds.get(reply.id);
      if (this.terminated || this.stuck || (kind && this.dropReply?.(kind))) return;
      this.onmessage?.(new MessageEvent('message', { data }));
    });
  }

  postMessage(message: OpfsWorkerRequest, transfer: Transferable[]): void {
    this.received.push(message.kind);
    this.kinds.set(message.id, message.kind);
    void this.dispatch(this.unreadable?.(message) ? 'unreadable' : structuredClone(message, { transfer }));
  }

  terminate(): void {
    this.terminated = true;
    if (!this.keepsLocks) this.opfs.release(this);
  }
}

export const STREAMED = { key: 'streamed', fileSize: 1024, lastModified: 1 } as const;

const manifestBase = (tileCount: number): Omit<UnboundedManifest, 'version' | 'geometryRevision' | 'tableFences' | 'tileRing'> => ({
  fingerprint: STREAMED.key, fileName: 'streamed.ifc', fileSize: STREAMED.fileSize, lastModified: STREAMED.lastModified,
  stripeHashes: ['0000000000000000'], schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, rtcZup: [0, 0, 0], needsShift: false,
  totalEntities: tileCount, totalProducts: tileCount, oversizedIdCount: 0, truncatedRecordCount: 0,
  boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1], preambleBase64: '', knownRepMapIds: [], tileCount,
});

/** Index a file of `tileCount` tiles, one product each: product `tileId + 1000` in tile `tileId`. */
export async function indexStreamed(client: OpfsStorageClient, tileCount: number, key: string = STREAMED.key): Promise<void> {
  const { fileSize, lastModified } = STREAMED;
  await client.checkWarm(key, fileSize, lastModified);
  await client.beginCold(key);
  const tileKeys = Uint32Array.from({ length: tileCount }, (_, i) => i + 1);
  const tileProductIds = tileKeys.map(id => id + 1000);
  await client.appendScan({ tileKeys, tileProductIds, guidHashHi: tileKeys.slice(), guidHashLo: tileKeys.slice(), guidIds: tileProductIds.slice() });
  await client.finalizeCold({ manifestBase: manifestBase(tileCount), blocksBuf: new ArrayBuffer(1), tilesMetaBuf: new ArrayBuffer(1) });
}
