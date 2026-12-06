/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Native IFCX (IFC5 JSON) → IFC4 STEP (ISO-10303-21) writer.
 *
 * Emits a schema-valid IFC4 STEP file (IfcProject, spatial hierarchy, concrete
 * IFC4 product classes with IfcBuildingElementProxy fallback, IfcLocalPlacement,
 * native IfcTriangulatedFaceSet meshes, IfcSurfaceStyle, IfcPropertySet,
 * IfcMaterial, and IfcProjectedCRS/IfcMapConversion) plus a structured
 * `IfcLite_IfcxDocument` property set on IfcProject that references native
 * IfcTriangulatedFaceSet entities via an explicit `meshRefs` table so
 * `IFCX -> IFC4 -> IFCX` is semantically lossless without duplicating coordinates.
 */

import { escapeStepString, formatStepReal } from '@ifc-lite/data';
import { isValidUuid, uuidToIfcGuid } from '@ifc-lite/encoding';
import {
  ATTR,
  IFCLITE_ATTR,
  composeIfcx,
  parseV5aKey,
  type IfcClass,
  type IfcxFile,
  type IfcxNode,
} from '@ifc-lite/ifcx';
import type { IfcxToStepResult } from './ifcx-to-step.js';
import {
  asExactTriangleMesh,
  deterministicGuid,
  emitLocalPlacement,
  emitStyledTriangleFaceSet,
  encodeStepDocument,
  getIfc4ClassTable,
  readIfcxGeoreference,
  serializePropertyNominal,
  splitUtf16Safe,
  STANDARD_CASE_BASE,
  stepLabel,
  stepText,
  truncateLabel,
} from './ifcx-step-native-helpers.js';

export const IFCX_DOC_PSET_NAME = 'IfcLite_IfcxDocument';
export const IFCX_DOC_CHUNK_PREFIX = 'IfcxChunk_';

const IFCX_CHUNK_CHARS = 65_536;

/** Convert a native IFCX file (without STEP provenance) to a schema-valid IFC4 STEP model. */
export function exportNativeIfcxToStep(
  file: IfcxFile,
  options: { timeStamp?: string } = {},
): IfcxToStepResult {
  const composed = composeIfcx(file);
  const classTable = getIfc4ClassTable();
  const usedGuids = new Set<string>();
  const lines: string[] = [];
  let nextId = 1;
  const emit = (body: string): number => {
    const id = nextId++;
    lines.push(`#${id}=${body}`);
    return id;
  };

  const author = typeof file.header.author === 'string' && file.header.author.length > 0
    ? file.header.author
    : 'ifc-lite';
  const headerStamp = typeof file.header.timestamp === 'string' && file.header.timestamp.length > 0
    ? file.header.timestamp
    : undefined;
  const rawStamp = options.timeStamp || headerStamp || new Date().toISOString();
  const stamp = rawStamp.replace(/\.\d+Z$/, '').replace(/Z$/, '');
  const parsedTime = headerStamp ? Date.parse(headerStamp) : NaN;
  const unixSec = Number.isFinite(parsedTime) ? Math.max(0, Math.floor(parsedTime / 1000)) : 0;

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
    emit(
      `IFCMAPCONVERSION(#${modelCtx},#${crsId},${formatStepReal(georef.Eastings)},${formatStepReal(georef.Northings)},`
      + `${formatStepReal(georef.OrthogonalHeight)},${formatStepReal(georef.XAxisAbscissa)},${formatStepReal(georef.XAxisOrdinate)},${formatStepReal(georef.Scale)});`,
    );
  }

  // Track the latest active (non-null, non-deleted) layer index carrying an exact triangle mesh per path.
  const activeMeshIndexByPath = new Map<string, number>();
  for (let i = 0; i < file.data.length; i++) {
    const node = file.data[i];
    const attrs = node.attributes;
    if (!attrs || !(ATTR.MESH in attrs)) continue;
    const rawMesh = attrs[ATTR.MESH];
    if (rawMesh === null) {
      activeMeshIndexByPath.delete(node.path);
    } else if (asExactTriangleMesh(rawMesh)) {
      activeMeshIndexByPath.set(node.path, i);
    } else {
      activeMeshIndexByPath.delete(node.path);
    }
  }

  // Emit one native IfcTriangulatedFaceSet per active mesh on a non-deleted node.
  const rawMeshFaceSetId = new Map<number, number>();
  const faceSetByPath = new Map<string, number>();
  for (const [path, idx] of activeMeshIndexByPath) {
    if (composed.get(path)?.attributes.get(IFCLITE_ATTR.DELETED) === true) continue;
    const mesh = asExactTriangleMesh(file.data[idx].attributes?.[ATTR.MESH]);
    if (!mesh) continue;
    const fsId = emitStyledTriangleFaceSet(mesh, composed.get(path)?.attributes, emit);
    rawMeshFaceSetId.set(idx, fsId);
    faceSetByPath.set(path, fsId);
  }

  // Track GUID -> original IFCX path whenever the path is not directly recoverable from the IFC GUID.
  const guidToPath: Record<string, string> = {};
  const recordGuidMapping = (guid: string, path: string): void => {
    if (path === guid) return;
    if (isValidUuid(path) && uuidToIfcGuid(path) === guid) return;
    guidToPath[guid] = path;
  };

  let projectNode = undefined as ReturnType<typeof composed.get>;
  for (const node of composed.values()) {
    if (node.attributes.get(IFCLITE_ATTR.DELETED) === true) continue;
    const cls = node.attributes.get(ATTR.CLASS) as IfcClass | undefined;
    if (cls?.code === 'IfcProject') {
      projectNode = node;
      break;
    }
  }
  const projectGuid = deterministicGuid(projectNode?.path ?? `ifcx-project:${file.header.id}`, usedGuids);
  if (projectNode) recordGuidMapping(projectGuid, projectNode.path);
  const rawProjName = projectNode?.attributes.get('bsi::ifc::prop::Name');
  const projectName = (typeof rawProjName === 'string' && rawProjName.length > 0 ? rawProjName : undefined)
    ?? (typeof file.header.id === 'string' && file.header.id.length > 0 ? file.header.id : undefined)
    ?? 'IFCX Project';
  const rawProjDesc = projectNode?.attributes.get('bsi::ifc::prop::Description');
  const projectDesc = typeof rawProjDesc === 'string' ? rawProjDesc : undefined;
  const projectId = emit(
    `IFCPROJECT('${projectGuid}',#${ownerId},${stepLabel(projectName)},${stepText(projectDesc)},$,$,$,(#${modelCtx}),#${unitsId});`,
  );

  const parentPathOf = new Map<string, string>();
  for (const node of composed.values()) {
    for (const child of node.children.values()) {
      if (!parentPathOf.has(child.path) && child.path !== node.path) parentPathOf.set(child.path, node.path);
    }
  }

  const claimedFaceSets = new Set<number>();
  const productEntityIds = new Map<string, { id: number; isSpatial: boolean }>();
  const spatialEntityPaths = new Set<string>();
  const materialIds = new Map<string, number>();
  const materialTargets = new Map<number, number[]>();

  for (const node of composed.values()) {
    if (node === projectNode || node.attributes.get(IFCLITE_ATTR.DELETED) === true) continue;
    const cls = node.attributes.get(ATTR.CLASS) as IfcClass | undefined;
    const rawCode = typeof cls?.code === 'string' ? cls.code : undefined;
    const ownFs = faceSetByPath.get(node.path);
    if (!rawCode && ownFs === undefined) continue;

    const nodeFaceSets: number[] = [];
    if (ownFs !== undefined && !claimedFaceSets.has(ownFs)) {
      claimedFaceSets.add(ownFs);
      nodeFaceSets.push(ownFs);
    }
    if (rawCode) {
      const stack = [...node.children.values()];
      const seen = new Set<string>([node.path]);
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (seen.has(cur.path)) continue;
        seen.add(cur.path);
        const curCls = cur.attributes.get(ATTR.CLASS) as IfcClass | undefined;
        if (typeof curCls?.code === 'string') continue;
        const childFs = faceSetByPath.get(cur.path);
        if (childFs !== undefined && !claimedFaceSets.has(childFs)) {
          claimedFaceSets.add(childFs);
          nodeFaceSets.push(childFs);
        }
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
    const rawName = typeof node.attributes.get('bsi::ifc::prop::Name') === 'string'
      ? node.attributes.get('bsi::ifc::prop::Name') as string : undefined;
    const name = rawName ?? (stepType === 'IFCBUILDINGELEMENTPROXY' ? (rawCode || node.path || 'Proxy') : undefined);
    const desc = typeof node.attributes.get('bsi::ifc::prop::Description') === 'string'
      ? node.attributes.get('bsi::ifc::prop::Description') as string : undefined;
    const objType = typeof node.attributes.get('bsi::ifc::prop::ObjectType') === 'string'
      ? node.attributes.get('bsi::ifc::prop::ObjectType') as string
      : (!info && rawCode ? rawCode : undefined);

    const placementId = emitLocalPlacement(node, originPt, originAxis, emit);
    let repId: number | undefined;
    if (nodeFaceSets.length > 0 && !isSpatial) {
      const shapeRep = emit(`IFCSHAPEREPRESENTATION(#${bodySubCtx},'Body','Tessellation',(${nodeFaceSets.map((id) => `#${id}`).join(',')}));`);
      repId = emit(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${shapeRep}));`);
    }

    const attrs: string[] = [
      `'${guid}'`, `#${ownerId}`, stepLabel(name), stepText(desc), stepLabel(objType), `#${placementId}`, repId ? `#${repId}` : '$',
    ];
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
    for (const [k, v] of node.attributes) {
      if (k === 'bsi::ifc::prop::Name' || k === 'bsi::ifc::prop::Description' || k === 'bsi::ifc::prop::ObjectType') continue;
      const v5a = parseV5aKey(k);
      const rawPsetName = v5a ? v5a.setName : k.startsWith(ATTR.PROP_PREFIX) ? 'Pset_Ifc5Properties' : undefined;
      const rawPropName = v5a ? v5a.name : k.startsWith(ATTR.PROP_PREFIX) ? k.slice(ATTR.PROP_PREFIX.length) : undefined;
      if (!rawPsetName || !rawPropName) continue;
      const nominal = serializePropertyNominal(v);
      if (!nominal) continue;
      const psetName = truncateLabel(rawPsetName);
      const propName = truncateLabel(rawPropName);
      if (psetName.length === 0 || propName.length === 0) continue;
      let props = psets.get(psetName);
      if (!props) psets.set(psetName, props = new Map());
      props.set(propName, nominal);
    }
    for (const [psetName, props] of psets) {
      if (props.size === 0) continue;
      const propIds = [...props.entries()].map(([pName, nom]) => emit(`IFCPROPERTYSINGLEVALUE(${stepLabel(pName)},$,${nom},$);`));
      const psetId = emit(`IFCPROPERTYSET('${deterministicGuid(`pset:${node.path}:${psetName}`, usedGuids)}',#${ownerId},${stepLabel(psetName)},$,(${propIds.map((id) => `#${id}`).join(',')}));`);
      emit(`IFCRELDEFINESBYPROPERTIES('${deterministicGuid(`relprop:${node.path}:${psetName}`, usedGuids)}',#${ownerId},$,$,(#${entityId}),#${psetId});`);
    }

    const mat = node.attributes.get(ATTR.MATERIAL) as { code?: unknown } | undefined;
    if (mat && typeof mat === 'object' && typeof mat.code === 'string' && mat.code.length > 0) {
      const matLabel = truncateLabel(mat.code);
      let matId = materialIds.get(matLabel);
      if (matId === undefined) materialIds.set(matLabel, matId = emit(`IFCMATERIAL(${stepLabel(matLabel)},$,$);`));
      let targets = materialTargets.get(matId);
      if (!targets) materialTargets.set(matId, targets = []);
      targets.push(entityId);
    }
  }

  const orphanFaceSets = [...rawMeshFaceSetId.values()].filter((id) => !claimedFaceSets.has(id));
  if (orphanFaceSets.length > 0) {
    const placeId = emitLocalPlacement(undefined, originPt, originAxis, emit);
    const rep = emit(`IFCSHAPEREPRESENTATION(#${bodySubCtx},'Body','Tessellation',(${orphanFaceSets.map((id) => `#${id}`).join(',')}));`);
    const pds = emit(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}));`);
    const proxyId = emit(`IFCBUILDINGELEMENTPROXY('${deterministicGuid(`ifcx-orphan-meshes:${file.header.id}`, usedGuids)}',#${ownerId},'IfcXMeshGeometry',$,'IfcXMeshGeometry',#${placeId},#${pds},$,$);`);
    productEntityIds.set('__ifclite_orphan_meshes__', { id: proxyId, isSpatial: false });
  }

  for (const [matId, targets] of materialTargets) {
    emit(`IFCRELASSOCIATESMATERIAL('${deterministicGuid(`relmat:${matId}`, usedGuids)}',#${ownerId},$,$,(${targets.map((id) => `#${id}`).join(',')}),#${matId});`);
  }

  const aggregatesByParent = new Map<number, number[]>();
  const aggParentOf = new Map<number, number>();
  const containsBySpatial = new Map<number, number[]>();
  const findNearestSpatialParent = (path: string): number | undefined => {
    const visited = new Set<string>([path]);
    let cur = parentPathOf.get(path);
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      const info = productEntityIds.get(cur);
      if (info?.isSpatial) return info.id;
      cur = parentPathOf.get(cur);
    }
    return undefined;
  };
  const wouldCreateCycle = (parentId: number, childId: number): boolean => {
    let cur: number | undefined = parentId;
    while (cur !== undefined) {
      if (cur === childId) return true;
      cur = aggParentOf.get(cur);
    }
    return false;
  };

  let fallbackSiteId: number | undefined;
  const ensureFallbackSite = (): number => {
    if (fallbackSiteId !== undefined) return fallbackSiteId;
    const sitePlace = emitLocalPlacement(undefined, originPt, originAxis, emit);
    fallbackSiteId = emit(`IFCSITE('${deterministicGuid(`ifcx-default-site:${file.header.id}`, usedGuids)}',#${ownerId},'Default Site',$,$,#${sitePlace},$,$,.ELEMENT.,$,$,$,$,$);`);
    let projChildren = aggregatesByParent.get(projectId);
    if (!projChildren) aggregatesByParent.set(projectId, projChildren = []);
    projChildren.push(fallbackSiteId);
    aggParentOf.set(fallbackSiteId, projectId);
    return fallbackSiteId;
  };

  for (const [path, info] of productEntityIds) {
    const spatialParentId = findNearestSpatialParent(path);
    if (info.isSpatial) {
      const candidate = spatialParentId ?? projectId;
      const aggParent = wouldCreateCycle(candidate, info.id) ? projectId : candidate;
      let list = aggregatesByParent.get(aggParent);
      if (!list) aggregatesByParent.set(aggParent, list = []);
      list.push(info.id);
      aggParentOf.set(info.id, aggParent);
    } else {
      const containerId = spatialParentId ?? (spatialEntityPaths.size > 0
        ? productEntityIds.get(spatialEntityPaths.values().next().value!)!.id
        : ensureFallbackSite());
      let list = containsBySpatial.get(containerId);
      if (!list) containsBySpatial.set(containerId, list = []);
      list.push(info.id);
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
  const payload = JSON.stringify({
    formatVersion: 1,
    header: file.header,
    imports: file.imports ?? [],
    schemas: file.schemas ?? {},
    meshRefs,
    ...(Object.keys(guidToPath).length > 0 ? { guidToPath } : {}),
    data: compactData,
  });
  const chunks = splitUtf16Safe(payload, IFCX_CHUNK_CHARS);
  const chunkPropIds = chunks.map((chunk, i) =>
    emit(`IFCPROPERTYSINGLEVALUE('${IFCX_DOC_CHUNK_PREFIX}${i}',$,IFCTEXT('${escapeStepString(chunk)}'),$);`));
  const docPsetId = emit(
    `IFCPROPERTYSET('${deterministicGuid(`ifcx-doc-pset:${file.header.id}`, usedGuids)}',#${ownerId},'${IFCX_DOC_PSET_NAME}',$,(${chunkPropIds.map((id) => `#${id}`).join(',')}));`,
  );
  emit(`IFCRELDEFINESBYPROPERTIES('${deterministicGuid(`ifcx-doc-rel:${file.header.id}`, usedGuids)}',#${ownerId},$,$,(#${projectId}),#${docPsetId});`);

  const content = encodeStepDocument(lines, stamp, author);
  return {
    content,
    sourceSchema: 'IFC5',
    targetSchema: 'IFC4',
    stats: { entityCount: lines.length, reconciledEditCount: 0, deletedEntityCount: 0, fileSize: content.byteLength, warnings: [] },
  };
}
