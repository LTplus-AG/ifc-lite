/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Preamble (project, site, building, contexts, units, default style) and
 * material association STEP emitters for `IfcCreator`.
 */

import type { MaterialDef, ProjectParams } from './types.js';
import type { EmitEntity } from './ifc-creator-cost.js';
import { assertCostSchema, emitMonetaryUnit } from './ifc-creator-cost.js';
import { esc, num } from './ifc-creator-math.js';
import { emitDefaultStyle } from './ifc-creator-styles.js';
import { emitCartesianPoint, emitDirection } from './ifc-creator-geometry.js';

export interface PreambleIds {
  ownerHistoryId: number;
  originId: number;
  dirZ: number;
  dirX: number;
  worldPlacementId: number;
  contextId: number;
  subContextBody: number;
  subContextAxis: number;
  unitAssignmentId: number;
  lengthUnitId: number;
  defaultStyleId: number;
  projectId: number;
  siteId: number;
  buildingId: number;
  buildingPlacementId: number;
}

export interface PreambleContext {
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  emit: EmitEntity;
  newGlobalId: () => string;
  nowMs: () => number;
  pushEntity: (expressId: number, type: string, name: string) => void;
}

/** Emit project owner history, geometry contexts, unit assignment, default style, and spatial root. */
export function emitPreamble(params: ProjectParams, ctx: PreambleContext): PreambleIds {
  const { emit } = ctx;
  const personId = emit('IFCPERSON', "$,$,'',$,$,$,$,$");
  const orgId = emit('IFCORGANIZATION', `$,'${esc(params.Organization ?? 'ifc-lite')}',$,$,$`);
  const personOrgId = emit('IFCPERSONANDORGANIZATION', `#${personId},#${orgId},$`);
  const appId = emit('IFCAPPLICATION', `#${orgId},'1.0','ifc-lite','ifc-lite'`);

  const timestamp = Math.floor(ctx.nowMs() / 1000);
  const ownerHistoryId = emit(
    'IFCOWNERHISTORY',
    `#${personOrgId},#${appId},$,.NOCHANGE.,$,$,$,${timestamp}`,
  );

  // Shared geometry primitives
  const originId = emitCartesianPoint(emit, [0, 0, 0]);
  const dirZ = emitDirection(emit, [0, 0, 1]);
  const dirX = emitDirection(emit, [1, 0, 0]);

  // World coordinate placement
  const worldAxisId = emit('IFCAXIS2PLACEMENT3D', `#${originId},#${dirZ},#${dirX}`);
  const worldPlacementId = emit('IFCLOCALPLACEMENT', `$,#${worldAxisId}`);

  // Geometric representation context
  const contextId = emit('IFCGEOMETRICREPRESENTATIONCONTEXT', `$,'Model',3,1.0E-5,#${worldAxisId},$`);
  const subContextBody = emit(
    'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
    `$,'Body',*,*,*,*,#${contextId},$,.MODEL_VIEW.,$`,
  );
  const subContextAxis = emit(
    'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
    `$,'Axis',*,*,*,*,#${contextId},$,.GRAPH_VIEW.,$`,
  );

  // Units
  const { unitAssignmentId, lengthUnitId } = emitUnits(
    ctx.schema,
    params.LengthUnit ?? 'METRE',
    params.Currency,
    emit,
  );

  // Default surface style — light grey with some specularity
  const defaultStyleId = emitDefaultStyle({ emit });

  // IfcProject
  const projectGlobalId = ctx.newGlobalId();
  const projectName = params.Name ?? 'Project';
  const projectDesc = params.Description ? `'${esc(params.Description)}'` : '$';
  const projectId = emit(
    'IFCPROJECT',
    `'${projectGlobalId}',#${ownerHistoryId},'${esc(projectName)}',${projectDesc},$,$,$,(#${contextId}),#${unitAssignmentId}`,
  );
  ctx.pushEntity(projectId, 'IfcProject', projectName);

  // IfcSite
  const siteGlobalId = ctx.newGlobalId();
  const siteId = emit(
    'IFCSITE',
    `'${siteGlobalId}',#${ownerHistoryId},'Site',$,$,#${worldPlacementId},$,$,.ELEMENT.,$,$,$,$,$`,
  );
  ctx.pushEntity(siteId, 'IfcSite', 'Site');

  // IfcBuilding. IFC2X3 PlacesObject is [1:1], so there the building gets its own placement under the site's.
  const buildingPlacementId = ctx.schema === 'IFC2X3'
    ? emit('IFCLOCALPLACEMENT', `#${worldPlacementId},#${worldAxisId}`)
    : worldPlacementId;
  const buildingGlobalId = ctx.newGlobalId();
  const buildingId = emit(
    'IFCBUILDING',
    `'${buildingGlobalId}',#${ownerHistoryId},'Building',$,$,#${buildingPlacementId},$,$,.ELEMENT.,$,$,$`,
  );
  ctx.pushEntity(buildingId, 'IfcBuilding', 'Building');

  return {
    ownerHistoryId,
    originId,
    dirZ,
    dirX,
    worldPlacementId,
    contextId,
    subContextBody,
    subContextAxis,
    unitAssignmentId,
    lengthUnitId,
    defaultStyleId,
    projectId,
    siteId,
    buildingId,
    buildingPlacementId,
  };
}

function emitUnits(
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3',
  lengthUnit: string,
  currency: string | undefined,
  emit: EmitEntity,
): { unitAssignmentId: number; lengthUnitId: number } {
  // Only the documented non-metre spellings change the physical scale.
  // Other text has always meant metres, including misspelled units.
  if (lengthUnit !== 'MILLIMETRE' && lengthUnit !== 'FOOT'
      && !['M', 'METRE', 'METRES', 'METER', 'METERS'].includes(String(lengthUnit).trim().toUpperCase())) {
    console.warn(`[ifc-lite/create] Unknown LengthUnit "${lengthUnit}". Using METRE. Choose METRE, MILLIMETRE or FOOT.`);
  }

  const dimensions = emit('IFCDIMENSIONALEXPONENTS', lengthUnit === 'FOOT' ? '1,0,0,0,0,0,0' : '0,0,0,0,0,0,0');
  const siLengthId = emit('IFCSIUNIT', `*,.LENGTHUNIT.,$,.METRE.`);

  let lengthUnitId = siLengthId;
  if (lengthUnit === 'MILLIMETRE') {
    lengthUnitId = emit('IFCSIUNIT', `*,.LENGTHUNIT.,.MILLI.,.METRE.`);
  } else if (lengthUnit === 'FOOT') {
    // Coordinates are already in project units. The conversion belongs on
    // the assigned unit, with the metre as its base.
    const factor = emit('IFCMEASUREWITHUNIT', `IFCLENGTHMEASURE(0.3048),#${siLengthId}`);
    lengthUnitId = emit('IFCCONVERSIONBASEDUNIT', `#${dimensions},.LENGTHUNIT.,'FOOT',#${factor}`);
  }

  const siAreaId = emit('IFCSIUNIT', `*,.AREAUNIT.,$,.SQUARE_METRE.`);
  const siVolumeId = emit('IFCSIUNIT', `*,.VOLUMEUNIT.,$,.CUBIC_METRE.`);
  const siAngleId = emit('IFCSIUNIT', `*,.PLANEANGLEUNIT.,$,.RADIAN.`);

  // Absent currency stays absent: no IfcMonetaryUnit is written at all, so
  // the cost read model reports no project currency rather than a guess.
  const units = [lengthUnitId, siAreaId, siVolumeId, siAngleId];
  if (currency !== undefined) {
    assertCostSchema(schema, 'ProjectParams.Currency'); // IFC2X3 Currency is an enum
    units.push(emitMonetaryUnit(currency, emit));
  }

  const unitAssignmentId = emit('IFCUNITASSIGNMENT', `(${units.map(id => `#${id}`).join(',')})`);
  return { unitAssignmentId, lengthUnitId };
}

export interface MaterialContext {
  emit: EmitEntity;
  ifc4Only: (value: string) => string;
  materialCache: Map<string, number>;
  elementMaterials: Map<number, number>;
}

/** Get or create a shared IfcMaterial entity (IFC4: Name, Description, Category). */
function getOrCreateMaterial(ctx: MaterialContext, name: string, category?: string): number {
  const cached = ctx.materialCache.get(name);
  if (cached !== undefined) return cached;

  const cat = category ? `'${esc(category)}'` : '$';
  const matId = ctx.emit('IFCMATERIAL', `'${esc(name)}'${ctx.ifc4Only(`$,${cat}`)}`);
  ctx.materialCache.set(name, matId);
  return matId;
}

/** Emit IfcMaterial / IfcMaterialLayerSet and defer the element's material association. */
export function assignElementMaterial(elementId: number, def: MaterialDef, ctx: MaterialContext): void {
  let materialRefId: number;

  if (def.Layers && def.Layers.length > 0) {
    const layerIds: number[] = [];
    for (const layer of def.Layers) {
      const matId = getOrCreateMaterial(ctx, layer.Name, layer.Category);
      const ventilated = layer.IsVentilated ? '.T.' : '.F.';
      const layerName = `'${esc(layer.Name)}'`;
      const layerCategory = layer.Category ? `'${esc(layer.Category)}'` : '$';
      // IFC4: Material, LayerThickness, IsVentilated, Name, Description, Category, Priority
      const layerId = ctx.emit(
        'IFCMATERIALLAYER',
        `#${matId},${num(layer.Thickness)},${ventilated}${ctx.ifc4Only(`${layerName},$,${layerCategory},$`)}`,
      );
      layerIds.push(layerId);
    }
    const layerRefs = layerIds.map(id => `#${id}`).join(',');
    // IFC4: MaterialLayers, LayerSetName, Description
    materialRefId = ctx.emit('IFCMATERIALLAYERSET', `(${layerRefs}),'${esc(def.Name)}'${ctx.ifc4Only('$')}`);
  } else {
    materialRefId = getOrCreateMaterial(ctx, def.Name, def.Category);
  }

  ctx.elementMaterials.set(elementId, materialRefId);
}

/** Emit batched `IfcRelAssociatesMaterial` relationships — one per unique material ref. */
export function emitMaterialAssociations(
  elementMaterials: Map<number, number>,
  ownerRef: string,
  newGlobalId: () => string,
  emit: EmitEntity,
): void {
  const groups = new Map<number, number[]>();
  for (const [elementId, materialRefId] of elementMaterials) {
    const group = groups.get(materialRefId);
    if (group) group.push(elementId);
    else groups.set(materialRefId, [elementId]);
  }

  for (const [materialRefId, elementIds] of groups) {
    const globalId = newGlobalId();
    const refs = elementIds.map(id => `#${id}`).join(',');
    emit('IFCRELASSOCIATESMATERIAL', `'${globalId}',${ownerRef},$,$,(${refs}),#${materialRefId}`);
  }
}
