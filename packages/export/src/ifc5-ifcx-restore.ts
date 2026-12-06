/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Restore an IFCX document from an IFC4 STEP store created by
 * {@link exportNativeIfcxToStep}. Re-hydrates every entry listed in
 * `meshRefs` directly from the native IFC4 `IfcTriangulatedFaceSet` +
 * `IfcCartesianPointList3D` records and reconciles pending STEP attribute
 * mutations into an IFCX overlay layer.
 */

import { asSourceBytes, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { IfcTypeEnum } from '@ifc-lite/data';
import { ifcGuidToUuid, isValidIfcGuid } from '@ifc-lite/encoding';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { ATTR, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import type { Ifc5ExportOptions, Ifc5ExportResult } from './ifc5-exporter.js';
import { IFCX_DOC_CHUNK_PREFIX, IFCX_DOC_PSET_NAME } from './ifcx-step-native.js';
import { utf8ByteLength } from './ifc5-step-roundtrip.js';
import { withoutComments } from './step-comment-skip.js';

interface StoredIfcxPayload {
  formatVersion: number;
  header: IfcxFile['header'];
  imports: IfcxFile['imports'];
  schemas: IfcxFile['schemas'];
  meshRefs?: Array<[number, number]>;
  guidToPath?: Record<string, string>;
  data: IfcxNode[];
}

function isNumberChar(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || code === 0x2b || code === 0x2d
    || code === 0x2e || code === 0x45 || code === 0x65;
}

/** Fast comment-aware linear parser for `IFCCARTESIANPOINTLIST3D(((x,y,z),...));`. */
function parsePointList3D(rawLine: string): number[][] {
  const line = withoutComments(rawLine);
  const typeIdx = line.toUpperCase().indexOf('IFCCARTESIANPOINTLIST3D');
  if (typeIdx < 0) throw new Error('Expected IFCCARTESIANPOINTLIST3D record.');
  const open = line.indexOf('(', typeIdx);
  if (open < 0) throw new Error('Malformed IFCCARTESIANPOINTLIST3D record.');
  const points: number[][] = [];
  let i = open + 1;
  const n = line.length;
  while (i < n && line.charCodeAt(i) !== 0x28) i++;
  if (i >= n) throw new Error('Malformed IFCCARTESIANPOINTLIST3D CoordList.');
  i++;
  while (i < n) {
    const c = line.charCodeAt(i);
    if (c === 0x29) break;
    if (c === 0x28) {
      i++;
      const coords: number[] = [];
      while (i < n) {
        while (i < n && !isNumberChar(line.charCodeAt(i)) && line.charCodeAt(i) !== 0x29) i++;
        if (i >= n || line.charCodeAt(i) === 0x29) {
          i++;
          break;
        }
        const start = i;
        while (i < n && isNumberChar(line.charCodeAt(i))) i++;
        const num = Number(line.slice(start, i));
        if (!Number.isFinite(num)) throw new Error(`Invalid coordinate in IFCCARTESIANPOINTLIST3D: ${line.slice(start, i)}`);
        coords.push(num);
      }
      if (coords.length !== 3) throw new Error(`Expected 3D point in IFCCARTESIANPOINTLIST3D, got ${coords.length} coords.`);
      points.push(coords);
    } else {
      i++;
    }
  }
  if (points.length === 0) throw new Error('Empty CoordList in IFCCARTESIANPOINTLIST3D.');
  return points;
}

/** Fast comment-aware linear parser for `IFCTRIANGULATEDFACESET(#pts,$,$,((i1,i2,i3),...),$);`. */
function parseTriangulatedFaceSet(rawLine: string): { pointsId: number; faceVertexIndices: number[] } {
  const line = withoutComments(rawLine);
  const typeIdx = line.toUpperCase().indexOf('IFCTRIANGULATEDFACESET');
  if (typeIdx < 0) throw new Error('Expected IFCTRIANGULATEDFACESET record.');
  const open = line.indexOf('(', typeIdx);
  if (open < 0) throw new Error('Malformed IFCTRIANGULATEDFACESET record.');
  let i = open + 1;
  const n = line.length;

  const hash = line.indexOf('#', i);
  if (hash < 0) throw new Error('IFCTRIANGULATEDFACESET missing Coordinates reference.');
  let idEnd = hash + 1;
  while (idEnd < n && line.charCodeAt(idEnd) >= 0x30 && line.charCodeAt(idEnd) <= 0x39) idEnd++;
  const pointsId = Number(line.slice(hash + 1, idEnd));
  if (!Number.isSafeInteger(pointsId) || pointsId <= 0) throw new Error('Invalid IFCTRIANGULATEDFACESET Coordinates id.');

  // Advance across 3 top-level commas (skipping Coordinates, Normals, Closed) to reach CoordIndex
  let depth = 0;
  let commas = 0;
  i = idEnd;
  while (i < n && commas < 3) {
    const c = line.charCodeAt(i);
    if (c === 0x28) depth++;
    else if (c === 0x29) depth--;
    else if (c === 0x2c && depth === 0) commas++;
    i++;
  }
  if (commas !== 3) throw new Error('IFCTRIANGULATEDFACESET missing CoordIndex slot.');

  while (i < n && line.charCodeAt(i) !== 0x28) i++;
  if (i >= n) throw new Error('Malformed IFCTRIANGULATEDFACESET CoordIndex.');
  i++;

  const faceVertexIndices: number[] = [];
  while (i < n) {
    const c = line.charCodeAt(i);
    if (c === 0x29) break;
    if (c === 0x28) {
      i++;
      let count = 0;
      while (i < n) {
        while (i < n && (line.charCodeAt(i) < 0x30 || line.charCodeAt(i) > 0x39) && line.charCodeAt(i) !== 0x29) i++;
        if (i >= n || line.charCodeAt(i) === 0x29) {
          i++;
          break;
        }
        const start = i;
        while (i < n && line.charCodeAt(i) >= 0x30 && line.charCodeAt(i) <= 0x39) i++;
        const idx = Number(line.slice(start, i)) - 1;
        if (!Number.isInteger(idx) || idx < 0) throw new Error('Invalid triangle vertex index in IFCTRIANGULATEDFACESET.');
        faceVertexIndices.push(idx);
        count++;
      }
      if (count !== 3) throw new Error(`Expected 3 indices per face in IFCTRIANGULATEDFACESET, got ${count}.`);
    } else {
      i++;
    }
  }
  if (faceVertexIndices.length === 0) throw new Error('Empty CoordIndex in IFCTRIANGULATEDFACESET.');
  return { pointsId, faceVertexIndices };
}

function findProjectExpressId(dataStore: IfcDataStore): number | null {
  const { entities } = dataStore;
  for (let i = 0; i < entities.count; i++) {
    if (entities.typeEnum[i] === IfcTypeEnum.IfcProject) return entities.expressId[i];
  }
  return null;
}

function readIfcxDocPset(dataStore: IfcDataStore, projectId: number): Array<{ name: string; value: unknown }> | null {
  const eager = dataStore.properties?.getForEntity(projectId) ?? [];
  const eagerMatch = eager.find((s) => s.name === IFCX_DOC_PSET_NAME);
  if (eagerMatch) return eagerMatch.properties;

  const onDemand = extractPropertiesOnDemand(dataStore, projectId);
  const odMatch = onDemand.find((s) => s.name === IFCX_DOC_PSET_NAME);
  return odMatch ? odMatch.properties : null;
}

/**
 * If `dataStore` was created by {@link exportNativeIfcxToStep} (carries
 * `IfcLite_IfcxDocument` on `IfcProject`), restore the exact IFCX document and
 * re-hydrate every native `IfcTriangulatedFaceSet` back into `usd::usdgeom::mesh`.
 */
export function tryRestoreIfcxFromStep(
  dataStore: IfcDataStore,
  mutationView: MutablePropertyView | null,
  options: Ifc5ExportOptions,
): Ifc5ExportResult | undefined {
  if (!options.preserveStep || options.visibleOnly) return undefined;
  const projectId = findProjectExpressId(dataStore);
  if (projectId === null) return undefined;

  const props = readIfcxDocPset(dataStore, projectId);
  if (!props || props.length === 0) return undefined;

  const indexedChunks: Array<{ idx: number; text: string }> = [];
  for (const prop of props) {
    if (!prop.name.startsWith(IFCX_DOC_CHUNK_PREFIX) || typeof prop.value !== 'string') continue;
    const idx = Number(prop.name.slice(IFCX_DOC_CHUNK_PREFIX.length));
    if (!Number.isInteger(idx) || idx < 0) continue;
    indexedChunks.push({ idx, text: prop.value });
  }
  if (indexedChunks.length === 0) return undefined;
  indexedChunks.sort((a, b) => a.idx - b.idx);
  for (let i = 0; i < indexedChunks.length; i++) {
    if (indexedChunks[i].idx !== i) {
      throw new Error(`Missing IFCX document chunk ${IFCX_DOC_CHUNK_PREFIX}${i} in ${IFCX_DOC_PSET_NAME}.`);
    }
  }

  const parsed = JSON.parse(indexedChunks.map((c) => c.text).join('')) as StoredIfcxPayload;
  if (!parsed || parsed.formatVersion !== 1 || !parsed.header || !Array.isArray(parsed.data)) {
    throw new Error(`Invalid ${IFCX_DOC_PSET_NAME} payload.`);
  }

  const meshRefByIndex = new Map<number, number>();
  if (parsed.meshRefs !== undefined) {
    if (!Array.isArray(parsed.meshRefs)) throw new Error(`Invalid meshRefs in ${IFCX_DOC_PSET_NAME}.`);
    for (const entry of parsed.meshRefs) {
      if (!Array.isArray(entry) || entry.length !== 2) throw new Error(`Invalid meshRefs entry in ${IFCX_DOC_PSET_NAME}.`);
      const [nodeIdx, faceSetId] = entry;
      if (!Number.isInteger(nodeIdx) || nodeIdx < 0 || nodeIdx >= parsed.data.length
        || !Number.isSafeInteger(faceSetId) || faceSetId <= 0) {
        throw new Error(`Out-of-range meshRefs entry [${nodeIdx}, ${faceSetId}] in ${IFCX_DOC_PSET_NAME}.`);
      }
      meshRefByIndex.set(nodeIdx, faceSetId);
    }
  }

  const source = asSourceBytes(dataStore.source);
  const readRecord = (entityId: number, label: string): string => {
    const ref = dataStore.entityIndex.byId.get(entityId);
    if (!ref) throw new Error(`Missing native ${label} #${entityId} referenced by ${IFCX_DOC_PSET_NAME}.`);
    if (ref.byteOffset < 0 || ref.byteOffset + ref.byteLength > source.byteLength) {
      throw new Error(`Out-of-bounds STEP record slice for ${label} #${entityId}.`);
    }
    return source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
  };

  const meshCache = new Map<number, { points: number[][]; faceVertexIndices: number[] }>();
  const readNativeMesh = (faceSetId: number): { points: number[][]; faceVertexIndices: number[] } => {
    const cached = meshCache.get(faceSetId);
    if (cached) return cached;
    const { pointsId, faceVertexIndices } = parseTriangulatedFaceSet(readRecord(faceSetId, 'IfcTriangulatedFaceSet'));
    const points = parsePointList3D(readRecord(pointsId, 'IfcCartesianPointList3D'));
    for (let i = 0; i < faceVertexIndices.length; i++) {
      if (faceVertexIndices[i] >= points.length) {
        throw new Error(`IFCTRIANGULATEDFACESET #${faceSetId} vertex index ${faceVertexIndices[i]} out of bounds (${points.length} points).`);
      }
    }
    const mesh = { points, faceVertexIndices };
    meshCache.set(faceSetId, mesh);
    return mesh;
  };

  let meshCount = 0;
  let propertyCount = 0;
  const restoredData: IfcxNode[] = parsed.data.map((node, idx) => {
    const refId = meshRefByIndex.get(idx);
    const attrs = node.attributes;
    if (refId === undefined) {
      if (attrs) propertyCount += Object.keys(attrs).length;
      return node;
    }
    const nextAttrs = { ...attrs, [ATTR.MESH]: readNativeMesh(refId) };
    meshCount++;
    propertyCount += Object.keys(nextAttrs).length;
    return { ...node, attributes: nextAttrs };
  });

  // Reconcile any pending STEP attribute mutations from MutablePropertyView
  if (options.applyMutations !== false && mutationView?.hasPendingChanges?.()) {
    const pathSet = new Set<string>(restoredData.map((node) => node.path));
    const guidMap = parsed.guidToPath && typeof parsed.guidToPath === 'object' ? parsed.guidToPath : undefined;
    const touchedIds = new Set<number>();
    for (const change of mutationView.getEffectiveChanges?.() ?? []) {
      if (!change.deleted && change.kind === 'attribute') touchedIds.add(change.entityId);
    }
    for (const entityId of touchedIds) {
      const guid = dataStore.entities.getGlobalId(entityId);
      if (!guid) continue;
      let targetPath = guidMap?.[guid] && pathSet.has(guidMap[guid]) ? guidMap[guid] : undefined;
      if (!targetPath && pathSet.has(guid)) targetPath = guid;
      if (!targetPath && isValidIfcGuid(guid)) {
        const uuid = ifcGuidToUuid(guid);
        if (pathSet.has(uuid)) targetPath = uuid;
      }
      if (!targetPath) continue;
      const patchAttrs: Record<string, unknown> = {};
      for (const mut of mutationView.getAttributeMutationsForEntity(entityId)) {
        if (mut.name === 'Name' || mut.name === 'Description' || mut.name === 'ObjectType') {
          patchAttrs[`bsi::ifc::prop::${mut.name}`] = mut.value ?? null;
        }
      }
      if (Object.keys(patchAttrs).length > 0) {
        restoredData.push({ path: targetPath, attributes: patchAttrs });
      }
    }
  }

  const file: IfcxFile = {
    header: parsed.header,
    imports: parsed.imports,
    schemas: parsed.schemas,
    data: restoredData,
  };
  const content = options.prettyPrint !== false ? JSON.stringify(file, null, 2) : JSON.stringify(file);

  return {
    content,
    stats: {
      nodeCount: restoredData.length,
      propertyCount,
      meshCount,
      fileSize: utf8ByteLength(content),
      skippedCount: 0,
      unrepresentedPropertySets: [],
      propertyCollisions: [],
    },
  };
}
