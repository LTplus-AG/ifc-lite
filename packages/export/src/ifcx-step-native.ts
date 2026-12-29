/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Native IFCX (IFC5 JSON) → IFC4 STEP (ISO-10303-21) writer.
 *
 * Emits schema-valid IFC4 STEP entities (IfcProject, spatial hierarchy, concrete
 * IFC4 product classes with IfcBuildingElementProxy fallback, composed world
 * IfcLocalPlacement, native IfcTriangulatedFaceSet meshes, IfcSurfaceStyle,
 * IfcPropertySet, IfcMaterial, and IfcProjectedCRS/IfcMapConversion) plus a
 * compact `IfcLite_IfcxDocument` property set referencing native meshes via
 * `meshRefs` so `IFCX -> IFC4 -> IFCX` is semantically lossless without
 * duplicating mesh coordinates.
 */

import { escapeStepString, formatStepReal } from '@ifc-lite/data';
import { isValidUuid, uuidToIfcGuid } from '@ifc-lite/encoding';
import { ATTR, blake3Digest, composeIfcx, parseV5aKey, type ComposedNode, type IfcClass, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import type { IfcxToStepResult } from './ifcx-to-step.js';
import {
  applyLinearMat4, asExactTriangleMesh, deterministicGuid, emitLocalPlacement, emitStyledTriangleFaceSet,
  encodeStepDocument, getIfc4ClassTable, hasNonIdentityLocalTransform, isRigidProperMatrix, normalizeStepTimestamp,
  readIfcxGeoreference, resolveWorldMatrix, serializePropertyNominal, splitUtf16Safe,
  STANDARD_CASE_BASE, stepLabel, stepText, truncateLabel, uniqueTruncatedLabel, type ExactTriangleMesh,
} from './ifcx-step-native-helpers.js';

export const IFCX_DOC_PSET_NAME = 'IfcLite_IfcxDocument';
export const IFCX_DOC_CHUNK_PREFIX = 'IfcxChunk_';
const IFCX_CHUNK_CHARS = 65_536;
const STANDARD_TOP_KEYS = new Set(['header', 'imports', 'schemas', 'data']);
const ROOT_PROP_KEYS = new Set(['Name', 'Description', 'ObjectType']);

function pushMap<K, V>(map: Map<K, V[]>, key: K, val: V): void {
  let list = map.get(key);
  if (!list) map.set(key, list = []);
  list.push(val);
}

/** Convert a native IFCX file (without STEP provenance) to a schema-valid IFC4 STEP model. */
export function exportNativeIfcxToStep(file: IfcxFile, options: { timeStamp?: string; schemaToken?: string } = {}): IfcxToStepResult {
  const composed = composeIfcx(file);
  const classTable = getIfc4ClassTable();
  const usedGuids = new Set<string>();
  const lines: string[] = [];
  let nextId = 1;
  const emit = (body: string): number => { const id = nextId++; lines.push(`#${id}=${body}`); return id; };

  const author = typeof file.header.author === 'string' && file.header.author.length > 0 ? file.header.author : 'ifc-lite';
  const headerStamp = typeof file.header.timestamp === 'string' && file.header.timestamp.length > 0 ? file.header.timestamp : undefined;
  const { stamp, unixSec } = normalizeStepTimestamp(options.timeStamp || headerStamp || new Date().toISOString());

  // Standard IFC4 context foundation (#1..#14)
  const personId = emit(`IFCPERSON($,$,${stepLabel(author)},$,$,$,$,$);`);
  const orgId = emit("IFCORGANIZATION($,'ifc-lite',$,$,$);");
  const poId = emit(`IFCPERSONANDORGANIZATION(#${personId},#${orgId},$);`);
  const appId = emit(`IFCAPPLICATION(#${orgId},'1.0','ifc-lite','ifc-lite');`);
  const ownerId = emit(`IFCOWNERHISTORY(#${poId},#${appId},$,.NOCHANGE.,$,$,$,${unixSec});`);
  const lenUnit = emit('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);');
  const areaUnit = emit('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);');
  const volUnit = emit('IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);');
  const angUnit = emit('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);');
  const unitsId = emit(`IFCUNITASSIGNMENT((#${lenUnit},#${areaUnit},#${volUnit},#${angUnit}));`);
  const originPt = emit('IFCCARTESIANPOINT((0.,0.,0.));');
  const originAxis = emit(`IFCAXIS2PLACEMENT3D(#${originPt},$,$);`);
  const modelCtx = emit(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#${originAxis},$);`);
  const bodySubCtx = emit(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#${modelCtx},$,.MODEL_VIEW.,$);`);

  const georef = readIfcxGeoreference(composed);
  if (georef) {
    const crsId = emit(`IFCPROJECTEDCRS(${stepLabel(georef.crsName)},$,$,$,$,$,#${lenUnit});`);
    emit(`IFCMAPCONVERSION(#${modelCtx},#${crsId},${formatStepReal(georef.Eastings)},${formatStepReal(georef.Northings)},${formatStepReal(georef.OrthogonalHeight)},${formatStepReal(georef.XAxisAbscissa)},${formatStepReal(georef.XAxisOrdinate)},${formatStepReal(georef.Scale)});`);
  }

  // Track the latest active (non-null) layer index carrying an exact triangle mesh per path + effective inherits.
  const activeMeshIndexByPath = new Map<string, number>();
  const allDataPaths = new Set<string>();
  const effectiveInherits = new Map<string, Map<string, string>>();
  for (let i = 0; i < file.data.length; i++) {
    const node = file.data[i];
    allDataPaths.add(node.path);
    if (node.inherits) {
      let im = effectiveInherits.get(node.path);
      if (!im) effectiveInherits.set(node.path, im = new Map());
      for (const [k, v] of Object.entries(node.inherits)) { if (v === null) im.delete(k); else im.set(k, v); }
    }
    const attrs = node.attributes;
    if (!attrs || !(ATTR.MESH in attrs)) continue;
    const rawMesh = attrs[ATTR.MESH];
    if (rawMesh !== null && asExactTriangleMesh(rawMesh)) activeMeshIndexByPath.set(node.path, i);
    else activeMeshIndexByPath.delete(node.path);
  }
  const inheritedTargets = new Set<string>();
  for (const [srcPath, im] of effectiveInherits) if (composed.has(srcPath)) for (const t of im.values()) inheritedTargets.add(t);

  // Register active meshes on surviving (non-tombstoned) nodes; rigid meshes emit lazily and share one IfcTriangulatedFaceSet.
  interface ActiveMeshEntry { idx: number; mesh: ExactTriangleMesh; compAttrs: Map<string, unknown>; }
  const activeMeshByPath = new Map<string, ActiveMeshEntry>();
  const activeMeshByRawObj = new Map<unknown, ActiveMeshEntry>();
  for (const [path, idx] of activeMeshIndexByPath) {
    const compNode = composed.get(path);
    if (!compNode) continue; // tombstoned by composeIfcx
    const rawMesh = file.data[idx].attributes?.[ATTR.MESH];
    const mesh = asExactTriangleMesh(rawMesh);
    if (!mesh) continue;
    const entry: ActiveMeshEntry = { idx, mesh, compAttrs: compNode.attributes };
    activeMeshByPath.set(path, entry);
    activeMeshByRawObj.set(rawMesh, entry);
  }
  const rawMeshFaceSetId = new Map<number, number>();
  const getOrEmitRigidFaceSet = (entry: ActiveMeshEntry): number => {
    let fsId = rawMeshFaceSetId.get(entry.idx);
    if (fsId === undefined) rawMeshFaceSetId.set(entry.idx, fsId = emitStyledTriangleFaceSet(entry.mesh, entry.compAttrs, emit));
    return fsId;
  };

  const guidToPath: Record<string, string> = Object.create(null);
  const psetNameMap: Record<string, Record<string, string>> = Object.create(null);
  const propKeyMap: Record<string, Record<string, string>> = Object.create(null);
  const recordGuidMapping = (guid: string, path: string): void => {
    if (path === guid) return;
    if (isValidUuid(path) && path === path.toLowerCase() && uuidToIfcGuid(path) === guid && !allDataPaths.has(guid)) return;
    guidToPath[guid] = path;
  };

  let projectNode: ComposedNode | undefined;
  for (const node of composed.values()) {
    if ((node.attributes.get(ATTR.CLASS) as IfcClass | undefined)?.code === 'IfcProject') { projectNode = node; break; }
  }
  const projectGuid = deterministicGuid(projectNode?.path ?? `ifcx-project:${file.header.id}`, usedGuids);
  if (projectNode) recordGuidMapping(projectGuid, projectNode.path);
  const rawProjName = projectNode?.attributes.get('bsi::ifc::prop::Name');
  const projectName = (typeof rawProjName === 'string' && rawProjName.length > 0 ? rawProjName : undefined)
    ?? (typeof file.header.id === 'string' && file.header.id.length > 0 ? file.header.id : undefined) ?? 'IFCX Project';
  const rawProjDesc = projectNode?.attributes.get('bsi::ifc::prop::Description');
  const projectId = emit(`IFCPROJECT('${projectGuid}',#${ownerId},${stepLabel(projectName)},${stepText(typeof rawProjDesc === 'string' ? rawProjDesc : undefined)},$,$,$,(#${modelCtx}),#${unitsId});`);

  const parentPathOf = new Map<string, string>();
  for (const node of composed.values()) {
    for (const child of node.children.values()) {
      if (!parentPathOf.has(child.path) && child.path !== node.path) parentPathOf.set(child.path, node.path);
    }
  }

  const claimedChildPaths = new Set<string>();
  const productEntityIds = new Map<string, { id: number; isSpatial: boolean }>();
  const spatialEntityPaths = new Set<string>();
  const materialIds = new Map<string, number>();
  const materialTargets = new Map<number, number[]>();

  // Two-pass order defeats composeIfcx's post-order map iteration: emit classed nodes FIRST.
  const classedNodes: ComposedNode[] = [];
  const meshOnlyNodes: ComposedNode[] = [];
  for (const node of composed.values()) {
    if (node === projectNode) continue;
    const cls = node.attributes.get(ATTR.CLASS) as IfcClass | undefined;
    if (typeof cls?.code === 'string') classedNodes.push(node);
    else if (activeMeshByPath.has(node.path) || activeMeshByRawObj.has(node.attributes.get(ATTR.MESH))) {
      if (!parentPathOf.has(node.path) && inheritedTargets.has(node.path) && !hasNonIdentityLocalTransform(node)) continue;
      meshOnlyNodes.push(node);
    }
  }

  const emitProductNode = (node: ComposedNode, rawCode: string | undefined): void => {
    if (!rawCode && claimedChildPaths.has(node.path)) return;
    const nodeMeshEntries: ActiveMeshEntry[] = [];
    const seenMeshIdxs = new Set<number>();
    const addMeshEntry = (entry: ActiveMeshEntry | undefined): void => {
      if (!entry || seenMeshIdxs.has(entry.idx)) return;
      seenMeshIdxs.add(entry.idx);
      nodeMeshEntries.push(entry);
    };
    addMeshEntry(activeMeshByPath.get(node.path) ?? activeMeshByRawObj.get(node.attributes.get(ATTR.MESH)));
    if (rawCode) {
      const stack = [...node.children.values()];
      const seen = new Set<string>([node.path]);
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (seen.has(cur.path)) continue;
        seen.add(cur.path);
        if (typeof (cur.attributes.get(ATTR.CLASS) as IfcClass | undefined)?.code === 'string' || hasNonIdentityLocalTransform(cur)) continue;
        const childEntry = activeMeshByPath.get(cur.path) ?? activeMeshByRawObj.get(cur.attributes.get(ATTR.MESH));
        if (childEntry) { claimedChildPaths.add(cur.path); addMeshEntry(childEntry); }
        for (const kid of cur.children.values()) stack.push(kid);
      }
    }

    const mappedCode = rawCode ? (STANDARD_CASE_BASE[rawCode] ?? rawCode) : undefined;
    const info = mappedCode ? classTable.get(mappedCode) : undefined;
    const stepType = info?.stepType ?? 'IFCBUILDINGELEMENTPROXY';
    const attrCount = info?.attrCount ?? 9;
    const isSpatial = info?.isSpatial ?? false;
    const guid = deterministicGuid(node.path, usedGuids);
    recordGuidMapping(guid, node.path);
    const rawName = typeof node.attributes.get('bsi::ifc::prop::Name') === 'string' ? node.attributes.get('bsi::ifc::prop::Name') as string : undefined;
    const name = rawName ?? (stepType === 'IFCBUILDINGELEMENTPROXY' ? (rawCode || node.path || 'Proxy') : undefined);
    const desc = typeof node.attributes.get('bsi::ifc::prop::Description') === 'string' ? node.attributes.get('bsi::ifc::prop::Description') as string : undefined;
    const objType = typeof node.attributes.get('bsi::ifc::prop::ObjectType') === 'string'
      ? node.attributes.get('bsi::ifc::prop::ObjectType') as string : (!info && rawCode ? rawCode : undefined);

    const worldMat = resolveWorldMatrix(node.path, composed, parentPathOf);
    let scaledMeshes: Array<{ mesh: ExactTriangleMesh; compAttrs: Map<string, unknown> }> | undefined;
    if (worldMat && nodeMeshEntries.length > 0 && !isRigidProperMatrix(worldMat)) {
      const transformed: Array<{ mesh: ExactTriangleMesh; compAttrs: Map<string, unknown> }> = [];
      let allFinite = true;
      for (const entry of nodeMeshEntries) {
        const m = applyLinearMat4(entry.mesh, worldMat);
        if (!m) { allFinite = false; break; }
        transformed.push({ mesh: m, compAttrs: entry.compAttrs });
      }
      if (allFinite) scaledMeshes = transformed;
    }
    const placementId = emitLocalPlacement(worldMat, originPt, originAxis, emit, scaledMeshes !== undefined);
    let repId: number | undefined;
    if (nodeMeshEntries.length > 0) {
      const fsIds = scaledMeshes
        ? scaledMeshes.map(({ mesh, compAttrs }) => emitStyledTriangleFaceSet(mesh, compAttrs, emit))
        : nodeMeshEntries.map((entry) => getOrEmitRigidFaceSet(entry));
      const shapeRep = emit(`IFCSHAPEREPRESENTATION(#${bodySubCtx},'Body','Tessellation',(${fsIds.map((id) => `#${id}`).join(',')}));`);
      repId = emit(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${shapeRep}));`);
    }

    const attrs: string[] = [`'${guid}'`, `#${ownerId}`, stepLabel(name), stepText(desc), stepLabel(objType), `#${placementId}`, repId ? `#${repId}` : '$'];
    while (attrs.length < attrCount) attrs.push('$');
    if (isSpatial && attrCount >= 9) attrs[8] = '.ELEMENT.';
    if (stepType === 'IFCBUILDINGSTOREY') {
      const elev = node.attributes.get('bsi::ifc::prop::Elevation');
      if (typeof elev === 'number' && Number.isFinite(elev)) attrs[9] = formatStepReal(elev);
    }

    const entityId = emit(`${stepType}(${attrs.join(',')});`);
    productEntityIds.set(node.path, { id: entityId, isSpatial });
    if (isSpatial) spatialEntityPaths.add(node.path);

    const psets = new Map<string, Map<string, string>>();
    const psetNameByRaw = new Map<string, string>(), usedPsetNames = new Set<string>(), usedPropNamesByPset = new Map<string, Set<string>>();
    for (const [k, v] of node.attributes) {
      if (k === 'bsi::ifc::prop::Name' || k === 'bsi::ifc::prop::Description' || k === 'bsi::ifc::prop::ObjectType') continue;
      const v5a = parseV5aKey(k);
      const rawPset = v5a ? v5a.setName : k.startsWith(ATTR.PROP_PREFIX) ? 'Pset_Ifc5Properties' : undefined;
      const rawProp = v5a ? v5a.name : k.startsWith(ATTR.PROP_PREFIX) ? k.slice(ATTR.PROP_PREFIX.length) : undefined;
      if (!rawPset || !rawProp) continue;
      const nominal = serializePropertyNominal(v);
      if (!nominal || truncateLabel(rawPset).length === 0 || truncateLabel(rawProp).length === 0) continue;
      let psetName = psetNameByRaw.get(rawPset);
      if (psetName === undefined) {
        psetNameByRaw.set(rawPset, psetName = uniqueTruncatedLabel(rawPset, usedPsetNames));
        if (psetName !== rawPset) (psetNameMap[node.path] ??= Object.create(null))[psetName] = rawPset;
      }
      let props = psets.get(psetName), usedProps = usedPropNamesByPset.get(psetName);
      if (!props) { psets.set(psetName, props = new Map()); usedPropNamesByPset.set(psetName, usedProps = new Set()); }
      const propName = uniqueTruncatedLabel(rawProp, usedProps!);
      props.set(propName, nominal);
      if (psetName !== rawPset || propName !== rawProp
        || (v5a && psetName === 'Pset_Ifc5Properties' && !ROOT_PROP_KEYS.has(propName) && node.attributes.has(`${ATTR.PROP_PREFIX}${propName}`))) {
        (propKeyMap[node.path] ??= Object.create(null))[`${psetName}\0${propName}`] = k;
      }
    }
    for (const [psetName, props] of psets) {
      if (props.size === 0) continue;
      const propIds = [...props.entries()].map(([pName, nom]) => emit(`IFCPROPERTYSINGLEVALUE(${stepLabel(pName)},$,${nom},$);`));
      const psetId = emit(`IFCPROPERTYSET('${deterministicGuid(`pset:${node.path}:${psetName}`, usedGuids)}',#${ownerId},${stepLabel(psetName)},$,(${propIds.map((id) => `#${id}`).join(',')}));`);
      emit(`IFCRELDEFINESBYPROPERTIES('${deterministicGuid(`relprop:${node.path}:${psetName}`, usedGuids)}',#${ownerId},$,$,(#${entityId}),#${psetId});`);
    }

    if (!isSpatial && stepType !== 'IFCVIRTUALELEMENT') {
      const mat = node.attributes.get(ATTR.MATERIAL) as { code?: unknown } | undefined;
      if (mat && typeof mat === 'object' && typeof mat.code === 'string' && mat.code.length > 0) {
        const matLabel = truncateLabel(mat.code);
        let matId = materialIds.get(matLabel);
        if (matId === undefined) materialIds.set(matLabel, matId = emit(`IFCMATERIAL(${stepLabel(matLabel)},$,$);`));
        pushMap(materialTargets, matId, entityId);
      }
    }
  };

  for (const node of classedNodes) emitProductNode(node, (node.attributes.get(ATTR.CLASS) as IfcClass).code);
  for (const node of meshOnlyNodes) emitProductNode(node, undefined);

  for (const [matId, targets] of materialTargets) {
    emit(`IFCRELASSOCIATESMATERIAL('${deterministicGuid(`relmat:${matId}`, usedGuids)}',#${ownerId},$,$,(${targets.map((id) => `#${id}`).join(',')}),#${matId});`);
  }

  const aggregatesByParent = new Map<number, number[]>(), aggParentOf = new Map<number, number>(), containsBySpatial = new Map<number, number[]>();
  const findNearestSpatialParent = (path: string): number | undefined => {
    const visited = new Set<string>([path]);
    for (let cur = parentPathOf.get(path); cur !== undefined && !visited.has(cur); cur = parentPathOf.get(cur)) {
      visited.add(cur);
      const info = productEntityIds.get(cur);
      if (info?.isSpatial) return info.id;
    }
    return undefined;
  };
  const wouldCreateCycle = (parentId: number, childId: number): boolean => {
    for (let cur: number | undefined = parentId; cur !== undefined; cur = aggParentOf.get(cur)) if (cur === childId) return true;
    return false;
  };

  let fallbackSiteId: number | undefined;
  const ensureFallbackSite = (): number => {
    if (fallbackSiteId !== undefined) return fallbackSiteId;
    const sitePlace = emitLocalPlacement(undefined, originPt, originAxis, emit);
    fallbackSiteId = emit(`IFCSITE('${deterministicGuid(`ifcx-default-site:${file.header.id}`, usedGuids)}',#${ownerId},'Default Site',$,$,#${sitePlace},$,$,.ELEMENT.,$,$,$,$,$);`);
    pushMap(aggregatesByParent, projectId, fallbackSiteId);
    aggParentOf.set(fallbackSiteId, projectId);
    return fallbackSiteId;
  };
  const defaultContainer = (): number =>
    (spatialEntityPaths.size > 0 ? productEntityIds.get(spatialEntityPaths.values().next().value!)!.id : ensureFallbackSite());

  for (const [path, info] of productEntityIds) {
    const spatialParentId = findNearestSpatialParent(path);
    if (info.isSpatial) {
      const candidate = spatialParentId ?? projectId;
      const aggParent = wouldCreateCycle(candidate, info.id) ? projectId : candidate;
      pushMap(aggregatesByParent, aggParent, info.id);
      aggParentOf.set(info.id, aggParent);
    } else {
      pushMap(containsBySpatial, spatialParentId ?? defaultContainer(), info.id);
    }
  }

  for (const [parentId, children] of aggregatesByParent) {
    emit(`IFCRELAGGREGATES('${deterministicGuid(`relagg:${parentId}`, usedGuids)}',#${ownerId},$,$,#${parentId},(${children.map((id) => `#${id}`).join(',')}));`);
  }
  for (const [containerId, elements] of containsBySpatial) {
    emit(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${deterministicGuid(`relcon:${containerId}`, usedGuids)}',#${ownerId},$,$,(${elements.map((id) => `#${id}`).join(',')}),#${containerId});`);
  }

  const meshRefs: Array<[number, number]> = [];
  const compactData: IfcxNode[] = file.data.map((node, idx) => {
    const fsId = rawMeshFaceSetId.get(idx);
    if (fsId === undefined || !node.attributes) return node;
    meshRefs.push([idx, fsId]);
    const { [ATTR.MESH]: _stripped, ...restAttrs } = node.attributes;
    return { ...node, attributes: restAttrs };
  });
  const extraTopLevel: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(file)) if (!STANDARD_TOP_KEYS.has(k) && v !== undefined) extraTopLevel[k] = v;
  const docStartId = nextId;
  const stepDigest = blake3Digest(lines.filter((l) => !/^#\d+=(?:IFCCARTESIANPOINTLIST3D|IFCTRIANGULATEDFACESET)\(/i.test(l)).join('\n'));
  const payload = JSON.stringify({
    formatVersion: 1, docStartId, stepDigest, header: file.header, imports: file.imports ?? [], schemas: file.schemas ?? {}, meshRefs,
    ...(Object.keys(guidToPath).length > 0 ? { guidToPath } : {}),
    ...(Object.keys(psetNameMap).length > 0 ? { psetNameMap } : {}),
    ...(Object.keys(propKeyMap).length > 0 ? { propKeyMap } : {}),
    ...(Object.keys(extraTopLevel).length > 0 ? { extraTopLevel } : {}),
    data: compactData,
  });
  const chunks = splitUtf16Safe(payload, IFCX_CHUNK_CHARS);
  const chunkPropIds = chunks.map((chunk, i) => emit(`IFCPROPERTYSINGLEVALUE('${IFCX_DOC_CHUNK_PREFIX}${i}',$,IFCTEXT('${escapeStepString(chunk)}'),$);`));
  const docPsetId = emit(`IFCPROPERTYSET('${deterministicGuid(`ifcx-doc-pset:${file.header.id}`, usedGuids)}',#${ownerId},'${IFCX_DOC_PSET_NAME}',$,(${chunkPropIds.map((id) => `#${id}`).join(',')}));`);
  emit(`IFCRELDEFINESBYPROPERTIES('${deterministicGuid(`ifcx-doc-rel:${file.header.id}`, usedGuids)}',#${ownerId},$,$,(#${projectId}),#${docPsetId});`);

  const content = encodeStepDocument(lines, stamp, author, options.schemaToken);
  return {
    content, sourceSchema: 'IFC5', targetSchema: 'IFC4', encoding: 'utf8',
    stats: { entityCount: lines.length, reconciledEditCount: 0, deletedEntityCount: 0, fileSize: content.byteLength, warnings: [] },
  };
}
