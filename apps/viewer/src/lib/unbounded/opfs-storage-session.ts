/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-owner OPFS storage session controller for unbounded local IFC files.
 *
 * Manages all `FileSystemSyncAccessHandle`s under `ifc-lite-unbounded-v1/m_<key>/`,
 * persists `blocks.bin`, `tiles_meta.bin`, `hlod.bin`, and `spatial_tree.bin` (`SPT2`),
 * writes `manifest.json` LAST as the commit marker (a half-written one does not
 * parse, so the next open scans the file again), and rolls back all
 * opened sync handles cleanly if any handle open or warm restore throws.
 */

import { GEOMETRY_OUTPUT_REVISION } from '../geometry-output-revision.js';
import { folderInUse, OWNER_FILE, removeOwnManifest } from './opfs-folder-owner.js';
import { isInUseStorageError, isLostStorageError } from './opfs-storage-error.js';
import { SortedU32PairTable, type SyncAccessHandleLike } from './sorted-run-table.js';
import { SortedGuidTable } from './sorted-guid-table.js';
import { clearColdIndexFiles, ShadowedRecordMask, SHADOWED_RECORDS_NAME } from './shadowed-record-file.js';
import { RING_SEGMENT_COUNT, SegmentedTileCacheRing } from './tile-cache-ring.js';
import {
  isOpfsNotFoundError,
  isValidUnboundedManifest,
  holdsContent,
  replaceContent,
  UNBOUNDED_MANIFEST_VERSION,
  type AppendScanPayload,
  type FinalizeColdPayload,
  type OpfsDirLike,
  type OpfsStorageHost,
  type UnboundedManifest,
  type WarmCheckResult,
} from './opfs-storage-host.js';

export {
  createBrowserOpfsHost,
  UNBOUNDED_MANIFEST_VERSION,
  UNBOUNDED_OPFS_ROOT_DIR,
  type AppendScanPayload,
  type FinalizeColdPayload,
  type OpfsDirLike,
  type OpfsStorageHost,
  type UnboundedManifest,
  type WarmCheckResult,
} from './opfs-storage-host.js';

type SessionPhase = 'cold-building' | 'ready' | 'failed';

interface ActiveSession {
  key: string;
  dir: OpfsDirLike;
  phase: SessionPhase;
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
  /**
   * `manifest.json`, open from the moment the index is published or restored. Every new tile saves the list, and
   * opening a file is a wait: if the browser never answers it, all later requests of the worker wait too (#14653).
   */
  manifestFile: SyncAccessHandleLike | null;
}

export class OpfsStorageController {
  private session: ActiveSession | null = null;

  constructor(readonly host: OpfsStorageHost) {}
  async probeSyncAccessHandle(): Promise<{ supported: boolean; reason?: string }> {
    return this.host.probeSyncAccessHandle();
  }

  isInUse(key: string): Promise<boolean> { return folderInUse(this.host, key); }

  close(): void { this.abandon(this.session?.handles ?? []); }

  /** Chrome never returns from closing files it has dropped (#14704). Those stay open, or no reply would go out. */
  private abandon(handles: SyncAccessHandleLike[], error?: unknown): void {
    for (const h of isLostStorageError(error) ? [] : handles) {
      try { h.close(); } catch { /* swallow-ok: handle cleanup */ }
    }
    this.session = null;
  }

  private async openTables(key: string, dir: OpfsDirLike, withRunFiles: boolean): Promise<ActiveSession> {
    const handles: SyncAccessHandleLike[] = [];
    const open = async (name: string) => { const h = await dir.openSync(name); handles.push(h); return h; };
    const makePair = async (name: string, bufMb: number) =>
      new SortedU32PairTable(withRunFiles ? await open(`${name}.run`) : null, await open(`${name}.sst`), bufMb * 1024 * 1024);
    try {
      const owner = await open(OWNER_FILE);
      // Owned now, so no other tab loses its manifest. It goes before a table is overwritten: after a crash it would name wrong data.
      if (withRunFiles) await dir.removeEntry('manifest.json');
      const props = new SortedU32PairTable(withRunFiles ? await open('props.run') : null, owner, 8 * 1024 * 1024);
      const types = await makePair('types', 2);
      const voids = await makePair('voids', 1);
      const styles = await makePair('styles', 4);
      const materials = await makePair('materials', 1);
      const tileProducts = await makePair('tile_products', 4);
      const guid = new SortedGuidTable(withRunFiles ? await open('guid.run') : null, await open('guid.sst'), 12 * 1024 * 1024);
      if (withRunFiles) await clearColdIndexFiles(dir);
      const ringHandles: SyncAccessHandleLike[] = [];
      for (let i = 0; i < RING_SEGMENT_COUNT; i++) {
        const rh = await open(`tiles_cache_${i}.bin`);
        if (withRunFiles) rh.truncate(0);
        ringHandles.push(rh);
      }
      return {
        key, dir, phase: withRunFiles ? 'cold-building' : 'ready', handles, props, types, voids, styles, materials, tileProducts, guid,
        tileRing: new SegmentedTileCacheRing(ringHandles), manifest: null, manifestFile: null,
      };
    } catch (err) {
      this.abandon(handles, err);
      throw err;
    }
  }

  private async openManifestFile(s: ActiveSession): Promise<SyncAccessHandleLike> {
    const file = s.manifestFile = await s.dir.openSync('manifest.json');
    s.handles.push(file);
    return file;
  }

  private saveManifest(s: ActiveSession): void {
    if (!s.manifestFile) throw new Error('opfs-storage: manifest.json is not open');
    replaceContent(s.manifestFile, 'manifest.json', new TextEncoder().encode(JSON.stringify(s.manifest)));
  }

  async checkWarm(msg: { key: string; fileSize: number; lastModified: number; folder?: string }): Promise<WarmCheckResult> {
    this.close();
    let dir: OpfsDirLike;
    try {
      dir = await this.host.getKeyDir(msg.key, false, msg.folder);
    } catch {
      // swallow-ok: cold cache miss when directory does not exist yet
      return { hit: false };
    }
    const manifestBuf = await dir.readSmallFile('manifest.json');
    if (!manifestBuf) return { hit: false };
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder().decode(manifestBuf)); }
    catch { return { hit: false }; /* swallow-ok: corrupt manifest JSON treated as cold miss */ }
    if (!isValidUnboundedManifest(parsed, msg.fileSize, msg.lastModified)) return { hit: false };

    const [blocksBuf, tilesMetaBuf, hlodBuf, protosBuf, spatialTreeBuf] = await Promise.all([
      dir.readSmallFile('blocks.bin'),
      dir.readSmallFile('tiles_meta.bin'),
      dir.readSmallFile('hlod.bin'),
      dir.readSmallFile('protos.bin'),
      dir.readSmallFile('spatial_tree.bin'),
    ]);
    const shadowedRecords = parsed.shadowedRecordBytes ? await dir.readFile?.(SHADOWED_RECORDS_NAME) : undefined;
    if (!blocksBuf || !tilesMetaBuf || (parsed.shadowedRecordBytes && shadowedRecords?.size !== parsed.shadowedRecordBytes)) return { hit: false };
    if (shadowedRecords && !(await new ShadowedRecordMask(shadowedRecords, msg.fileSize).isValid())) return { hit: false };

    let s: ActiveSession;
    try {
      s = await this.openTables(msg.key, dir, false);
    } catch (err) {
      if (isLostStorageError(err)) throw err;
      console.warn('[opfs-storage] warm table open failed; falling back to cold scan:', err);
      return { hit: false, inUse: isInUseStorageError(err) };
    }
    try {
      const tf = parsed.tableFences;
      s.props.loadExisting(tf.props.count, Uint32Array.from(tf.props.fences));
      s.types.loadExisting(tf.types.count, Uint32Array.from(tf.types.fences));
      s.voids.loadExisting(tf.voids.count, Uint32Array.from(tf.voids.fences));
      s.styles.loadExisting(tf.styles.count, Uint32Array.from(tf.styles.fences));
      s.materials.loadExisting(tf.materials.count, Uint32Array.from(tf.materials.fences));
      s.tileProducts.loadExisting(tf.tileProducts.count, Uint32Array.from(tf.tileProducts.fences));
      s.guid.loadExisting(tf.guid.count, Uint32Array.from(tf.guid.fenceHi), Uint32Array.from(tf.guid.fenceLo));
      s.tileRing.restore(parsed.tileRing);
      // All of it was read before the folder was ours. Another tab may have discarded or replaced the index since.
      if (!holdsContent(await this.openManifestFile(s), manifestBuf)) throw new Error('the stored index changed while it was opened');
      s.manifest = parsed;
      this.session = s;
    } catch (err) {
      this.abandon(s.handles, err);
      if (isLostStorageError(err)) throw err;
      console.warn('[opfs-storage] warm restore failed; falling back to cold scan:', err);
      return { hit: false, inUse: isInUseStorageError(err) };
    }

    const transfers: Transferable[] = [blocksBuf, tilesMetaBuf];
    for (const buf of [hlodBuf, protosBuf, spatialTreeBuf]) if (buf) transfers.push(buf);
    return {
      hit: true,
      manifest: parsed,
      blocksBuf,
      tilesMetaBuf,
      hlodBuf: hlodBuf ?? undefined,
      protosBuf: protosBuf ?? undefined,
      spatialTreeBuf: spatialTreeBuf ?? undefined,
      shadowedRecords: shadowedRecords ?? undefined,
      transfers,
    };
  }

  async beginCold(msg: { key: string }): Promise<{ directory?: FileSystemDirectoryHandle }> {
    this.close();
    const dir = await this.host.getKeyDir(msg.key, true);
    this.session = await this.openTables(msg.key, dir, true);
    return { directory: dir.handle };
  }

  appendScan(msg: AppendScanPayload): void {
    const s = this.session;
    if (!s || s.phase !== 'cold-building') throw new Error('opfs-storage: no active cold-building session');
    const pairInputs: Array<{ table: SortedU32PairTable; keys?: Uint32Array; vals?: Uint32Array; name: string }> = [
      { table: s.props, keys: msg.propKeys, vals: msg.propVals, name: 'props' },
      { table: s.types, keys: msg.typeKeys, vals: msg.typeVals, name: 'types' },
      { table: s.voids, keys: msg.voidKeys, vals: msg.voidVals, name: 'voids' },
      { table: s.styles, keys: msg.styleKeys, vals: msg.styleVals, name: 'styles' },
      { table: s.materials, keys: msg.matKeys, vals: msg.matVals, name: 'materials' },
      { table: s.tileProducts, keys: msg.tileKeys, vals: msg.tileProductIds, name: 'tileProducts' },
    ];
    // Validate the entire batch BEFORE appending any rows so rejected batches never partially mutate tables.
    const hasGuid = Boolean(msg.guidIds?.length || msg.guidHashLo?.length || msg.guidHashHi?.length);
    if (hasGuid) {
      if (!msg.guidIds || !msg.guidHashLo || !msg.guidHashHi
        || msg.guidIds.length !== msg.guidHashLo.length || msg.guidIds.length !== msg.guidHashHi.length) {
        throw new Error('opfs-storage: mismatched guid array lengths');
      }
    }
    for (const p of pairInputs) {
      if (!p.keys?.length && !p.vals?.length) continue;
      if (!p.keys || !p.vals || p.keys.length !== p.vals.length) {
        throw new Error(`opfs-storage: mismatched ${p.name} key/value array lengths`);
      }
    }
    try {
      if (msg.restart) {
        for (const { table } of pairInputs) table.discardPending();
        s.guid.discardPending();
      }
      if (hasGuid) s.guid.appendBatch(msg.guidHashLo!, msg.guidHashHi!, msg.guidIds!);
      for (const p of pairInputs) {
        if (p.keys?.length && p.vals?.length) p.table.appendBatch(p.keys, p.vals);
      }
    } catch (err) {
      // Discard the corrupted cold session on mid-append I/O failure so a later finalize cannot publish a partial batch.
      this.abandon(s.handles, err);
      throw err;
    }
  }

  async finalizeCold(msg: FinalizeColdPayload): Promise<{ ok: true }> {
    const s = this.session;
    if (!s) throw new Error('opfs-storage: no active session');
    if (s.phase !== 'cold-building') {
      throw new Error(`opfs-storage: cannot finalizeCold in session phase "${s.phase}"`);
    }
    // Mark failed before consuming sorted runs, and close handles on any failure so a broken finalize cannot retry or leak.
    s.phase = 'failed';
    try {
      const propsRes = s.props.finalize();
      const typesRes = s.types.finalize();
      const voidsRes = s.voids.finalize();
      const stylesRes = s.styles.finalize();
      const materialsRes = s.materials.finalize();
      const tileProdRes = s.tileProducts.finalize();
      const guidRes = s.guid.finalize();

      // Flush any tiles written prior to finalization before publishing their locations in manifest.json.
      s.tileRing.flush();
      await s.dir.writeSmallFile('blocks.bin', msg.blocksBuf);
      await s.dir.writeSmallFile('tiles_meta.bin', msg.tilesMetaBuf);
      if (msg.hlodBuf) await s.dir.writeSmallFile('hlod.bin', msg.hlodBuf);
      if (msg.spatialTreeBuf) await s.dir.writeSmallFile('spatial_tree.bin', msg.spatialTreeBuf);

      const manifest: UnboundedManifest = {
        ...msg.manifestBase,
        version: UNBOUNDED_MANIFEST_VERSION,
        geometryRevision: GEOMETRY_OUTPUT_REVISION,
        tableFences: {
          props: { count: propsRes.totalRecords, fences: Array.from(propsRes.fences) },
          types: { count: typesRes.totalRecords, fences: Array.from(typesRes.fences) },
          voids: { count: voidsRes.totalRecords, fences: Array.from(voidsRes.fences) },
          styles: { count: stylesRes.totalRecords, fences: Array.from(stylesRes.fences) },
          materials: { count: materialsRes.totalRecords, fences: Array.from(materialsRes.fences) },
          tileProducts: { count: tileProdRes.totalRecords, fences: Array.from(tileProdRes.fences) },
          guid: { count: guidRes.totalRecords, fenceHi: Array.from(guidRes.fenceHi), fenceLo: Array.from(guidRes.fenceLo) },
        },
        tileRing: s.tileRing.serialize(),
      };
      await this.openManifestFile(s);
      s.manifest = manifest;
      this.saveManifest(s);
      s.phase = 'ready';
      return { ok: true };
    } catch (err) {
      this.abandon(s.handles, err);
      throw err;
    }
  }

  async invalidate(key: string): Promise<void> {
    if (this.session?.key === key) {
      // Its first handle is the owner's: kept until the manifest is gone, or another tab could open the old index.
      const { dir, handles } = this.session, owner = handles.shift();
      this.close();
      return removeOwnManifest(dir, owner);
    }
    let dir: OpfsDirLike;
    try {
      dir = await this.host.getKeyDir(key, false);
    } catch (err) {
      if (isOpfsNotFoundError(err)) return;
      throw err;
    }
    await removeOwnManifest(dir);
  }

  private requireReadySession(): ActiveSession {
    if (!this.session || this.session.phase !== 'ready') {
      throw new Error('opfs-storage: no ready session');
    }
    return this.session;
  }

  lookupGuid(hashHi: number, hashLo: number): number[] {
    return this.requireReadySession().guid.lookupCandidates(hashHi, hashLo);
  }

  lookupEntityRels(expressId: number): { psetIds: number[]; typeIds: number[] } {
    const s = this.requireReadySession();
    return { psetIds: s.props.lookupOne(expressId), typeIds: s.types.lookupOne(expressId) };
  }

  readTileProducts(tileId: number): Uint32Array {
    return Uint32Array.from(this.requireReadySession().tileProducts.lookupOne(tileId));
  }

  /**
   * Resolve the exact tile ID owning `productId` via `tile_products.sst`.
   * Checks `hintTileId` in O(1) first when provided, falling back to an
   * O(1)-RAM streaming scan over finalized `tile_products.sst` pages.
   */
  findTileForProduct(productId: number, hintTileId?: number): number | null {
    const s = this.requireReadySession();
    if (!Number.isInteger(productId) || productId < 0 || productId > 0xffffffff) return null;
    const uid = productId >>> 0;
    if (hintTileId !== undefined && Number.isInteger(hintTileId) && hintTileId >= 0 && hintTileId <= 0xffffffff) {
      if (s.tileProducts.lookupOne(hintTileId >>> 0).some(id => id >>> 0 === uid)) return hintTileId >>> 0;
    }
    return s.tileProducts.findFirstKeyForValue(uid);
  }

  findTilesForProducts(productIds: Uint32Array): Uint32Array { return this.requireReadySession().tileProducts.findFirstKeysForValues(productIds); }

  lookupTileSideData(sortedIds: Uint32Array): {
    voidKeys: Uint32Array; voidVals: Uint32Array;
    styleKeys: Uint32Array; styleVals: Uint32Array;
    matKeys: Uint32Array; matVals: Uint32Array;
    typeKeys: Uint32Array; typeVals: Uint32Array;
  } {
    const s = this.requireReadySession();
    // Bound each reply while reading the table, before allocating transferable arrays.
    const maxPairs = 262_144;
    const voids = s.voids.lookupSortedKeys(sortedIds, maxPairs);
    const styles = s.styles.lookupSortedKeys(sortedIds, maxPairs);
    const types = s.types.lookupSortedKeys(sortedIds, maxPairs);
    const mats = s.materials.lookupSortedKeys(sortedIds, maxPairs);
    return {
      voidKeys: voids.keys, voidVals: voids.vals,
      styleKeys: styles.keys, styleVals: styles.vals,
      matKeys: mats.keys, matVals: mats.vals,
      typeKeys: types.keys, typeVals: types.vals,
    };
  }

  readCachedTile(tileId: number): ArrayBuffer | null {
    return this.requireReadySession().tileRing.read(tileId);
  }

  async writeCachedTile(tileId: number, buffer: ArrayBuffer, flushManifest = false): Promise<boolean> {
    const s = this.session;
    if (!s || s.phase === 'failed') throw new Error('opfs-storage: no active session');
    const rotBefore = s.tileRing.rotationCount;
    const written = s.tileRing.write(tileId, buffer);
    const rotated = s.tileRing.rotationCount !== rotBefore;
    if (s.manifest && ((written && flushManifest) || rotated)) await this.flushManifest();
    return written;
  }

  async flushManifest(): Promise<void> {
    const s = this.requireReadySession();
    if (!s.manifest) throw new Error('opfs-storage: manifest unavailable');
    // Tiles first: the list must never name one that is not on disk yet.
    s.tileRing.flush();
    s.manifest.tileRing = s.tileRing.serialize();
    this.saveManifest(s);
  }
}
