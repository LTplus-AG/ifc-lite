/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated OPFS I/O worker using `FileSystemSyncAccessHandle` for >1.5 GB/s
 * local binary snapshot reads and atomic writes, with streaming zero-copy
 * `ArrayBuffer` transfer back to the main thread (`gpu.bin` arrives first so
 * GPU upload overlaps `meta.bin` and `source.bin` disk reads).
 */

import { availableQuotaBytes, PER_ENTRY_MAX_BYTES, QUOTA_HEADROOM_BYTES } from '../ifc-cache.js';
import {
  isThere,
  OPFS_CACHE_ROOT_DIR,
  OPFS_GENERATION_LOCK_PREFIX,
  OPFS_MANIFEST_FILE,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  selectOpfsEvictionVictims,
  verifyFramedBuffer,
  type OpfsManifest, type OpfsManifestEntry,
} from './opfs-format.js';
import { isAbortError } from '../../lib/runs/abort.js';
import { isOutOfMemory } from './out-of-memory.js';

type EntryFile = { name: string; buffer: ArrayBuffer };

export type OpfsWorkerRequest =
  | { id: number; kind: 'init' }
  | { id: number; kind: 'readFiles'; dirName: string; files: string[] }
  | { id: number; kind: 'writeEntry'; entry: OpfsManifestEntry; files: EntryFile[] }
  | { id: number; kind: 'touchEntry'; key: string }
  | { id: number; kind: 'deleteEntry'; key: string; expectedDirName?: string }
  | { id: number; kind: 'forgetEntries'; dirNames: string[] }
  | { id: number; kind: 'clearAll' }
  | { id: number; kind: 'reclaimGeneration'; dirName: string };

type WithoutId<Request> = Request extends OpfsWorkerRequest ? Omit<Request, 'id'> : never;
export type OpfsWorkerCall = WithoutId<OpfsWorkerRequest>;

export type OpfsManifestReply = { manifest: OpfsManifest; written?: boolean };

export type OpfsWorkerResponse =
  | ({ id: number; kind: 'manifest'; ok: true } & OpfsManifestReply)
  | { kind: 'manifestInvalidated' }
  | { id: number; kind: 'fileReady'; name: string; buffer: ArrayBuffer | null }
  | { id: number; kind: 'done'; ok: true }
  | { id: number; kind: 'error'; ok: false; message: string; aborted?: boolean };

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
  move?: (newName: string) => Promise<void>;
};

const OPFS_MANIFEST_TMP_FILE = 'manifest.tmp';
const OPFS_MANIFEST_BAK_FILE = 'manifest.bak';
const SNAPSHOT_DIR_NAME = /^e_[A-Za-z0-9_-]+$/;

type OpfsDirectoryWithValues = FileSystemDirectoryHandle & {
  values?: () => AsyncIterable<FileSystemHandle>;
};

async function getRootDir(): Promise<FileSystemDirectoryHandle> {
  const storageRoot = await navigator.storage.getDirectory();
  return storageRoot.getDirectoryHandle(OPFS_CACHE_ROOT_DIR, { create: true });
}

async function readFileBuffer(dir: FileSystemDirectoryHandle, name: string): Promise<ArrayBuffer | null> {
  let fh: OpfsFileHandleWithSync;
  try {
    fh = await dir.getFileHandle(name) as OpfsFileHandleWithSync;
  } catch (error) {
    if (isAbortError(error) || isOutOfMemory(error)) throw error;
    return null;
  }
  if (typeof fh.createSyncAccessHandle === 'function') {
    let sah: SyncAccessHandleLike | null = null;
    try {
      sah = await fh.createSyncAccessHandle();
      const size = sah.getSize();
      const buf = new ArrayBuffer(size);
      return size > 0 && sah.read(buf, { at: 0 }) !== size ? null : buf;
    } catch (error) {
      if (isAbortError(error) || isOutOfMemory(error)) throw error; // the file is fine
      // swallow-ok: fall through to async File.arrayBuffer() if sync handle unavailable
    } finally {
      try { sah?.close(); } catch { /* swallow-ok: handle already closed */ }
    }
  }
  try {
    const file = await fh.getFile();
    return await file.arrayBuffer();
  } catch (error) {
    if (isAbortError(error) || isOutOfMemory(error)) throw error;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseValidManifest(buf: ArrayBuffer | null): OpfsManifest | null {
  if (!buf || buf.byteLength === 0) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(buf));
    if (!isRecord(parsed) || parsed.version !== OPFS_SNAPSHOT_FORMAT_VERSION || !isRecord(parsed.entries)) return null;
    const dirs = new Set<string>();
    for (const [key, entry] of Object.entries(parsed.entries)) {
      if (!isRecord(entry) || entry.key !== key || typeof entry.dirName !== 'string'
        || !SNAPSHOT_DIR_NAME.test(entry.dirName) || dirs.has(entry.dirName)) return null;
      for (const field of ['fileName', 'optionsKey', 'headHash', 'sampledFingerprint', 'sceneSnapshotKey']) {
        if (typeof entry[field] !== 'string') return null;
      }
      if (typeof entry.lastModified !== 'number' || !Number.isSafeInteger(entry.lastModified)) return null;
      for (const field of ['fileSize', 'totalBytes', 'createdAt', 'lastAccessedAt']) {
        const value = entry[field];
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
      }
      for (const field of ['fullSourceHash', 'sourceContentKey']) {
        if (entry[field] !== undefined && typeof entry[field] !== 'string') return null;
      }
      dirs.add(entry.dirName);
    }
    return { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: parsed.entries as Record<string, OpfsManifestEntry> };
  } catch (error) {
    if (isAbortError(error) || isOutOfMemory(error)) throw error;
    return null;
  }
}

async function writeManifestFile(root: FileSystemDirectoryHandle, manifest: OpfsManifest): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  // Write to a staging file first so a mid-write crash or quota error never leaves
  // manifest.json truncated. When FileSystemFileHandle.move() is available (OPFS),
  // rename atomically; otherwise shadow-copy the previous valid manifest.json into
  // manifest.bak BEFORE modifying manifest.json so a failed write rolls back to the
  // prior intact snapshot on restart rather than pointing at a cleaned-up directory.
  await writeFileBuffer(root, OPFS_MANIFEST_TMP_FILE, bytes.buffer);
  const tmpHandle = await root.getFileHandle(OPFS_MANIFEST_TMP_FILE) as OpfsFileHandleWithSync;
  if (typeof tmpHandle.move === 'function') {
    await tmpHandle.move(OPFS_MANIFEST_FILE);
    await root.removeEntry(OPFS_MANIFEST_BAK_FILE).catch(() => { /* swallow-ok: backup may not exist */ });
    return;
  }
  const prevBuf = await readFileBuffer(root, OPFS_MANIFEST_FILE);
  if (parseValidManifest(prevBuf) && prevBuf) {
    await writeFileBuffer(root, OPFS_MANIFEST_BAK_FILE, prevBuf);
  }
  await writeFileBuffer(root, OPFS_MANIFEST_FILE, bytes.buffer);
  await root.removeEntry(OPFS_MANIFEST_TMP_FILE).catch(() => { /* swallow-ok: temp cleanup */ });
  await root.removeEntry(OPFS_MANIFEST_BAK_FILE).catch(() => { /* swallow-ok: backup cleanup */ });
}

async function clearRootDirectory(): Promise<FileSystemDirectoryHandle> {
  const storageRoot = await navigator.storage.getDirectory();
  try {
    await storageRoot.removeEntry(OPFS_CACHE_ROOT_DIR, { recursive: true });
  } catch (err) {
    const isNotFound = typeof err === 'object' && err !== null && 'name' in err && err.name === 'NotFoundError';
    if (!isNotFound) throw err;
  }
  return getRootDir();
}

function emptyManifest(): OpfsManifest {
  return { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: {} };
}

async function retainedGenerations(): Promise<Set<string>> {
  const { held = [] } = await navigator.locks.query();
  return new Set(held.flatMap(({ name }) => name?.startsWith(OPFS_GENERATION_LOCK_PREFIX)
    ? [name.slice(OPFS_GENERATION_LOCK_PREFIX.length)] : []));
}

async function resetManifest(root: FileSystemDirectoryHandle): Promise<FileSystemDirectoryHandle> {
  const retained = await retainedGenerations();
  if (!retained.size) return clearRootDirectory();
  await reclaimOrphanDirectories(root, emptyManifest(), retained);
  await writeManifestFile(root, emptyManifest());
  return root;
}

async function loadOrResetManifest(): Promise<{ root: FileSystemDirectoryHandle; manifest: OpfsManifest }> {
  const root = await getRootDir();
  const primaryBuf = await readFileBuffer(root, OPFS_MANIFEST_FILE);
  const primary = parseValidManifest(primaryBuf);
  if (primary) return { root, manifest: primary };
  const backupBuf = await readFileBuffer(root, OPFS_MANIFEST_BAK_FILE);
  const backup = parseValidManifest(backupBuf);
  if (backup) {
    await writeManifestFile(root, backup).catch(() => { /* swallow-ok: best-effort primary restore */ });
    return { root, manifest: backup };
  }
  const manifest = emptyManifest();
  if (primaryBuf?.byteLength || backupBuf?.byteLength) {
    // Invalid manifests have no safe mapping to their snapshot directories.
    const cleared = await resetManifest(root);
    changes?.postMessage(null);
    await writeManifestFile(cleared, manifest);
    return { root: cleared, manifest };
  }
  return { root, manifest };
}

declare function postMessage(message: OpfsWorkerResponse, transfer?: Transferable[]): void;

const postReply = (message: OpfsWorkerResponse, transfer?: Transferable[]): void => {
  if (transfer && transfer.length > 0) postMessage(message, transfer);
  else postMessage(message);
};

async function removeDirQuiet(root: FileSystemDirectoryHandle, dirName: string): Promise<void> {
  try {
    await root.removeEntry(dirName, { recursive: true });
  } catch {
    // swallow-ok: directory may already be absent or still in use
  }
}

async function reclaimOrphanDirectories(root: OpfsDirectoryWithValues, manifest: OpfsManifest, retained: ReadonlySet<string>): Promise<void> {
  try {
    const handles = root.values?.();
    if (!handles) return;
    const referenced = new Set(Object.values(manifest.entries).map(entry => entry.dirName));
    for await (const handle of handles) {
      if (handle.kind === 'directory' && SNAPSHOT_DIR_NAME.test(handle.name) && !referenced.has(handle.name) && !retained.has(handle.name)) {
        await removeDirQuiet(root, handle.name);
      }
    }
  } catch {
    // swallow-ok: if enumeration fails, quota admission still checks the available bytes
  }
}

async function removeEntries(
  root: FileSystemDirectoryHandle, manifest: OpfsManifest, victims: readonly OpfsManifestEntry[], retained: ReadonlySet<string>,
): Promise<OpfsManifest> {
  const entries = { ...manifest.entries };
  for (const victim of victims) delete entries[victim.key];
  const next = { ...manifest, entries };
  await writeManifestFile(root, next);
  changes?.postMessage(null);
  for (const victim of victims) if (!retained.has(victim.dirName)) await removeDirQuiet(root, victim.dirName);
  return next;
}

/** For copies that the clean-up has removed itself (#14851). Touches no folder, also when the list cannot be read. */
async function forgetEntries(dirNames: readonly string[]): Promise<OpfsManifest> {
  const root = await getRootDir();
  const primary = await readFileBuffer(root, OPFS_MANIFEST_FILE), backup = await readFileBuffer(root, OPFS_MANIFEST_BAK_FILE);
  const manifest = parseValidManifest(primary) ?? parseValidManifest(backup);
  const stays = (primary?.byteLength ?? await isThere(root, OPFS_MANIFEST_FILE)) || (backup?.byteLength ?? await isThere(root, OPFS_MANIFEST_BAK_FILE));
  if (!manifest && stays) throw new Error('The list of stored copies cannot be read');
  const entries = Object.fromEntries(Object.entries(manifest?.entries ?? {}).filter(([, { dirName }]) => !dirNames.includes(dirName)));
  if (manifest) await writeManifestFile(root, { ...manifest, entries });
  changes?.postMessage(null);
  return { ...emptyManifest(), entries };
}

async function writeEntry(
  root: FileSystemDirectoryHandle, manifest: OpfsManifest, entry: OpfsManifestEntry, files: EntryFile[],
): Promise<OpfsManifestReply> {
  const bytes = files.reduce((sum, file) => sum + file.buffer.byteLength, 0);
  if (bytes !== entry.totalBytes || bytes > PER_ENTRY_MAX_BYTES) return { manifest, written: false };

  const retained = await retainedGenerations();
  const required = bytes + QUOTA_HEADROOM_BYTES;
  let available = await availableQuotaBytes();
  if (available < required) {
    // The origin lock protects this manifest and excludes in-progress writes
    // while we retry deletions and reclaim abandoned snapshot directories.
    await reclaimOrphanDirectories(root, manifest, retained);
    available = await availableQuotaBytes();
  }
  if (available < required) {
    const evictable = Object.values(manifest.entries).filter(candidate => !retained.has(candidate.dirName));
    const victims = selectOpfsEvictionVictims(evictable, required - available, entry.key);
    if (!victims) return { manifest, written: false };
    manifest = await removeEntries(root, manifest, victims, retained);
    if (await availableQuotaBytes() < required) return { manifest, written: false };
  }

  const previous = Object.hasOwn(manifest.entries, entry.key) ? manifest.entries[entry.key] : undefined;
  const next = { ...manifest, entries: { ...manifest.entries, [entry.key]: entry } };
  try {
    const dir = await root.getDirectoryHandle(entry.dirName, { create: true });
    for (const file of files) await writeFileBuffer(dir, file.name, file.buffer);
    await writeManifestFile(root, next);
  } catch (err) {
    await removeDirQuiet(root, entry.dirName);
    throw err;
  }
  changes?.postMessage(null);
  if (previous && previous.dirName !== entry.dirName && !retained.has(previous.dirName)) await removeDirQuiet(root, previous.dirName);
  return { manifest: next, written: true };
}

async function readSnapshot(req: Extract<OpfsWorkerRequest, { kind: 'readFiles' }>): Promise<void> {
  const root = await getRootDir();
  let dir: FileSystemDirectoryHandle | null = null;
  try {
    dir = await root.getDirectoryHandle(req.dirName);
  } catch (error) {
    if (isAbortError(error) || isOutOfMemory(error)) throw error;
  }
  for (const name of req.files) {
    const buf = dir ? await readFileBuffer(dir, name) : null;
    if (buf && verifyFramedBuffer(buf)) postReply({ id: req.id, kind: 'fileReady', name, buffer: buf }, [buf]);
    else postReply({ id: req.id, kind: 'fileReady', name, buffer: null });
  }
  postReply({ id: req.id, kind: 'done', ok: true });
}

async function processRequest(req: OpfsWorkerRequest): Promise<void> {
  if (req.kind === 'readFiles') return readSnapshot(req);
  if (req.kind === 'clearAll') {
    await resetManifest(await getRootDir());
    changes?.postMessage(null);
    return postReply({ id: req.id, kind: 'manifest', ok: true, manifest: emptyManifest() });
  }
  if (req.kind === 'forgetEntries') return postReply({ id: req.id, kind: 'manifest', ok: true, manifest: await forgetEntries(req.dirNames) });
  const { root, manifest } = await loadOrResetManifest();
  if (req.kind === 'reclaimGeneration') {
    if (SNAPSHOT_DIR_NAME.test(req.dirName) && !Object.values(manifest.entries).some(entry => entry.dirName === req.dirName)
        && !(await retainedGenerations()).has(req.dirName)) {
      await removeDirQuiet(root, req.dirName);
    }
    postReply({ id: req.id, kind: 'done', ok: true });
    return;
  }
  let result: OpfsManifestReply = { manifest };
  if (req.kind === 'writeEntry') {
    result = await writeEntry(root, manifest, req.entry, req.files);
  } else if (req.kind !== 'init' && Object.hasOwn(manifest.entries, req.key)) {
    const entry = manifest.entries[req.key];
    if (req.kind === 'deleteEntry') {
      if (!req.expectedDirName || req.expectedDirName === entry.dirName) {
        result = { manifest: await removeEntries(root, manifest, [entry], await retainedGenerations()) };
      }
    } else {
      const entries = { ...manifest.entries, [req.key]: { ...entry, lastAccessedAt: Math.max(entry.lastAccessedAt, Date.now()) } };
      result = { manifest: { ...manifest, entries } };
      await writeManifestFile(root, result.manifest);
    }
  }
  postReply({ id: req.id, kind: 'manifest', ok: true, ...result });
}

// A worker holds the origin-wide lock for the whole operation, including the
// fresh manifest read and quota admission. The lock lasts as long as the I/O
// worker holds it, including when its parent tab closes.
const changes = typeof self.BroadcastChannel === 'function' ? new self.BroadcastChannel(OPFS_CACHE_ROOT_DIR) : null;
changes?.addEventListener('message', () => postReply({ kind: 'manifestInvalidated' }));

self.addEventListener('message', (rawEvent: Event) => {
  const req = (rawEvent as MessageEvent<OpfsWorkerRequest>).data;
  const run = async () => navigator.locks.request(OPFS_CACHE_ROOT_DIR, () => processRequest(req));
  void run().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    postReply({ id: req.id, kind: 'error', ok: false, aborted: isAbortError(err), message: isOutOfMemory(err) ? `Out of memory: ${message}` : message });
  });
});
