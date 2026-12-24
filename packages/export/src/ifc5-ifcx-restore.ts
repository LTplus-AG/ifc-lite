/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Restore an IFCX document from an IFC4 STEP store created by
 * {@link exportNativeIfcxToStep}. Re-hydrates every entry listed in `meshRefs`
 * from native IFC4 `IfcTriangulatedFaceSet` + `IfcCartesianPointList3D` records
 * (including `PnIndex` remapping) and reconciles effective `MutablePropertyView`
 * edits into an IFCX overlay layer.
 */

import { asSourceBytes, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { IfcTypeEnum, PropertyValueType, type Property } from '@ifc-lite/data';
import { ifcGuidToUuid, isValidIfcGuid } from '@ifc-lite/encoding';
import type { EffectiveChange, MutablePropertyView } from '@ifc-lite/mutations';
import { ATTR, IFCLITE_ATTR, V5A_ATTR_PREFIX, blake3Digest, composeIfcx, ifcxPropertyValue, integerRounding, parseIfcxJson, stringifyIfcx, type IfcxFile, type IfcxNode, type RoundedInteger } from '@ifc-lite/ifcx';
import type { Ifc5ExportOptions, Ifc5ExportResult } from './ifc5-exporter.js';
import { IFCX_DOC_CHUNK_PREFIX, IFCX_DOC_PSET_NAME } from './ifcx-step-native.js';
import { restoreIfc5Georeference } from './ifc5-georeference-nodes.js';
import { utf8ByteLength } from './ifc5-step-roundtrip.js';
import { unroundedPropertyValue } from './unrounded-property-value.js';
import { refuseBlindSetEdits, storePropertyBase } from './step-overlay-property-base.js';
import { withoutComments } from './step-comment-skip.js';

interface StoredIfcxPayload {
  formatVersion: number; docStartId: number; stepDigest: string;
  header: IfcxFile['header']; imports: IfcxFile['imports']; schemas: IfcxFile['schemas'];
  meshRefs?: Array<[number, number]>; guidToPath?: Record<string, string>;
  psetNameMap?: Record<string, Record<string, string>>; propKeyMap?: Record<string, Record<string, string>>;
  extraTopLevel?: Record<string, unknown>; data: IfcxNode[];
}

/** Name of the source set a selective detach picks: by record id once bound, otherwise by name and GlobalId. */
function detachedSourceSetName(store: IfcDataStore, change: EffectiveChange): string | undefined {
  return extractPropertiesOnDemand(store, change.entityId).find((set) => change.setExpressId !== undefined
    ? 'expressId' in set && set.expressId === change.setExpressId
    : set.name === change.setName && set.globalId === change.setGlobalId)?.name;
}

const ROOT_PROP_NAMES = new Set(['Name', 'Description', 'ObjectType']);
const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
const isNumChar = (c: number): boolean => isDigit(c) || c === 0x2b || c === 0x2d || c === 0x2e || c === 0x45 || c === 0x65;
const skipWs = (s: string, i: number): number => { while (i < s.length && isWs(s.charCodeAt(i))) i++; return i; };
const expectCh = (s: string, i: number, code: number, msg: string): number => { if (s.charCodeAt(i) !== code) throw new Error(msg); return skipWs(s, i + 1); };

function parsePosInt(s: string, i: number, label: string): { value: number; next: number } {
  const start = skipWs(s, i); let end = start;
  while (end < s.length && isDigit(s.charCodeAt(end))) end++;
  const value = end > start ? Number(s.slice(start, end)) : NaN;
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid positive integer in ${label}.`);
  return { value, next: end };
}

/** Strict comment-aware parser for `#id=IFCCARTESIANPOINTLIST3D(((x,y,z),...));`. */
function parsePointList3D(rawLine: string): number[][] {
  const line = withoutComments(rawLine).trim();
  const m = /^#\d+\s*=\s*IFCCARTESIANPOINTLIST3D\s*\(/i.exec(line);
  if (!m) throw new Error('Expected IFCCARTESIANPOINTLIST3D record.');
  let i = expectCh(line, skipWs(line, m[0].length), 0x28, 'Malformed IFCCARTESIANPOINTLIST3D CoordList.');
  const points: number[][] = [];
  while (i < line.length && line.charCodeAt(i) === 0x28) {
    i = skipWs(line, i + 1);
    const coords: number[] = [];
    for (let k = 0; k < 3; k++) {
      if (k > 0) i = expectCh(line, i, 0x2c, 'Expected comma in IFCCARTESIANPOINTLIST3D point.');
      const start = i;
      while (i < line.length && isNumChar(line.charCodeAt(i))) i++;
      const num = i > start ? Number(line.slice(start, i)) : NaN;
      if (!Number.isFinite(num)) throw new Error(`Invalid coordinate in IFCCARTESIANPOINTLIST3D: ${line.slice(start, i)}`);
      coords.push(num);
      i = skipWs(line, i);
    }
    i = expectCh(line, i, 0x29, 'Expected ")" for 3D point in IFCCARTESIANPOINTLIST3D.');
    points.push(coords);
    if (line.charCodeAt(i) === 0x2c) { i = skipWs(line, i + 1); if (line.charCodeAt(i) !== 0x28) throw new Error('Expected 3D point after comma in IFCCARTESIANPOINTLIST3D.'); } else break;
  }
  if (points.length === 0) throw new Error('Empty IFCCARTESIANPOINTLIST3D CoordList.');
  i = expectCh(line, i, 0x29, 'Malformed IFCCARTESIANPOINTLIST3D CoordList end.');
  // Optional IFC4X3 slot 1 (TagList): `$` or `('tag1','tag2',...)`
  if (line.charCodeAt(i) === 0x2c) {
    i = skipWs(line, i + 1);
    if (line.charCodeAt(i) === 0x24) i = skipWs(line, i + 1);
    else if (line.charCodeAt(i) === 0x28) {
      let tagCount = 0; i = skipWs(line, i + 1);
      while (i < line.length && line.charCodeAt(i) !== 0x29) {
        if (line.charCodeAt(i) === 0x27) {
          for (i++; i < line.length; i++) if (line.charCodeAt(i) === 0x27) { if (line.charCodeAt(i + 1) === 0x27) i++; else { i++; break; } }
          i = skipWs(line, i);
        } else if (line.charCodeAt(i) === 0x24) i = skipWs(line, i + 1);
        else throw new Error('Malformed IFCCARTESIANPOINTLIST3D TagList entry.');
        tagCount++;
        if (line.charCodeAt(i) === 0x2c) { i = skipWs(line, i + 1); if (line.charCodeAt(i) === 0x29) throw new Error('Trailing comma in IFCCARTESIANPOINTLIST3D TagList.'); } else break;
      }
      if (tagCount === 0) throw new Error('Empty IFCCARTESIANPOINTLIST3D TagList.');
      i = expectCh(line, i, 0x29, 'Malformed IFCCARTESIANPOINTLIST3D TagList end.');
    } else throw new Error('Malformed IFCCARTESIANPOINTLIST3D TagList.');
  }
  i = expectCh(line, i, 0x29, 'Malformed IFCCARTESIANPOINTLIST3D closing parenthesis.');
  if (line.slice(i) !== ';') throw new Error('Trailing content in IFCCARTESIANPOINTLIST3D record.');
  return points;
}

/** Strict comment-aware parser for `#id=IFCTRIANGULATEDFACESET(#pts,Normals,Closed,CoordIndex,PnIndex);`. */
function parseTriangulatedFaceSet(rawLine: string): { pointsId: number; faceVertexIndices: number[]; pnIndex?: number[] } {
  const line = withoutComments(rawLine).trim();
  const m = /^#\d+\s*=\s*IFCTRIANGULATEDFACESET\s*\(/i.exec(line);
  if (!m) throw new Error('Expected IFCTRIANGULATEDFACESET record.');
  let i = expectCh(line, skipWs(line, m[0].length), 0x23, 'IFCTRIANGULATEDFACESET missing Coordinates #id.');
  const ptsParsed = parsePosInt(line, i, 'IFCTRIANGULATEDFACESET Coordinates');
  const pointsId = ptsParsed.value;
  i = expectCh(line, skipWs(line, ptsParsed.next), 0x2c, 'IFCTRIANGULATEDFACESET missing comma after Coordinates.');

  // Skip slots 1 (Normals) and 2 (Closed) at depth 0
  let depth = 0, skipped = 0;
  while (i < line.length && skipped < 2) {
    const c = line.charCodeAt(i++);
    if (c === 0x28) depth++;
    else if (c === 0x29) { if (depth === 0) break; depth--; }
    else if (c === 0x2c && depth === 0) skipped++;
  }
  if (skipped !== 2) throw new Error('IFCTRIANGULATEDFACESET missing CoordIndex slot.');

  i = expectCh(line, skipWs(line, i), 0x28, 'Malformed IFCTRIANGULATEDFACESET CoordIndex.');
  const faceVertexIndices: number[] = [];
  while (i < line.length && line.charCodeAt(i) === 0x28) {
    i = skipWs(line, i + 1);
    for (let k = 0; k < 3; k++) {
      if (k > 0) i = expectCh(line, i, 0x2c, 'Expected comma in IFCTRIANGULATEDFACESET triangle.');
      const idx = parsePosInt(line, i, 'IFCTRIANGULATEDFACESET CoordIndex');
      faceVertexIndices.push(idx.value - 1);
      i = skipWs(line, idx.next);
    }
    i = expectCh(line, i, 0x29, 'Expected ")" for triangle in IFCTRIANGULATEDFACESET.');
    if (line.charCodeAt(i) === 0x2c) { i = skipWs(line, i + 1); if (line.charCodeAt(i) !== 0x28) throw new Error('Expected triangle after comma in IFCTRIANGULATEDFACESET.'); } else break;
  }
  if (faceVertexIndices.length === 0) throw new Error('Empty IFCTRIANGULATEDFACESET CoordIndex.');
  i = expectCh(line, i, 0x29, 'Malformed IFCTRIANGULATEDFACESET CoordIndex end.');
  i = expectCh(line, i, 0x2c, 'IFCTRIANGULATEDFACESET missing PnIndex slot.');

  let pnIndex: number[] | undefined;
  if (line.charCodeAt(i) === 0x24) i = skipWs(line, i + 1);
  else if (line.charCodeAt(i) === 0x28) {
    pnIndex = []; i = skipWs(line, i + 1);
    while (i < line.length && line.charCodeAt(i) !== 0x29) {
      const p = parsePosInt(line, i, 'IFCTRIANGULATEDFACESET PnIndex');
      pnIndex.push(p.value - 1); i = skipWs(line, p.next);
      if (line.charCodeAt(i) === 0x2c) { i = skipWs(line, i + 1); if (line.charCodeAt(i) === 0x29) throw new Error('Trailing comma in IFCTRIANGULATEDFACESET PnIndex.'); } else break;
    }
    if (pnIndex.length === 0) throw new Error('Empty IFCTRIANGULATEDFACESET PnIndex.');
    i = expectCh(line, i, 0x29, 'Malformed IFCTRIANGULATEDFACESET PnIndex end.');
  } else throw new Error('Malformed IFCTRIANGULATEDFACESET PnIndex.');
  i = expectCh(line, i, 0x29, 'Malformed IFCTRIANGULATEDFACESET closing parenthesis.');
  if (line.slice(i) !== ';') throw new Error('Trailing content in IFCTRIANGULATEDFACESET record.');
  return { pointsId, faceVertexIndices, pnIndex };
}

function parseStoredPayload(props: Array<{ name: string; value: unknown }>): { payload: StoredIfcxPayload; chunkCount: number } | undefined {
  const indexedChunks: Array<{ idx: number; text: string }> = [];
  for (const prop of props) {
    if (!prop.name.startsWith(IFCX_DOC_CHUNK_PREFIX)) continue;
    const suffix = prop.name.slice(IFCX_DOC_CHUNK_PREFIX.length);
    if (!/^(?:0|[1-9]\d*)$/.test(suffix) || typeof prop.value !== 'string') throw new Error(`Corrupted IFCX document chunk "${prop.name}" in ${IFCX_DOC_PSET_NAME}.`);
    indexedChunks.push({ idx: Number(suffix), text: prop.value });
  }
  if (indexedChunks.length === 0) return undefined;
  indexedChunks.sort((a, b) => a.idx - b.idx);
  for (let i = 0; i < indexedChunks.length; i++) if (indexedChunks[i].idx !== i) throw new Error(`Missing or duplicate chunk ${IFCX_DOC_CHUNK_PREFIX}${i} in ${IFCX_DOC_PSET_NAME}.`);
  const parsed = parseIfcxJson(indexedChunks.map((c) => c.text).join('')) as StoredIfcxPayload;
  if (!isPlainObject(parsed) || parsed.formatVersion !== 1 || !isPlainObject(parsed.header) || typeof parsed.header.ifcxVersion !== 'string'
    || !Array.isArray(parsed.imports) || !isPlainObject(parsed.schemas) || !Array.isArray(parsed.data)
    || (parsed.guidToPath !== undefined && !isPlainObject(parsed.guidToPath))
    || (parsed.psetNameMap !== undefined && !isPlainObject(parsed.psetNameMap))
    || (parsed.propKeyMap !== undefined && !isPlainObject(parsed.propKeyMap))
    || (parsed.extraTopLevel !== undefined && !isPlainObject(parsed.extraTopLevel))) {
    throw new Error(`Invalid ${IFCX_DOC_PSET_NAME} payload.`);
  }
  for (let i = 0; i < parsed.data.length; i++) {
    const n = parsed.data[i];
    if (!isPlainObject(n) || typeof n.path !== 'string' || (n.attributes !== undefined && n.attributes !== null && !isPlainObject(n.attributes))) throw new Error(`Invalid node at data[${i}] in ${IFCX_DOC_PSET_NAME}.`);
  }
  return { payload: parsed, chunkCount: indexedChunks.length };
}

/**
 * If `dataStore` carries an unmodified `IfcLite_IfcxDocument` on `IfcProject`,
 * restore the exact IFCX document, re-hydrate native `IfcTriangulatedFaceSet`
 * geometry, and reconcile effective `MutablePropertyView` edits. Falls back to
 * live STEP -> IFCX export if filtering options are set or non-mesh STEP records
 * were externally modified.
 */
export function tryRestoreIfcxFromStep(dataStore: IfcDataStore, mutationView: MutablePropertyView | null, options: Ifc5ExportOptions): Ifc5ExportResult | undefined {
  if (!options.preserveStep || options.visibleOnly || options.includeGeometry === false || options.includeProperties === false || Boolean(options.stripPathPrefix)) return undefined;
  let projectId: number | null = null;
  // @raw-entity-enumeration-ok locate provenance on the original IfcProject before reconciling live edits.
  for (let i = 0; i < dataStore.entities.count; i++) if (dataStore.entities.typeEnum[i] === IfcTypeEnum.IfcProject) { projectId = dataStore.entities.expressId[i]; break; }
  if (projectId === null) return undefined;
  const props = (dataStore.properties?.getForEntity(projectId) ?? []).find((s) => s.name === IFCX_DOC_PSET_NAME)?.properties
    ?? extractPropertiesOnDemand(dataStore, projectId).find((s) => s.name === IFCX_DOC_PSET_NAME)?.properties;
  if (!props || props.length === 0) return undefined;

  const stored = parseStoredPayload(props);
  if (!stored) return undefined;
  const { payload: parsed, chunkCount } = stored;

  // Staleness check (not a tamper MAC): fall back to live STEP export if non-mesh STEP records changed externally.
  const source = asSourceBytes(dataStore.source);
  if (typeof parsed.stepDigest !== 'string' || typeof parsed.docStartId !== 'number' || !Number.isSafeInteger(parsed.docStartId)) return undefined;
  const docEndId = parsed.docStartId + chunkCount + 1;
  const digestLines: string[] = [];
  // @raw-entity-enumeration-ok verify the digest against the immutable STEP records before applying the overlay.
  for (const id of [...dataStore.entityIndex.byId.keys()].sort((a, b) => a - b)) {
    if (id >= parsed.docStartId && id <= docEndId) continue;
    // @raw-entity-enumeration-ok resolve the original byte span of the record being hashed.
    const ref = dataStore.entityIndex.byId.get(id)!;
    const t = ref.type.toUpperCase();
    if (t === 'IFCCARTESIANPOINTLIST3D' || t === 'IFCTRIANGULATEDFACESET') continue;
    if (ref.byteOffset < 0 || ref.byteOffset + ref.byteLength > source.byteLength) return undefined;
    digestLines.push(source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength).trim());
  }
  if (blake3Digest(digestLines.join('\n')) !== parsed.stepDigest) return undefined;

  const meshRefByIndex = new Map<number, number>();
  if (parsed.meshRefs !== undefined) {
    if (!Array.isArray(parsed.meshRefs)) throw new Error(`Invalid meshRefs in ${IFCX_DOC_PSET_NAME}.`);
    for (const entry of parsed.meshRefs) {
      if (!Array.isArray(entry) || entry.length !== 2) throw new Error(`Invalid meshRefs entry in ${IFCX_DOC_PSET_NAME}.`);
      const [nodeIdx, faceSetId] = entry;
      if (!Number.isInteger(nodeIdx) || nodeIdx < 0 || nodeIdx >= parsed.data.length
        || !Number.isSafeInteger(faceSetId) || faceSetId <= 0 || meshRefByIndex.has(nodeIdx)) {
        throw new Error(`Invalid or duplicate meshRefs entry [${nodeIdx}, ${faceSetId}] in ${IFCX_DOC_PSET_NAME}.`);
      }
      meshRefByIndex.set(nodeIdx, faceSetId);
    }
  }

  const readRecord = (entityId: number, label: string): string => {
    // @raw-entity-enumeration-ok restore native meshes from the original STEP byte spans named by the provenance.
    const ref = dataStore.entityIndex.byId.get(entityId);
    if (!ref) throw new Error(`Missing native ${label} #${entityId} referenced by ${IFCX_DOC_PSET_NAME}.`);
    if (ref.byteOffset < 0 || ref.byteOffset + ref.byteLength > source.byteLength) throw new Error(`Out-of-bounds STEP record slice for ${label} #${entityId}.`);
    return source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
  };

  const meshCache = new Map<number, { points: number[][]; faceVertexIndices: number[] }>();
  const readNativeMesh = (faceSetId: number): { points: number[][]; faceVertexIndices: number[] } => {
    const cached = meshCache.get(faceSetId);
    if (cached) return cached;
    const { pointsId, faceVertexIndices, pnIndex } = parseTriangulatedFaceSet(readRecord(faceSetId, 'IfcTriangulatedFaceSet'));
    const points = parsePointList3D(readRecord(pointsId, 'IfcCartesianPointList3D'));
    const resolvedIndices = pnIndex
      ? faceVertexIndices.map((idx) => { if (idx >= pnIndex.length) throw new Error(`IFCTRIANGULATEDFACESET #${faceSetId} PnIndex lookup ${idx} out of bounds.`); return pnIndex[idx]; })
      : faceVertexIndices;
    for (let i = 0; i < resolvedIndices.length; i++) if (resolvedIndices[i] < 0 || resolvedIndices[i] >= points.length) throw new Error(`IFCTRIANGULATEDFACESET #${faceSetId} vertex index ${resolvedIndices[i]} out of bounds (${points.length} points).`);
    const mesh = { points, faceVertexIndices: resolvedIndices };
    meshCache.set(faceSetId, mesh);
    return mesh;
  };

  // Only this session's edits are reported: the rest of the document goes back as it came.
  const roundedIntegers: RoundedInteger[] = [];
  const propertyPatch = (entityId: number, setName: string, key: string, prop: Pick<Property, 'name' | 'value' | 'type'>): unknown => {
    const value = unroundedPropertyValue(dataStore, mutationView, entityId, setName, prop);
    const rounding = integerRounding(value, prop.type, !key.startsWith(V5A_ATTR_PREFIX));
    if (rounding) roundedIntegers.push({ entityId, psetName: setName, propertyName: prop.name, ...rounding });
    return ifcxPropertyValue(value, prop.type) ?? null;
  };

  let meshCount = 0, propertyCount = 0;
  const restoredData: IfcxNode[] = parsed.data.map((node, idx) => {
    const refId = meshRefByIndex.get(idx);
    const attrs = node.attributes;
    if (refId === undefined) { if (attrs) propertyCount += Object.keys(attrs).length; return node; }
    const nextAttrs = { ...attrs, [ATTR.MESH]: readNativeMesh(refId) };
    meshCount++;
    propertyCount += Object.keys(nextAttrs).length;
    return { ...node, attributes: nextAttrs };
  });

  if (options.applyMutations !== false && mutationView?.hasPendingChanges?.()) {
    const allPaths = new Set<string>(restoredData.map((node) => node.path));
    const composed = composeIfcx({ header: parsed.header, imports: parsed.imports, schemas: parsed.schemas, data: restoredData });
    const guidMap = parsed.guidToPath;
    const resolveTargetPath = (entityId: number): string | undefined => {
      const guid = dataStore.entities.getGlobalId(entityId);
      if (!guid) return undefined;
      if (guidMap && Object.hasOwn(guidMap, guid) && typeof guidMap[guid] === 'string' && allPaths.has(guidMap[guid])) return guidMap[guid];
      if (allPaths.has(guid)) return guid;
      if (isValidIfcGuid(guid)) { const uuid = ifcGuidToUuid(guid); if (allPaths.has(uuid)) return uuid; }
      return undefined;
    };
    const readNested = (map: Record<string, Record<string, string>> | undefined, path: string, key: string): string | undefined => {
      const row = map && Object.hasOwn(map, path) && isPlainObject(map[path]) ? map[path] : undefined;
      return row && Object.hasOwn(row, key) && typeof row[key] === 'string' ? row[key] : undefined;
    };
    const resolveRawPset = (targetPath: string, setName: string): string => readNested(parsed.psetNameMap, targetPath, setName) ?? setName;
    const resolvePropKey = (targetPath: string, setName: string, propName: string): string => {
      const exact = readNested(parsed.propKeyMap, targetPath, `${setName}\0${propName}`);
      if (exact !== undefined) return exact;
      const rawPset = resolveRawPset(targetPath, setName), flatKey = `${ATTR.PROP_PREFIX}${propName}`;
      return rawPset === 'Pset_Ifc5Properties' && !ROOT_PROP_NAMES.has(propName) && composed.get(targetPath)?.attributes.has(flatKey)
        ? flatKey : `${V5A_ATTR_PREFIX}${rawPset}::${propName}`;
    };
    const rank = (kind: string): number => (kind === 'pset-deleted' ? 0 : kind === 'pset-added' ? 1 : 2);
    const orderedChanges = [...(mutationView.getEffectiveChanges?.() ?? [])].sort((a, b) => rank(a.kind) - rank(b.kind));

    for (const id of new Set(orderedChanges.map(change => change.entityId))) {
      const base = mutationView.isDeleted?.(id) ? undefined : storePropertyBase(dataStore, mutationView, id);
      if (base) refuseBlindSetEdits(dataStore, mutationView, id, base);
    }

    const patchesByPath = new Map<string, Record<string, unknown>>();
    for (const change of orderedChanges) {
      const targetPath = resolveTargetPath(change.entityId);
      if (targetPath === undefined) throw new Error(`Cannot reconcile ${change.kind} mutation on STEP entity #${change.entityId} into restored IFCX document.`);
      let patch = patchesByPath.get(targetPath);
      if (!patch) patchesByPath.set(targetPath, patch = {});
      if (change.kind === 'entity-deleted') {
        patch[IFCLITE_ATTR.DELETED] = true;
      } else if (change.kind === 'attribute' && (change.name === 'Name' || change.name === 'Description' || change.name === 'ObjectType')) {
        const mut = mutationView.getAttributeMutationsForEntity(change.entityId).find((m) => m.name === change.name);
        patch[`${ATTR.PROP_PREFIX}${change.name}`] = mut ? (mut.value ?? null) : (change.newValue ?? null);
      } else if (change.kind === 'property' && change.setName && change.name) {
        const key = resolvePropKey(targetPath, change.setName, change.name);
        if (change.deleted) patch[key] = null;
        else {
          const mut = mutationView.getPropertyMutation?.(change.entityId, change.setName, change.name);
          patch[key] = mut ? propertyPatch(change.entityId, change.setName, key, { name: change.name, value: mut.value ?? null, type: mut.valueType ?? PropertyValueType.String }) : (change.newValue ?? null);
        }
      } else if (change.kind === 'pset-added' && change.setName) {
        const pset = mutationView.getForEntity(change.entityId).find((s) => s.name === change.setName);
        if (pset) for (const prop of pset.properties) {
          const key = resolvePropKey(targetPath, change.setName, prop.name);
          patch[key] = propertyPatch(change.entityId, change.setName, key, prop);
        }
      } else if (change.kind === 'pset-deleted' && change.setName) {
        // Members are keyed by set name. IFCX -> STEP gives each element unique
        // set names, so a detach by GlobalId removes exactly that set. A replayed
        // selector may match no set, and must then not remove a namesake (#13829).
        const setName = change.setGlobalId === undefined ? change.setName : detachedSourceSetName(dataStore, change);
        if (setName === undefined) continue;
        const rawPset = resolveRawPset(targetPath, setName), prefix = `${V5A_ATTR_PREFIX}${rawPset}::`;
        for (const k of composed.get(targetPath)?.attributes.keys() ?? []) {
          if (k.startsWith(prefix)) patch[k] = null;
          else if (rawPset === 'Pset_Ifc5Properties' && k.startsWith(ATTR.PROP_PREFIX) && !ROOT_PROP_NAMES.has(k.slice(ATTR.PROP_PREFIX.length))) patch[k] = null;
        }
      } else {
        throw new Error(`Cannot reconcile ${change.kind} mutation on STEP entity #${change.entityId} into restored IFCX document.`);
      }
    }
    for (const [path, attributes] of patchesByPath) if (Object.keys(attributes).length > 0) restoredData.push({ path, attributes });
  }

  const file: IfcxFile = {
    ...(isPlainObject(parsed.extraTopLevel) ? parsed.extraTopLevel : {}),
    header: parsed.header, imports: parsed.imports, schemas: parsed.schemas, data: restoredData,
  };
  const georeference = restoreIfc5Georeference(dataStore, mutationView, options, file);
  file.schemas = { ...file.schemas, ...georeference.schemas };
  const content = stringifyIfcx(file, options.prettyPrint !== false);
  return {
    content,
    stats: { nodeCount: restoredData.length, propertyCount, meshCount, fileSize: utf8ByteLength(content), skippedCount: 0, unrepresentedPropertySets: [], propertyCollisions: [], roundedIntegers, leftOutElements: [], parametricDataLeftOut: [], globalIdsLeftOut: [], groupMembersLeftOut: [], quantitiesLeftOut: [],
      georeferencingLeftOut: georeference.leftOut, propertiesLeftOut: [] },
  };
}
