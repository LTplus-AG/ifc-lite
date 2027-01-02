/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Complete STEP source carried beside a room's IFCX collaboration snapshot.
 *
 * The snapshot deliberately stores only IfcRoot-shaped structure. A STEP
 * source retains resource-level representation rows, which are required by
 * the symbolic 2D extractor (notably IfcAnnotationFillArea). Geometry still
 * hydrates from the room's content-addressed mesh blobs.
 */

import { IfcParser, unwrapIfcZipWithResources, type IfcDataStore } from '@ifc-lite/parser';
import type { BlobStore, DeclaredQuantity, LocalPlacement, ModelSlotRef, PropertyValue as CollabPropertyValue } from '@ifc-lite/collab';
import { roomSlotPath } from './model-slot-ref';
import { fileRecordId, isFileRecordUnchanged, isPlacementUnchanged, OPENING_HOST_CLASS } from './file-records';
import { notesByEntity } from './room-quantity-types';
import type { RoomStepAddition, RoomSymbolicSource } from './room-symbolic-source';
import { collabNotice, roomNoticeError } from './collab-notices';

const CONTENT_HASH = /^[0-9a-f]{32}$/;
const MAX_PORTABLE_STEP_SOURCE_BYTES = 96 * 1024 * 1024;

async function fetchSource(store: BlobStore, hash: string): Promise<Uint8Array> {
  if (!CONTENT_HASH.test(hash)) throw roomNoticeError(collabNotice.roomSourceInvalid());
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await store.get(hash);
    } catch (error) {
      lastError = error;
    }
    if (bytes) {
      if (bytes.byteLength > MAX_PORTABLE_STEP_SOURCE_BYTES) {
        throw roomNoticeError(collabNotice.roomSourceTooLarge());
      }
      if (!store.hashBytes) {
        throw roomNoticeError(collabNotice.roomSourceUnverified());
      }
      if (store.hashBytes(bytes) !== hash) {
        throw roomNoticeError(collabNotice.roomSourceMismatch());
      }
      return bytes;
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 150 : 600));
  }
  const detail = lastError instanceof Error ? lastError.message : '';
  throw roomNoticeError(
    detail ? collabNotice.roomSourceUnavailableWithError(detail) : collabNotice.roomSourceUnavailable(),
    { cause: lastError },
  );
}

export type ParsedRoomStepSource = Omit<RoomSymbolicSource, 'ownerIds' | 'added' | 'current' | 'quantityNotes' | keyof RoomNow>;

type RoomNow = Pick<
  RoomSymbolicSource,
  'placements' | 'baselines' | 'points' | 'pointCarrierYaws' | 'nativePoints'
  | 'structuredPsets' | 'structuredQuantities' | 'structuredAttributes'
  | 'sharedRecords' | 'changedSharedRecords' | 'otherPlacements' | 'additions'
>;

interface StructuredEntityState {
  meta?: Record<string, unknown>;
  attributes: Record<string, unknown>;
  psets: Record<string, Record<string, CollabPropertyValue>>;
  quantities: Record<string, Record<string, number>>;
}

/** Fetch and parse immutable portable STEP bytes; safe to cache by blob hash. */
export async function loadRoomStepSource(
  store: BlobStore,
  hash: string,
  format: 'step' | 'ifczip' = 'step',
): Promise<ParsedRoomStepSource> {
  const uploaded = await fetchSource(store, hash);
  let bytes = uploaded;
  let resources: ParsedRoomStepSource['resources'];
  if (format === 'ifczip') {
    const archiveBuffer = uploaded.buffer.slice(
      uploaded.byteOffset, uploaded.byteOffset + uploaded.byteLength,
    ) as ArrayBuffer;
    const archive = await unwrapIfcZipWithResources(archiveBuffer, MAX_PORTABLE_STEP_SOURCE_BYTES);
    bytes = new Uint8Array(archive.model);
    if (bytes.byteLength > MAX_PORTABLE_STEP_SOURCE_BYTES) {
      throw roomNoticeError(collabNotice.roomExtractedTooLarge());
    }
    if (archive.resourcesIncomplete) {
      throw roomNoticeError(collabNotice.roomSidecarTooLarge());
    }
    resources = {
      modelPath: archive.modelPath,
      resources: archive.originalResources,
    };
  }
  const copy = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer.slice(0)
    : bytes.slice().buffer;
  const dataStore: IfcDataStore = await new IfcParser().parseColumnar(copy);
  const seededIds = new Set<number>();
  // @raw-entity-enumeration-ok the portable STEP blob was fetched and freshly parsed above; no live mutation overlay exists here.
  for (const [expressId] of dataStore.entityIndex.byId.entries()) {
    // Match buildStepSeedSource exactly. Some synthetic/test sources use
    // non-canonical GlobalId strings, and the seeder deliberately preserves
    // those paths instead of rejecting an otherwise shareable model.
    if (dataStore.entities.getGlobalId(expressId)) seededIds.add(expressId);
  }
  return { dataStore, source: dataStore.source, seededIds, resources };
}

/** What the document holds of an entity, read when it is asked for. */
export interface RoomEntityReads {
  placementForPath?: (path: string) => LocalPlacement | null | undefined;
  baselineForPath?: (path: string) => LocalPlacement | null | undefined;
  pointForPath?: (path: string) => [number, number, number] | null | undefined;
  pointProvenanceForPath?: (path: string) => {
    carrierYaws: ReadonlyArray<readonly [number, number]> | null;
    nativePoint: [number, number, number] | null;
  } | null | undefined;
  structuredForPath?: (path: string) => StructuredEntityState | null | undefined;
  /** File-backed tree relationship paths dropped from the settled snapshot (#14789). */
  droppedRecordPaths?: () => Iterable<string>;
  heldWalls?: ReadonlySet<string>;
  /** Every note on what a quantity measures. */
  declaredQuantities?: () => readonly DeclaredQuantity[];
  /** False once the room has an entity the reconstruction lacks, or the other way round. */
  sameEntities?: () => boolean;
  /** True when the room slot was seeded with `IfcTypeObject.HasPropertySets` (#15360). */
  typeOwnPsetsSeeded?: () => boolean;
  /** True when the room slot was seeded with ordinary elements' `ObjectType` column. */
  objectTypeSeeded?: () => boolean;
}

/** Bind cached portable rows to one current reconstruction's synthetic ids. */
export function bindRoomStepSource(
  parsed: ParsedRoomStepSource,
  slot: ModelSlotRef & { movesAlong?: 'model' },
  roomPathToId: ReadonlyMap<string, number>,
  {
    placementForPath, baselineForPath, pointForPath, pointProvenanceForPath,
    structuredForPath, droppedRecordPaths, declaredQuantities, sameEntities, heldWalls, typeOwnPsetsSeeded, objectTypeSeeded,
  }: RoomEntityReads = {},
): RoomSymbolicSource {
  const ownerIds = new Map<number, number>(), paths = new Map<number, string>();
  const deletedHosts = new Set<number>();
  for (const expressId of parsed.seededIds) {
    const path = roomSlotPath(slot, parsed.dataStore.entities.getGlobalId(expressId)!);
    paths.set(expressId, path);
    const targetId = roomPathToId.get(path);
    if (targetId !== undefined) ownerIds.set(expressId, targetId);
    else if (heldWalls?.has(path) && !structuredForPath?.(path)
      && OPENING_HOST_CLASS.test(parsed.dataStore.entities.getTypeName(expressId))) deletedHosts.add(expressId);
  }
  // The one place that says what was added in the room. `additions` below takes from it what an export can write.
  const seeded = new Set(paths.values()), added = new Map<number, number | null>();
  for (const [path, roomId] of roomPathToId) {
    if (seeded.has(path)) continue;
    const sourceId = structuredForPath?.(path)?.meta?.['ifc-lite::sourceExpressId'];
    added.set(roomId, typeof sourceId === 'number' ? sourceId : null);
  }
  const readRoom = (): RoomNow => {
    const placements = new Map<number, LocalPlacement>(), baselines = new Map<number, LocalPlacement>();
    const points = new Map<number, [number, number, number]>();
    const pointCarrierYaws = new Map<number, ReadonlyArray<readonly [number, number]>>();
    const nativePoints = new Map<number, [number, number, number]>();
    const structuredPsets = new Map<number, StructuredEntityState['psets']>();
    const structuredQuantities = new Map<number, StructuredEntityState['quantities']>();
    const structuredAttributes = new Map<number, StructuredEntityState['attributes']>();
    const otherPlacements = new Set<number>();
    for (const [expressId, path] of paths) {
      const placement = placementForPath?.(path), baseline = baselineForPath?.(path), point = pointForPath?.(path);
      if (placement) placements.set(expressId, placement);
      if (baseline) baselines.set(expressId, baseline);
      if (point) points.set(expressId, point);
      const prov = pointProvenanceForPath?.(path);
      if (prov?.carrierYaws) pointCarrierYaws.set(expressId, prov.carrierYaws);
      if (prov?.nativePoint) nativePoints.set(expressId, prov.nativePoint);
      const structured = structuredForPath?.(path);
      if (structured) {
        structuredPsets.set(expressId, structured.psets);
        structuredQuantities.set(expressId, structured.quantities);
        structuredAttributes.set(expressId, structured.attributes);
        if (!isPlacementUnchanged(parsed.dataStore, slot, expressId, structured.attributes)) otherPlacements.add(expressId);
      }
    }
    const sharedRecords = new Map<number, number>(), changedSharedRecords = new Set<number>();
    for (const [path, targetId] of roomPathToId) {
      const expressId = fileRecordId(slot, path);
      if (expressId === null) continue;
      if (isFileRecordUnchanged(parsed.dataStore, slot, expressId, structuredForPath?.(path)?.attributes)) {
        sharedRecords.set(expressId, targetId);
      } else {
        changedSharedRecords.add(expressId);
      }
    }
    for (const path of droppedRecordPaths?.() ?? []) {
      const expressId = fileRecordId(slot, path);
      if (expressId !== null) changedSharedRecords.add(expressId);
    }
    const additions = new Map<number, RoomStepAddition>();
    for (const [path, id] of roomPathToId) {
      if (added.get(id) !== null) continue; // an element or a record of the file
      const row = structuredForPath?.(path);
      if (!row || Object.keys(row.psets).length || Object.keys(row.quantities).length) continue;
      const code = (row.attributes['bsi::ifc::class'] as { code?: unknown } | undefined)?.code;
      if (typeof code !== 'string') continue;
      const attributes = Object.fromEntries(Object.entries(row.attributes).filter(([key]) => key.startsWith('bsi::ifc::prop::')));
      // A snapshot-only object has no portable STEP row. Never invent one.
      if (row.meta?.['ifc-lite::stepRecord'] === 1 && Object.keys(attributes).length > 0) {
        const placement = placementForPath?.(path);
        if (!placement && 'usd::xformop' in row.attributes) continue;
        additions.set(id, {
          path, ifcClass: code, attributes,
          ...(placement && { placement, baseline: baselineForPath?.(path) ?? undefined, hasPoint: !!pointForPath?.(path) }),
        });
      }
    }
    return {
      placements, baselines, points, pointCarrierYaws, nativePoints,
      structuredPsets, structuredQuantities, structuredAttributes,
      sharedRecords, changedSharedRecords, otherPlacements, additions,
    };
  };
  const source: RoomSymbolicSource = {
    ...parsed,
    ownerIds,
    deletedHosts,
    added,
    movesAlongModel: slot.movesAlong === 'model',
    typeOwnPsetsSeeded: typeOwnPsetsSeeded?.() === true,
    objectTypeSeeded: objectTypeSeeded?.() === true,
    ...readRoom(),
  };
  source.current = () => sameEntities?.() === false ? null
    : { ...source, ...readRoom(), typeOwnPsetsSeeded: typeOwnPsetsSeeded?.() === true, objectTypeSeeded: objectTypeSeeded?.() === true, quantityNotes: declaredQuantities && notesByEntity(declaredQuantities(), paths) };
  return source;
}

/** Parse one portable source and key its GUID-bearing roots to this room slot. */
export async function parseRoomStepSource(
  store: BlobStore,
  hash: string,
  slot: ModelSlotRef,
  roomPathToId: ReadonlyMap<string, number>,
): Promise<RoomSymbolicSource> {
  return bindRoomStepSource(await loadRoomStepSource(store, hash), slot, roomPathToId);
}
