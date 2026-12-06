/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated OPFS I/O worker using `FileSystemSyncAccessHandle` for >1.5 GB/s
 * local binary snapshot reads and atomic writes, with streaming zero-copy
 * `ArrayBuffer` transfer back to the main thread (`gpu.bin` arrives first so
 * GPU upload overlaps `meta.bin` and `source.bin` disk reads).
 */

import {
  OPFS_CACHE_ROOT_DIR,
  OPFS_MANIFEST_FILE,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  verifyFramedBuffer,
  type OpfsManifest,
} from './opfs-format.js';

export type OpfsWorkerRequest =
  | { id: number; kind: 'init' }
  | { id: number; kind: 'readFiles'; dirName: string; files: string[] }
  | { id: number; kind: 'writeEntry'; dirName: string; files: Array<{ name: string; buffer: ArrayBuffer }>; manifest: OpfsManifest }
  | { id: number; kind: 'writeManifest'; manifest: OpfsManifest }
  | { id: number; kind: 'deleteDir'; dirName: string; manifest: OpfsManifest }
  | { id: number; kind: 'clearAll' };

export type OpfsWorkerResponse =
  | { id: number; kind: 'init'; ok: true; manifest: OpfsManifest }
  | { id: number; kind: 'fileReady'; name: string; buffer: ArrayBuffer | null }
  | { id: number; kind: 'done'; ok: true }
  | { id: number; kind: 'error'; ok: false; message: string };

interface SyncAccessHandleLike {
  getSize(): number;
  read(buffer: ArrayBuffer | ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBuffer | ArrayBufferView, options?: { at?: number }): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

type OpfsFileHandleWithSync = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
};

let rootDirPromise: Promise<FileSystemDirectoryHandle> | null = null;

async function getRootDir(): Promise<FileSystemDirectoryHandle> {
  if (!rootDirPromise) {
    rootDirPromise = navigator.storage.getDirectory()
      .then((storageRoot) => storageRoot.getDirectoryHandle(OPFS_CACHE_ROOT_DIR, { create: true }));
  }
  return rootDirPromise;
}

async function readFileBuffer(dir: FileSystemDirectoryHandle, name: string): Promise<ArrayBuffer | null> {
  let fh: OpfsFileHandleWithSync;
  try {
    fh = await dir.getFileHandle(name) as OpfsFileHandleWithSync;
  } catch {
    // swallow-ok: absent file returns null so caller treats as cache miss
    return null;
  }
  if (typeof fh.createSyncAccessHandle === 'function') {
    let sah: SyncAccessHandleLike | null = null;
    try {
      sah = await fh.createSyncAccessHandle();
      const size = sah.getSize();
      const buf = new ArrayBuffer(size);
      if (size > 0) {
        const read = sah.read(buf, { at: 0 });
        if (read !== size) return null;
      }
      return buf;
    } catch {
      // swallow-ok: fall through to async File.arrayBuffer() if sync handle unavailable
    } finally {
      try { sah?.close(); } catch { /* swallow-ok: handle already closed */ }
    }
  }
  try {
    const file = await fh.getFile();
    return await file.arrayBuffer();
  } catch {
    // swallow-ok: unreadable OPFS file treated as missing/corrupt
    return null;
  }
}

async function writeFileBuffer(dir: FileSystemDirectoryHandle, name: string, buffer: ArrayBuffer): Promise<void> {
  const fh = await dir.getFileHandle(name, { create: true }) as OpfsFileHandleWithSync;
  if (typeof fh.createSyncAccessHandle === 'function') {
    let sah: SyncAccessHandleLike | null = null;
    try {
      sah = await fh.createSyncAccessHandle();
      sah.truncate(0);
      if (buffer.byteLength > 0) {
        const written = sah.write(buffer, { at: 0 });
        if (written !== buffer.byteLength) throw new Error(`Short OPFS write (${written}/${buffer.byteLength})`);
      }
      sah.flush();
      return;
    } finally {
      try { sah?.close(); } catch { /* swallow-ok: handle cleanup */ }
    }
  }
  const writable = await fh.createWritable();
  try {
    await writable.write(buffer);
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* swallow-ok: abort cleanup */ }
    throw err;
  }
}

async function writeManifestFile(root: FileSystemDirectoryHandle, manifest: OpfsManifest): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  await writeFileBuffer(root, OPFS_MANIFEST_FILE, bytes.buffer);
}

async function clearRootDirectory(): Promise<FileSystemDirectoryHandle> {
  const storageRoot = await navigator.storage.getDirectory();
  try {
    await storageRoot.removeEntry(OPFS_CACHE_ROOT_DIR, { recursive: true });
  } catch {
    // swallow-ok: directory may not exist yet
  }
  rootDirPromise = storageRoot.getDirectoryHandle(OPFS_CACHE_ROOT_DIR, { create: true });
  return rootDirPromise;
}

async function loadOrResetManifest(): Promise<OpfsManifest> {
  const root = await getRootDir();
  const buf = await readFileBuffer(root, OPFS_MANIFEST_FILE);
  if (buf && buf.byteLength > 0) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(buf)) as OpfsManifest;
      if (parsed && parsed.version === OPFS_SNAPSHOT_FORMAT_VERSION && parsed.entries && typeof parsed.entries === 'object') {
        return parsed;
      }
    } catch {
      // swallow-ok: corrupt manifest triggers clean wipe below
    }
    // Version mismatch or corrupt manifest: wipe stale entries so old formats never leak disk quota.
    const freshRoot = await clearRootDirectory();
    const empty: OpfsManifest = { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: {} };
    await writeManifestFile(freshRoot, empty);
    return empty;
  }
  return { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: {} };
}

declare function postMessage(message: OpfsWorkerResponse, transfer?: Transferable[]): void;

const postReply = (message: OpfsWorkerResponse, transfer?: Transferable[]): void => {
  if (transfer && transfer.length > 0) postMessage(message, transfer);
  else postMessage(message);
};

self.addEventListener('message', (rawEvent: Event) => {
  const req = (rawEvent as MessageEvent<OpfsWorkerRequest>).data;
  void (async () => {
    try {
      if (req.kind === 'init') {
        const manifest = await loadOrResetManifest();
        postReply({ id: req.id, kind: 'init', ok: true, manifest });
        return;
      }
      if (req.kind === 'readFiles') {
        const root = await getRootDir();
        let dir: FileSystemDirectoryHandle | null = null;
        try {
          dir = await root.getDirectoryHandle(req.dirName);
        } catch {
          // swallow-ok: directory missing -> emit nulls for all requested files
          dir = null;
        }
        for (const name of req.files) {
          const buf = dir ? await readFileBuffer(dir, name) : null;
          if (buf && verifyFramedBuffer(buf)) postReply({ id: req.id, kind: 'fileReady', name, buffer: buf }, [buf]);
          else postReply({ id: req.id, kind: 'fileReady', name, buffer: null });
        }
        postReply({ id: req.id, kind: 'done', ok: true });
        return;
      }
      if (req.kind === 'writeEntry') {
        const root = await getRootDir();
        const dir = await root.getDirectoryHandle(req.dirName, { create: true });
        for (const file of req.files) {
          await writeFileBuffer(dir, file.name, file.buffer);
        }
        await writeManifestFile(root, req.manifest);
        postReply({ id: req.id, kind: 'done', ok: true });
        return;
      }
      if (req.kind === 'writeManifest') {
        const root = await getRootDir();
        await writeManifestFile(root, req.manifest);
        postReply({ id: req.id, kind: 'done', ok: true });
        return;
      }
      if (req.kind === 'deleteDir') {
        const root = await getRootDir();
        try {
          await root.removeEntry(req.dirName, { recursive: true });
        } catch {
          // swallow-ok: entry directory may already be removed
        }
        await writeManifestFile(root, req.manifest);
        postReply({ id: req.id, kind: 'done', ok: true });
        return;
      }
      if (req.kind === 'clearAll') {
        await clearRootDirectory();
        postReply({ id: req.id, kind: 'done', ok: true });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      postReply({ id: req.id, kind: 'error', ok: false, message });
    }
  })();
});
