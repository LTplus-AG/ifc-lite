/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The browser's file storage and Web Locks as several tabs see them, for tests of the real storage host. */

import { createBrowserOpfsHost, UNBOUNDED_OPFS_ROOT_DIR, type OpfsStorageHost, type SignOfLife } from '../lib/unbounded/opfs-storage-host.js';
import { OPFS_CACHE_ROOT_DIR } from '../services/opfs-cache/opfs-format.js';
import { MemoryOpfs } from './memory-opfs.js';

const named = (name: string) => Object.assign(new Error(name), { name });
const bytesOf = (b: ArrayBuffer | ArrayBufferView) =>
  b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

/** `padding` counts as size without using memory. */
interface StoredFile { bytes: Uint8Array; padding: number; date: number; openIn?: object }
type Tree = Map<string, Tree | StoredFile>;
type LockRequest = { owner: object; name: string; shared: boolean; ifAvailable: boolean; run: (lock: object | null) => unknown; resolve: (v: unknown) => void; reject: (e: unknown) => void };

export class FolderOpfs extends MemoryOpfs {
  readonly root: Tree = new Map();
  quota = 100 * 1024 ** 3;
  /** Like Chrome 159: the estimate is what is in use plus 10 GiB, whatever the real limit is. */
  hidesQuota = false;
  /** The browser has files, but none that a worker can keep open. */
  noSyncFiles = false;
  /** Runs before each removal in the stored folders. Throw to refuse it, return a promise that never settles to hang. */
  onRemove?: (path: string) => Promise<void> | void;
  /** Runs before the content of a stored folder, or of the folder with all of them, is listed. */
  onList?: (path: string) => Promise<void> | void;
  readonly removed: string[] = [];
  /** Runs before a lock is given. Throw to refuse the request. */
  onLock?: (name: string, shared: boolean) => void;
  /** No request for a lock is ever answered, not even when it is taken back. */
  silentLocks = false;
  private clock = 1_000;
  private held: LockRequest[] = [];
  private queued: LockRequest[] = [];

  /** Tabs of a viewer from before #14767: their open files are all that protects them. */
  readonly withoutLocks = new WeakSet<object>();

  get folders(): Tree {
    const found = this.root.get(UNBOUNDED_OPFS_ROOT_DIR) ?? new Map();
    this.root.set(UNBOUNDED_OPFS_ROOT_DIR, found);
    return found as Tree;
  }

  /** A folder left by an earlier visit. */
  seed(key: string, bytes: number, date: number, files = ['manifest.json', 'props.sst', 'tiles_cache_0.bin']): void {
    this.folders.set(`m_${key}`, new Map(files.map(name => [name,
      { bytes: Uint8Array.of(1), padding: name === files.at(-1) ? bytes - files.length : 0, date }])));
  }

  /** The copies for fast reopening. */
  get copies(): Tree {
    const found = this.root.get(OPFS_CACHE_ROOT_DIR) ?? new Map();
    this.root.set(OPFS_CACHE_ROOT_DIR, found);
    return found as Tree;
  }

  seedCopy(name: string, bytes: number, files = ['gpu.bin', 'meta.bin', 'source.bin', 'cpu.bin']): void {
    this.copies.set(name, new Map(files.map(file => [file, { bytes: new Uint8Array(bytes / files.length), padding: 0, date: 1 }])));
  }

  /** The keys of all folders that a later visit can find. */
  keys(): string[] { return [...this.folders.keys()].filter(name => name.startsWith('m_')).map(name => name.slice(2)).sort(); }

  usage(tree: Tree = this.root): number {
    let total = 0;
    for (const entry of tree.values()) total += entry instanceof Map ? this.usage(entry) : entry.bytes.length + entry.padding;
    return total;
  }

  override host(owner: object, alive?: SignOfLife): OpfsStorageHost {
    return createBrowserOpfsHost(alive, this.env(owner));
  }

  env(owner: object): Pick<Navigator, 'storage' | 'locks'> {
    const locks = {
      request: (name: string, options: LockOptions | LockRequest['run'], callback?: LockRequest['run']) => new Promise((resolve, reject) => {
        const { mode, ifAvailable = false, signal } = typeof options === 'function' ? {} as LockOptions : options;
        const request: LockRequest = { owner, name, shared: mode === 'shared', ifAvailable, run: callback ?? options as LockRequest['run'], resolve, reject };
        if (this.silentLocks) return;
        if (signal?.aborted) { reject(named('AbortError')); return; }
        try { this.onLock?.(name, request.shared); } catch (error) { reject(error); return; }
        this.queued.push(request);
        // As in the browser, this ends only the wait: a lock that was given stays.
        signal?.addEventListener('abort', () => {
          if (!this.queued.includes(request)) return;
          this.queued.splice(this.queued.indexOf(request), 1);
          reject(named('AbortError'));
          this.grant();
        });
        this.grant();
      }),
      query: async () => ({ held: this.held.map(({ name }) => ({ name })), pending: [] }),
    };
    return {
      storage: { getDirectory: async () => this.directory(owner, this.root, ''), persist: async () => false,
        estimate: async () => ({ quota: this.hidesQuota ? this.usage() + 10 * 1024 ** 3 : this.quota, usage: this.usage() }) },
      locks: this.withoutLocks.has(owner) ? undefined : locks,
    } as unknown as Pick<Navigator, 'storage' | 'locks'>;
  }

  /** The worker ended: its files are closed and its locks are free. */
  override release(owner: object): void {
    const close = (tree: Tree) => {
      for (const entry of tree.values()) {
        if (entry instanceof Map) close(entry);
        else if (entry.openIn === owner) entry.openIn = undefined;
      }
    };
    close(this.root);
    this.held = this.held.filter(lock => lock.owner !== owner);
    this.queued = this.queued.filter(lock => lock.owner !== owner);
    this.grant();
  }

  private grant(): void {
    for (const request of [...this.queued]) {
      const blocked = [...this.held, ...this.queued.slice(0, this.queued.indexOf(request))]
        .some(other => other.name === request.name && !(other.shared && request.shared));
      if (blocked && !request.ifAvailable) continue;
      this.queued.splice(this.queued.indexOf(request), 1);
      if (!blocked) this.held.push(request);
      void Promise.resolve().then(() => request.run(blocked ? null : {})).then(request.resolve, request.reject).finally(() => {
        this.held = this.held.filter(lock => lock !== request);
        this.grant();
      });
    }
  }

  private directory(owner: object, tree: Tree, path: string): object {
    const handle = (name: string, entry: Tree | StoredFile) => (entry instanceof Map
      ? this.directory(owner, entry, `${path}${name}/`)
      : { kind: 'file', name, getFile: async () => this.read(entry), createSyncAccessHandle: this.noSyncFiles ? undefined : async () => this.openFile(owner, entry) });
    const get = (name: string, create: boolean | undefined, isFolder: boolean) => {
      const found = tree.get(name);
      if (found && (found instanceof Map) !== isFolder) throw named('TypeMismatchError');
      if (!found && !create) throw named('NotFoundError');
      const entry = found ?? (isFolder ? new Map() : { bytes: new Uint8Array(), padding: 0, date: ++this.clock });
      tree.set(name, entry);
      return handle(name, entry);
    };
    const listed = async () => { if (path) await this.onList?.(path); };
    return {
      kind: 'directory', name: path.split('/').at(-2) ?? '',
      getDirectoryHandle: async (name: string, options?: { create?: boolean }) => get(name, options?.create, true),
      getFileHandle: async (name: string, options?: { create?: boolean }) => get(name, options?.create, false),
      removeEntry: async (name: string, options?: { recursive?: boolean }) => {
        const entry = tree.get(name);
        if (!entry) throw named('NotFoundError');
        if (path) await this.onRemove?.(path + name);
        if (entry instanceof Map ? entry.size && !options?.recursive : entry.openIn) {
          throw named(entry instanceof Map ? 'InvalidModificationError' : 'NoModificationAllowedError');
        }
        tree.delete(name);
        this.removed.push(path + name);
      },
      values: async function* () { await listed(); for (const [name, entry] of [...tree]) yield handle(name, entry); },
    };
  }

  private read(file: StoredFile) {
    return { size: file.bytes.length + file.padding, lastModified: file.date, arrayBuffer: async () => file.bytes.slice().buffer };
  }

  private openFile(owner: object, file: StoredFile) {
    if (file.openIn) throw named('NoModificationAllowedError');
    file.openIn = owner;
    const store = (next: Uint8Array, padding = file.padding) => {
      const growth = next.length + padding - file.bytes.length - file.padding;
      if (growth > 0 && this.usage() + growth > this.quota) throw named('QuotaExceededError');
      file.bytes = next;
      file.padding = padding;
      file.date = ++this.clock;
    };
    return {
      getSize: () => file.bytes.length + file.padding,
      read: (target: ArrayBuffer | ArrayBufferView, options?: { at?: number }) => {
        const into = bytesOf(target), from = file.bytes.subarray(options?.at ?? 0).subarray(0, into.length);
        into.set(from);
        return from.length;
      },
      write: (source: ArrayBuffer | ArrayBufferView, options?: { at?: number }) => {
        const at = options?.at ?? 0, src = bytesOf(source);
        const next = new Uint8Array(Math.max(file.bytes.length, at + src.length));
        next.set(file.bytes);
        next.set(src, at);
        store(next);
        return src.length;
      },
      truncate: (size: number) => {
        const next = file.bytes.slice(0, size);
        store(next, size - next.length);
      },
      flush: () => {},
      close: () => { if (file.openIn === owner) file.openIn = undefined; },
    };
  }
}
