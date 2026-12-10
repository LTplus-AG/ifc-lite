/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-owner OPFS storage session controller for unbounded local IFC files.
 *
 * Manages all `FileSystemSyncAccessHandle`s under `ifc-lite-unbounded-v1/m_<key>/`,
 * persists `blocks.bin`, `tiles_meta.bin`, `hlod.bin`, and `spatial_tree.bin` (`SPT2`),
 * writes `manifest.json` LAST as the atomic commit marker, and rolls back all
 * opened sync handles cleanly if any handle open or warm restore throws.
 */

import { SortedU32PairTable, type SyncAccessHandleLike } from './sorted-run-table.js';
import { SortedGuidTable } from './sorted-guid-table.js';
import { RING_SEGMENT_COUNT, SegmentedTileCacheRing } from './tile-cache-ring.js';
import {
  isValidUnboundedManifest,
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

interface ActiveSession {
  key: string;
  dir: OpfsDirLike;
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

export class OpfsStorageController {
  private readonly host: OpfsStorageHost;
  private session: ActiveSession | null = null;

  constructor(host: OpfsStorageHost) {
    this.host = host;
  }

  async probeSyncAccessHandle(): Promise<{ supported: boolean; reason?: string }> {
    return this.host.probeSyncAccessHandle();
  }

  close(): void {
    if (!this.session) return;
    for (const h of this.session.handles) {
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
      const props = await makePair('props', 8);
      const types = await makePair('types', 2);
      const voids = await makePair('voids', 1);
      const styles = await makePair('styles', 4);
      const materials = await makePair('materials', 1);
      const tileProducts = await makePair('tile_products', 4);
      const guid = new SortedGuidTable(withRunFiles ? await open('guid.run') : null, await open('guid.sst'), 12 * 1024 * 1024);
      const ringHandles: SyncAccessHandleLike[] = [];
      for (let i = 0; i < RING_SEGMENT_COUNT; i++) {
        const rh = await open(`tiles_cache_${i}.bin`);
        if (withRunFiles) rh.truncate(0);
        ringHandles.push(rh);
      }
      return {
        key, dir, handles, props, types, voids, styles, materials, tileProducts, guid,
        tileRing: new SegmentedTileCacheRing(ringHandles), manifest: null,
      };
    } catch (err) {
      for (const h of handles) {
        try { h.close(); } catch { /* swallow-ok: rollback partially opened handles */ }
      }
      throw err;
    }
  }

  async checkWarm(msg: { key: string; fileSize: number; lastModified: number }): Promise<WarmCheckResult> {
    this.close();
    let dir: OpfsDirLike;
    try {
      dir = await this.host.getKeyDir(msg.key, false);
    } catch {
      // swallow-ok: cold cache miss when directory does not exist yet
      return { hit: false };
    }
    const manifestBuf = await dir.readSmallFile('manifest.json');
    if (!manifestBuf) return { hit: false };
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(manifestBuf));
    } catch {
      // swallow-ok: corrupt manifest JSON treated as cold miss
      return { hit: false };
    }
    if (!isValidUnboundedManifest(parsed, msg.fileSize, msg.lastModified)) return { hit: false };

    const [blocksBuf, tilesMetaBuf, hlodBuf, protosBuf, spatialTreeBuf] = await Promise.all([
      dir.readSmallFile('blocks.bin'),
      dir.readSmallFile('tiles_meta.bin'),
      dir.readSmallFile('hlod.bin'),
      dir.readSmallFile('protos.bin'),
      dir.readSmallFile('spatial_tree.bin'),
    ]);
    if (!blocksBuf || !tilesMetaBuf) return { hit: false };

    let s: ActiveSession;
    try {
      s = await this.openTables(msg.key, dir, false);
    } catch (err) {
      console.warn('[opfs-storage] warm table open failed; falling back to cold scan:', err);
      return { hit: false };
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
      s.manifest = parsed;
      this.session = s;
    } catch (err) {
      for (const h of s.handles) {
        try { h.close(); } catch { /* swallow-ok: close on corrupt restore */ }
      }
      console.warn('[opfs-storage] warm restore failed; falling back to cold scan:', err);
      return { hit: false };
    }

    const transfers: Transferable[] = [blocksBuf, tilesMetaBuf];
    if (hlodBuf) transfers.push(hlodBuf);
    if (protosBuf) transfers.push(protosBuf);
    if (spatialTreeBuf) transfers.push(spatialTreeBuf);
    return {
      hit: true,
      manifest: parsed,
      blocksBuf,
      tilesMetaBuf,
      hlodBuf: hlodBuf ?? undefined,
      protosBuf: protosBuf ?? undefined,
      spatialTreeBuf: spatialTreeBuf ?? undefined,
      transfers,
    };
  }

  async beginCold(msg: { key: string }): Promise<{ quotaBytes: number; usageBytes: number }> {
    this.close();
    const est = await this.host.estimateQuota();
    const dir = await this.host.getKeyDir(msg.key, true);
    await Promise.all([
      dir.removeEntry('manifest.json'),
      dir.removeEntry('blocks.bin'),
      dir.removeEntry('tiles_meta.bin'),
      dir.removeEntry('hlod.bin'),
      dir.removeEntry('protos.bin'),
      dir.removeEntry('spatial_tree.bin'),
    ]);
    this.session = await this.openTables(msg.key, dir, true);
    return est;
  }

  appendScan(msg: AppendScanPayload): void {
    const s = this.session;
    if (!s) throw new Error('opfs-storage: no active session');
    const appendPair = (table: SortedU32PairTable, keys: Uint32Array | undefined, vals: Uint32Array | undefined, name: string) => {
      if (!keys?.length && !vals?.length) return;
      if (!keys || !vals || keys.length !== vals.length) {
        throw new Error(`opfs-storage: mismatched ${name} key/value array lengths`);
      }
      table.appendBatch(keys, vals);
    };
    if (msg.guidIds?.length || msg.guidHashLo?.length || msg.guidHashHi?.length) {
      if (!msg.guidIds || !msg.guidHashLo || !msg.guidHashHi
        || msg.guidIds.length !== msg.guidHashLo.length || msg.guidIds.length !== msg.guidHashHi.length) {
        throw new Error('opfs-storage: mismatched guid array lengths');
      }
      s.guid.appendBatch(msg.guidHashLo, msg.guidHashHi, msg.guidIds);
    }
    appendPair(s.props, msg.propKeys, msg.propVals, 'props');
    appendPair(s.types, msg.typeKeys, msg.typeVals, 'types');
    appendPair(s.voids, msg.voidKeys, msg.voidVals, 'voids');
    appendPair(s.styles, msg.styleKeys, msg.styleVals, 'styles');
    appendPair(s.materials, msg.matKeys, msg.matVals, 'materials');
    appendPair(s.tileProducts, msg.tileKeys, msg.tileProductIds, 'tileProducts');
  }

  async finalizeCold(msg: FinalizeColdPayload): Promise<{ ok: true }> {
    const s = this.session;
    if (!s) throw new Error('opfs-storage: no active session');
    const propsRes = s.props.finalize();
    const typesRes = s.types.finalize();
    const voidsRes = s.voids.finalize();
    const stylesRes = s.styles.finalize();
    const materialsRes = s.materials.finalize();
    const tileProdRes = s.tileProducts.finalize();
    const guidRes = s.guid.finalize();

    await s.dir.writeSmallFile('blocks.bin', msg.blocksBuf);
    await s.dir.writeSmallFile('tiles_meta.bin', msg.tilesMetaBuf);
    if (msg.hlodBuf) await s.dir.writeSmallFile('hlod.bin', msg.hlodBuf);
    if (msg.spatialTreeBuf) await s.dir.writeSmallFile('spatial_tree.bin', msg.spatialTreeBuf);

    const manifest: UnboundedManifest = {
      ...msg.manifestBase,
      version: UNBOUNDED_MANIFEST_VERSION,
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
    s.manifest = manifest;
    await s.dir.writeSmallFile('manifest.json', new TextEncoder().encode(JSON.stringify(manifest)));
    return { ok: true };
  }

  async invalidate(key: string): Promise<void> {
    if (this.session?.key === key) this.close();
    try {
      const dir = await this.host.getKeyDir(key, false);
      await dir.removeEntry('manifest.json');
    } catch {
      // swallow-ok: already absent
    }
  }

  lookupGuid(hashHi: number, hashLo: number): number[] {
    return this.session ? this.session.guid.lookupCandidates(hashHi, hashLo) : [];
  }

  lookupEntityRels(expressId: number): { psetIds: number[]; typeIds: number[] } {
    if (!this.session) return { psetIds: [], typeIds: [] };
    return {
      psetIds: this.session.props.lookupOne(expressId),
      typeIds: this.session.types.lookupOne(expressId),
    };
  }

  readTileProducts(tileId: number): Uint32Array {
    return this.session ? Uint32Array.from(this.session.tileProducts.lookupOne(tileId)) : new Uint32Array(0);
  }

  lookupTileSideData(sortedIds: Uint32Array): {
    voidKeys: Uint32Array; voidVals: Uint32Array;
    styleKeys: Uint32Array; styleVals: Uint32Array;
    matKeys: Uint32Array; matVals: Uint32Array;
  } {
    if (!this.session) {
      const empty = () => new Uint32Array(0);
      return { voidKeys: empty(), voidVals: empty(), styleKeys: empty(), styleVals: empty(), matKeys: empty(), matVals: empty() };
    }
    const voids = this.session.voids.lookupSortedKeys(sortedIds);
    const styles = this.session.styles.lookupSortedKeys(sortedIds);
    const mats = this.session.materials.lookupSortedKeys(sortedIds);
    return {
      voidKeys: voids.keys, voidVals: voids.vals,
      styleKeys: styles.keys, styleVals: styles.vals,
      matKeys: mats.keys, matVals: mats.vals,
    };
  }

  readCachedTile(tileId: number): ArrayBuffer | null {
    return this.session ? this.session.tileRing.read(tileId) : null;
  }

  async writeCachedTile(tileId: number, buffer: ArrayBuffer, flushManifest = false): Promise<boolean> {
    if (!this.session) return false;
    const written = this.session.tileRing.write(tileId, buffer);
    if (written && flushManifest) await this.flushManifest();
    return written;
  }

  async flushManifest(): Promise<void> {
    if (!this.session?.manifest) return;
    this.session.tileRing.flush();
    this.session.manifest.tileRing = this.session.tileRing.serialize();
    await this.session.dir.writeSmallFile('manifest.json', new TextEncoder().encode(JSON.stringify(this.session.manifest)));
  }
}
