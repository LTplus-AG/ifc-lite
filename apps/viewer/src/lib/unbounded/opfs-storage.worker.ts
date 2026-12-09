/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated OPFS Storage Worker for `?perf.unbounded=1` (Opus B5/S1/S2/S7 & GPT #3).
 *
 * Single owner of all `FileSystemSyncAccessHandle`s under `unbounded-v1/<key>/`:
 *   - Write phase: appends scan batches into bounded S1 `SortedU32PairTable` /
 *     `SortedGuidTable` run writers (`props`, `types`, `voids`, `styles`,
 *     `materials`, `guid`, `tile_products`).
 *   - Finalize phase: K-way merges runs into immutable `.sst` files, persists
 *     `blocks.bin`, `hlod.bin`, `protos.bin`, and writes `manifest.json` LAST
 *     as the atomic commit marker.
 *   - Read phase: O(1) 1–2 page lookups for properties, GUIDs, tile products,
 *     tile side data, and segmented ring tile cache (`< 1.0 s` warm reopen).
 */

import { SortedU32PairTable, type SyncAccessHandleLike } from './sorted-run-table.js';
import { SortedGuidTable } from './sorted-guid-table.js';
import { RING_SEGMENT_COUNT, SegmentedTileCacheRing, type SerializedRingState } from './tile-cache-ring.js';
import { postWorkerMessage } from './worker-post.js';

const ROOT_DIR = 'ifc-lite-unbounded-v1';
const MANIFEST_VERSION = 1;

type OpfsFileHandleWithSync = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
};

export interface UnboundedManifest {
  version: number;
  fingerprint: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  stripeHashes: string[];
  schema: string;
  lengthScale: number;
  planeAngleToRadians: number;
  rtcZup: [number, number, number];
  needsShift: boolean;
  totalEntities: number;
  oversizedIdCount: number;
  totalProducts: number;
  boundsMinYup: [number, number, number];
  boundsMaxYup: [number, number, number];
  preambleBase64: string;
  knownRepMapIds: number[];
  tileCount: number;
  tableFences: {
    props: { count: number; fences: number[] };
    types: { count: number; fences: number[] };
    voids: { count: number; fences: number[] };
    styles: { count: number; fences: number[] };
    materials: { count: number; fences: number[] };
    tileProducts: { count: number; fences: number[] };
    guid: { count: number; fenceHi: number[]; fenceLo: number[] };
  };
  tileRing: SerializedRingState;
}

interface Session {
  dir: FileSystemDirectoryHandle;
  handles: SyncAccessHandleLike[];
  props: SortedU32PairTable;
  types: SortedU32PairTable;
  voids: SortedU32PairTable;
  styles: SortedU32PairTable;
  materials: SortedU32PairTable;
  tileProducts: SortedU32PairTable;
  guid: SortedGuidTable;
  tileRing: SegmentedTileCacheRing;
  manifest: UnboundedManifest | null;
}

let session: Session | null = null;

async function openSync(dir: FileSystemDirectoryHandle, name: string): Promise<SyncAccessHandleLike> {
  const fh = await dir.getFileHandle(name, { create: true }) as OpfsFileHandleWithSync;
  if (typeof fh.createSyncAccessHandle !== 'function') {
    throw new Error('OPFS FileSystemSyncAccessHandle unavailable in this browser context');
  }
  return fh.createSyncAccessHandle();
}

async function readSmallFile(dir: FileSystemDirectoryHandle, name: string): Promise<ArrayBuffer | null> {
  try {
    const fh = await dir.getFileHandle(name);
    const f = await fh.getFile();
    return f.arrayBuffer();
  } catch {
    // swallow-ok: file absent on cold miss
    return null;
  }
}

async function writeSmallFile(dir: FileSystemDirectoryHandle, name: string, data: ArrayBuffer | Uint8Array): Promise<void> {
  const h = await openSync(dir, name);
  try {
    h.truncate(0);
    if (data.byteLength > 0) h.write(data, { at: 0 });
    h.flush();
  } finally {
    h.close();
  }
}

function closeSession(): void {
  if (!session) return;
  for (const h of session.handles) {
    try { h.close(); } catch { /* swallow-ok: handle cleanup */ }
  }
  session = null;
}

async function getKeyDir(key: string, create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const base = await root.getDirectoryHandle(ROOT_DIR, { create });
  return base.getDirectoryHandle(`m_${key}`, { create });
}

async function openTables(dir: FileSystemDirectoryHandle, withRunFiles: boolean): Promise<Session> {
  const handles: SyncAccessHandleLike[] = [];
  const open = async (name: string) => { const h = await openSync(dir, name); handles.push(h); return h; };
  const makePair = async (name: string, bufMb: number) =>
    new SortedU32PairTable(withRunFiles ? await open(`${name}.run`) : null, await open(`${name}.sst`), bufMb * 1024 * 1024);
  const props = await makePair('props', 2);
  const types = await makePair('types', 1);
  const voids = await makePair('voids', 1);
  const styles = await makePair('styles', 2);
  const materials = await makePair('materials', 1);
  const tileProducts = await makePair('tile_products', 2);
  const guid = new SortedGuidTable(withRunFiles ? await open('guid.run') : null, await open('guid.sst'), 3 * 1024 * 1024);
  const ringHandles: SyncAccessHandleLike[] = [];
  for (let i = 0; i < RING_SEGMENT_COUNT; i++) ringHandles.push(await open(`tiles_cache_${i}.bin`));
  const tileRing = new SegmentedTileCacheRing(ringHandles);
  return { dir, handles, props, types, voids, styles, materials, tileProducts, guid, tileRing, manifest: null };
}

async function handleCheckWarm(msg: { key: string; fileSize: number; lastModified: number }): Promise<{
  hit: boolean;
  manifest?: UnboundedManifest;
  blocksBuf?: ArrayBuffer;
  tilesMetaBuf?: ArrayBuffer;
  hlodBuf?: ArrayBuffer;
  protosBuf?: ArrayBuffer;
  transfers?: Transferable[];
}> {
  closeSession();
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await getKeyDir(msg.key, false);
  } catch {
    // swallow-ok: cold miss
    return { hit: false };
  }
  const manifestBuf = await readSmallFile(dir, 'manifest.json');
  if (!manifestBuf) return { hit: false };
  let manifest: UnboundedManifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(manifestBuf)) as UnboundedManifest;
  } catch {
    // swallow-ok: corrupt manifest treated as cold miss
    return { hit: false };
  }
  if (manifest.version !== MANIFEST_VERSION || manifest.fileSize !== msg.fileSize) return { hit: false };

  const [blocksBuf, tilesMetaBuf, hlodBuf, protosBuf] = await Promise.all([
    readSmallFile(dir, 'blocks.bin'),
    readSmallFile(dir, 'tiles_meta.bin'),
    readSmallFile(dir, 'hlod.bin'),
    readSmallFile(dir, 'protos.bin'),
  ]);
  if (!blocksBuf || !tilesMetaBuf) return { hit: false };

  const s = await openTables(dir, false);
  const tf = manifest.tableFences;
  s.props.loadExisting(tf.props.count, Uint32Array.from(tf.props.fences));
  s.types.loadExisting(tf.types.count, Uint32Array.from(tf.types.fences));
  s.voids.loadExisting(tf.voids.count, Uint32Array.from(tf.voids.fences));
  s.styles.loadExisting(tf.styles.count, Uint32Array.from(tf.styles.fences));
  s.materials.loadExisting(tf.materials.count, Uint32Array.from(tf.materials.fences));
  s.tileProducts.loadExisting(tf.tileProducts.count, Uint32Array.from(tf.tileProducts.fences));
  s.guid.loadExisting(tf.guid.count, Uint32Array.from(tf.guid.fenceHi), Uint32Array.from(tf.guid.fenceLo));
  s.tileRing.restore(manifest.tileRing);
  s.manifest = manifest;
  session = s;

  const transfers: Transferable[] = [blocksBuf, tilesMetaBuf];
  if (hlodBuf) transfers.push(hlodBuf);
  if (protosBuf) transfers.push(protosBuf);
  return { hit: true, manifest, blocksBuf, tilesMetaBuf, hlodBuf: hlodBuf ?? undefined, protosBuf: protosBuf ?? undefined, transfers };
}

async function handleBeginCold(msg: { key: string }): Promise<{ quotaBytes: number; usageBytes: number }> {
  closeSession();
  let quotaBytes = 0, usageBytes = 0;
  try {
    const est = await navigator.storage.estimate();
    quotaBytes = est.quota ?? 0;
    usageBytes = est.usage ?? 0;
  } catch { /* swallow-ok: estimate optional */ }
  const dir = await getKeyDir(msg.key, true);
  // Remove any prior manifest so a partial scan can never look committed.
  try { await dir.removeEntry('manifest.json'); } catch { /* swallow-ok: absent */ }
  session = await openTables(dir, true);
  return { quotaBytes, usageBytes };
}

function handleAppendScan(msg: {
  guidHashLo?: Uint32Array; guidHashHi?: Uint32Array; guidIds?: Uint32Array;
  propKeys?: Uint32Array; propVals?: Uint32Array;
  typeKeys?: Uint32Array; typeVals?: Uint32Array;
  voidKeys?: Uint32Array; voidVals?: Uint32Array;
  styleKeys?: Uint32Array; styleVals?: Uint32Array;
  matKeys?: Uint32Array; matVals?: Uint32Array;
  tileKeys?: Uint32Array; tileProductIds?: Uint32Array;
}): void {
  if (!session) throw new Error('opfs-storage: no active session');
  if (msg.guidIds?.length) session.guid.appendBatch(msg.guidHashLo!, msg.guidHashHi!, msg.guidIds);
  if (msg.propKeys?.length) session.props.appendBatch(msg.propKeys, msg.propVals!);
  if (msg.typeKeys?.length) session.types.appendBatch(msg.typeKeys, msg.typeVals!);
  if (msg.voidKeys?.length) session.voids.appendBatch(msg.voidKeys, msg.voidVals!);
  if (msg.styleKeys?.length) session.styles.appendBatch(msg.styleKeys, msg.styleVals!);
  if (msg.matKeys?.length) session.materials.appendBatch(msg.matKeys, msg.matVals!);
  if (msg.tileKeys?.length) session.tileProducts.appendBatch(msg.tileKeys, msg.tileProductIds!);
}

async function handleFinalizeCold(msg: {
  manifestBase: Omit<UnboundedManifest, 'version' | 'tableFences' | 'tileRing'>;
  blocksBuf: ArrayBuffer;
  tilesMetaBuf: ArrayBuffer;
  hlodBuf?: ArrayBuffer;
}): Promise<{ ok: true }> {
  if (!session) throw new Error('opfs-storage: no active session');
  const propsRes = session.props.finalize();
  const typesRes = session.types.finalize();
  const voidsRes = session.voids.finalize();
  const stylesRes = session.styles.finalize();
  const materialsRes = session.materials.finalize();
  const tileProdRes = session.tileProducts.finalize();
  const guidRes = session.guid.finalize();

  await writeSmallFile(session.dir, 'blocks.bin', msg.blocksBuf);
  await writeSmallFile(session.dir, 'tiles_meta.bin', msg.tilesMetaBuf);
  if (msg.hlodBuf) await writeSmallFile(session.dir, 'hlod.bin', msg.hlodBuf);

  const manifest: UnboundedManifest = {
    ...msg.manifestBase,
    version: MANIFEST_VERSION,
    tableFences: {
      props: { count: propsRes.totalRecords, fences: Array.from(propsRes.fences) },
      types: { count: typesRes.totalRecords, fences: Array.from(typesRes.fences) },
      voids: { count: voidsRes.totalRecords, fences: Array.from(voidsRes.fences) },
      styles: { count: stylesRes.totalRecords, fences: Array.from(stylesRes.fences) },
      materials: { count: materialsRes.totalRecords, fences: Array.from(materialsRes.fences) },
      tileProducts: { count: tileProdRes.totalRecords, fences: Array.from(tileProdRes.fences) },
      guid: { count: guidRes.totalRecords, fenceHi: Array.from(guidRes.fenceHi), fenceLo: Array.from(guidRes.fenceLo) },
    },
    tileRing: session.tileRing.serialize(),
  };
  session.manifest = manifest;
  // Write manifest LAST as atomic commit marker (Opus #11, GPT #3).
  await writeSmallFile(session.dir, 'manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
  return { ok: true };
}

async function persistManifestRing(): Promise<void> {
  if (!session?.manifest) return;
  session.tileRing.flush();
  session.manifest.tileRing = session.tileRing.serialize();
  await writeSmallFile(session.dir, 'manifest.json', new TextEncoder().encode(JSON.stringify(session.manifest)));
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, kind, ...payload } = ev.data as { id: number; kind: string; [k: string]: unknown };
  try {
    if (kind === 'checkWarm') {
      const res = await handleCheckWarm(payload as { key: string; fileSize: number; lastModified: number });
      const { transfers, ...rest } = res;
      postWorkerMessage({ id, ok: true, ...rest }, transfers);
    } else if (kind === 'beginCold') {
      const res = await handleBeginCold(payload as { key: string });
      postWorkerMessage({ id, ok: true, ...res });
    } else if (kind === 'appendScan') {
      handleAppendScan(payload);
      postWorkerMessage({ id, ok: true });
    } else if (kind === 'finalizeCold') {
      const res = await handleFinalizeCold(payload as Parameters<typeof handleFinalizeCold>[0]);
      postWorkerMessage({ id, ok: true, ...res });
    } else if (kind === 'lookupGuid') {
      const ids = session ? session.guid.lookupCandidates(payload.hashHi as number, payload.hashLo as number) : [];
      postWorkerMessage({ id, ok: true, ids });
    } else if (kind === 'lookupEntityRels') {
      const eid = payload.expressId as number;
      const psetIds = session ? session.props.lookupOne(eid) : [];
      const typeIds = session ? session.types.lookupOne(eid) : [];
      postWorkerMessage({ id, ok: true, psetIds, typeIds });
    } else if (kind === 'readTileProducts') {
      const productIds = session ? Uint32Array.from(session.tileProducts.lookupOne(payload.tileId as number)) : new Uint32Array(0);
      postWorkerMessage({ id, ok: true, productIds }, [productIds.buffer]);
    } else if (kind === 'lookupTileSideData') {
      const sorted = payload.sortedIds as Uint32Array;
      const voids = session ? session.voids.lookupSortedKeys(sorted) : { keys: new Uint32Array(0), vals: new Uint32Array(0) };
      const styles = session ? session.styles.lookupSortedKeys(sorted) : { keys: new Uint32Array(0), vals: new Uint32Array(0) };
      postWorkerMessage(
        { id, ok: true, voidKeys: voids.keys, voidVals: voids.vals, styleKeys: styles.keys, styleVals: styles.vals },
        [voids.keys.buffer, voids.vals.buffer, styles.keys.buffer, styles.vals.buffer],
      );
    } else if (kind === 'readCachedTile') {
      const buf = session ? session.tileRing.read(payload.tileId as number) : null;
      postWorkerMessage({ id, ok: true, buffer: buf }, buf ? [buf] : []);
    } else if (kind === 'writeCachedTile') {
      const written = session ? session.tileRing.write(payload.tileId as number, payload.buffer as ArrayBuffer) : false;
      if (written && payload.flushManifest) await persistManifestRing();
      postWorkerMessage({ id, ok: true, written });
    } else if (kind === 'flushManifest') {
      await persistManifestRing();
      postWorkerMessage({ id, ok: true });
    } else if (kind === 'close') {
      closeSession();
      postWorkerMessage({ id, ok: true });
    } else {
      throw new Error(`opfs-storage: unknown command ${kind}`);
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
