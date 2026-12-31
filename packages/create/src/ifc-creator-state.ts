/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Internal mutable STEP document registry & context factory for `IfcCreator`.
 *
 * Owns express-ID allocation, GlobalId uniqueness enforcement, STEP line buffering,
 * spatial/wall/style/material registries, and narrow context adapters handed to
 * the domain emitter modules.
 */

import type { CreatedEntity, CreateResult, ProjectParams, StoreyParams, WorkScheduleParams } from './types.js';
import { esc, num, stepLine } from './ifc-creator-math.js';
import { classificationToken } from './ifc-creator-predefined-type.js';
import { ifc2x3Unsupported, workControlAttrs, type SchedulingContext } from './ifc-creator-scheduling.js';
import type { DefinitionContext } from './ifc-creator-definitions.js';
import type { TerrainContext, TerrainWriter } from './ifc-creator-terrain.js';
import { createTerrainWriter } from './ifc-creator-terrain.js';
import type { GeotechnicalContext, GeotechnicalWriter } from './ifc-creator-geotechnical.js';
import { createGeotechnicalWriter } from './ifc-creator-geotechnical.js';
import { emitRelFillsElement, emitSpatialRelationships, spaceIdsOf } from './ifc-creator-relationships.js';
import { emitStyledItems } from './ifc-creator-styles.js';
import { buildStepHeader } from './ifc-creator-header.js';
import type { ElementEmitterContext, GeometryContext } from './ifc-creator-geometry.js';
import { emitMaterialAssociations, emitPreamble, type MaterialContext } from './ifc-creator-preamble.js';
import { generateIfcGuid, isValidIfcGuid } from '@ifc-lite/encoding';
import { fileSchemaIdentifier } from '@ifc-lite/data';

export class IfcCreatorState {
  private nextId = 1;
  private lines: string[] = [];
  readonly entities: CreatedEntity[] = [];
  readonly schema: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  private usedGlobalIds = new Set<string>();

  readonly projectId: number;
  readonly siteId: number;
  readonly buildingId: number;
  readonly buildingPlacementId: number;
  readonly ownerHistoryId: number;
  readonly contextId: number;
  readonly subContextBody: number;
  readonly subContextAxis: number;
  readonly dirZ: number;
  readonly worldPlacementId: number;
  readonly lengthUnitId: number;
  readonly defaultStyleId: number;

  readonly siteElements: number[] = [];
  readonly projectElements: number[] = [];
  private georeferenced = false;
  private finalized = false;

  readonly elementSolids: Map<number, number[]> = new Map();
  readonly elementColors: Map<number, { name: string; rgb: [number, number, number] }> = new Map();
  readonly materialCache: Map<string, number> = new Map();
  readonly elementMaterials: Map<number, number> = new Map();

  readonly storeyIds: number[] = [];
  readonly storeyElements: Map<number, number[]> = new Map();
  readonly storeyPlacements: Map<number, number> = new Map();
  readonly elementStoreys: Map<number, number> = new Map();
  readonly wallPlacements: Map<number, number> = new Map();
  readonly wallThicknesses: Map<number, number> = new Map();

  private readonly projectParams: ProjectParams;
  private readonly fixedTimestampMs: number | null;
  private readonly guidSource: (() => string) | null;
  private cachedGeometryCtx?: GeometryContext;
  private cachedElementCtx?: ElementEmitterContext;
  private cachedDefinitionCtx?: DefinitionContext;
  private cachedSchedulingCtx?: SchedulingContext;
  private cachedMaterialCtx?: MaterialContext;

  constructor(params: ProjectParams) {
    this.projectParams = params;
    this.schema = params.Schema ?? 'IFC4';
    this.fixedTimestampMs = params.Timestamp === undefined
      ? null
      : typeof params.Timestamp === 'number' ? params.Timestamp : params.Timestamp.getTime();
    if (this.fixedTimestampMs !== null
      && (!Number.isFinite(this.fixedTimestampMs) || Number.isNaN(new Date(this.fixedTimestampMs).getTime()))) {
      throw new Error('IfcCreator: Timestamp must be a finite epoch-milliseconds number within the Date range, or a valid Date');
    }
    this.guidSource = params.GuidSource ?? null;

    const ids = emitPreamble(params, {
      schema: this.schema,
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      nowMs: () => this.nowMs(),
      pushEntity: (expressId, type, Name) => this.entities.push({ expressId, type, Name }),
    });
    this.ownerHistoryId = ids.ownerHistoryId;
    this.dirZ = ids.dirZ;
    this.worldPlacementId = ids.worldPlacementId;
    this.contextId = ids.contextId;
    this.subContextBody = ids.subContextBody;
    this.subContextAxis = ids.subContextAxis;
    this.lengthUnitId = ids.lengthUnitId;
    this.defaultStyleId = ids.defaultStyleId;
    this.projectId = ids.projectId;
    this.siteId = ids.siteId;
    this.buildingId = ids.buildingId;
    this.buildingPlacementId = ids.buildingPlacementId;
  }

  nowMs(): number {
    return this.fixedTimestampMs ?? Date.now();
  }

  newGlobalId(): string {
    const generate = this.guidSource ?? generateIfcGuid;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const result = generate();
      if (this.guidSource !== null && !isValidIfcGuid(result)) {
        throw new Error(`IfcCreator: GuidSource returned an invalid IFC GlobalId: '${result}' (must be 22 characters of the IFC base64 alphabet)`);
      }
      if (!this.usedGlobalIds.has(result)) {
        this.usedGlobalIds.add(result);
        return result;
      }
    }
    throw new Error('IfcCreator: could not generate a unique GlobalId after 100 attempts - the GuidSource is repeating already-used values');
  }

  /** Validate and reserve an explicitly supplied GlobalId, or generate a fresh unique one. */
  resolveGlobalId(explicit?: string): string {
    if (explicit === undefined) return this.newGlobalId();
    if (!isValidIfcGuid(explicit)) {
      throw new Error(`IfcCreator: invalid explicit GlobalId '${explicit}' (must be 22 characters of the IFC base64 alphabet)`);
    }
    if (this.usedGlobalIds.has(explicit)) {
      throw new Error(`IfcCreator: duplicate GlobalId '${explicit}' is already in use`);
    }
    this.usedGlobalIds.add(explicit);
    return explicit;
  }

  readonly emitEntity = (type: string, attrs: string): number => {
    const entityId = this.nextId++;
    this.lines.push(stepLine(entityId, type, attrs));
    return entityId;
  };

  get ownerRef(): string {
    return `#${this.ownerHistoryId}`;
  }

  addStorey(params: StoreyParams, addLocalPlacement: (relativeTo: number, location: [number, number, number]) => number): number {
    const id = this.nextId++;
    const globalId = this.newGlobalId();
    const name = params.Name ?? 'Storey';
    const desc = params.Description ? `'${esc(params.Description)}'` : '$';
    const elevation = num(params.Elevation);
    const storeyPlacementId = addLocalPlacement(this.buildingPlacementId, [0, 0, params.Elevation]);
    this.lines.push(stepLine(
      id,
      'IFCBUILDINGSTOREY',
      `'${globalId}',#${this.ownerHistoryId},'${esc(name)}',${desc},$,#${storeyPlacementId},$,$,.ELEMENT.,${elevation}`,
    ));
    this.storeyIds.push(id);
    this.storeyElements.set(id, []);
    this.storeyPlacements.set(id, storeyPlacementId);
    this.entities.push({ expressId: id, type: 'IfcBuildingStorey', Name: name });
    return id;
  }

  buildWorkControl(entity: 'IFCWORKSCHEDULE' | 'IFCWORKPLAN', params: WorkScheduleParams): number {
    if (this.schema === 'IFC2X3') {
      throw ifc2x3Unsupported(
        entity === 'IFCWORKSCHEDULE' ? 'addIfcWorkSchedule' : 'addIfcWorkPlan',
        'work controls (dates are IfcDateAndTime references there)',
      );
    }
    const id = this.emitEntity(entity, workControlAttrs(params, this.newGlobalId(), this.ownerRef, this.nowMs()));
    this.entities.push({
      expressId: id,
      type: entity === 'IFCWORKSCHEDULE' ? 'IfcWorkSchedule' : 'IfcWorkPlan',
      Name: params.Name,
    });
    return id;
  }

  terrainWriter(): TerrainWriter {
    const ctx: TerrainContext = {
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      ownerRef: this.ownerRef,
      modelContextRef: `#${this.contextId}`,
      bodyContextRef: `#${this.subContextBody}`,
      axisContextRef: `#${this.subContextAxis}`,
      sitePlacementRef: `#${this.worldPlacementId}`,
      assertSchema: (feature: string) => {
        if (this.schema !== 'IFC4X3') {
          throw new Error(`${feature} requires the IFC4X3 schema — IfcTriangulatedIrregularNetwork and the survey/terrain predefined types do not exist in ${this.schema}`);
        }
      },
    };
    return createTerrainWriter(ctx, {
      trackSiteProduct: (expressId, type, Name) => {
        this.siteElements.push(expressId);
        this.entities.push({ expressId, type, Name });
      },
      lengthUnitRef: () => `#${this.lengthUnitId}`,
      siteId: () => this.siteId,
      trackProjectProduct: (expressId, type, Name) => {
        this.projectElements.push(expressId);
        this.entities.push({ expressId, type, Name });
      },
      claimGeoreferencing: () => {
        if (this.georeferenced) {
          throw new Error('setGeoreferencing: already called — a file has at most one IfcMapConversion for its model context');
        }
        this.georeferenced = true;
      },
    });
  }

  geotechnicalWriter(): GeotechnicalWriter {
    const ctx: GeotechnicalContext = {
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      resolveGlobalId: (explicit?: string) => this.resolveGlobalId(explicit),
      ownerRef: this.ownerRef,
      sitePlacementId: this.worldPlacementId,
      geometryContext: this.geometryContext(),
      assertSchema: (feature: string) => {
        if (this.schema !== 'IFC4X3') {
          throw new Error(`${feature} requires the IFC4X3 schema — IfcBorehole and IfcGeotechnicalStratum do not exist in ${this.schema}`);
        }
      },
    };
    return createGeotechnicalWriter(ctx, {
      siteId: () => this.siteId,
      trackSiteProduct: (expressId, type, Name) => {
        this.siteElements.push(expressId);
        this.entities.push({ expressId, type, Name });
      },
      trackPartProduct: (expressId, type, Name, solids) => {
        this.elementSolids.set(expressId, solids);
        this.entities.push({ expressId, type, Name });
      },
      trackBoreholeSolids: (expressId, solids) => {
        this.elementSolids.set(expressId, solids);
      },
    });
  }

  geometryContext(): GeometryContext {
    return (this.cachedGeometryCtx ??= {
      emit: this.emitEntity,
      dirZ: this.dirZ,
      subContextBody: this.subContextBody,
      subContextAxis: this.subContextAxis,
      ifc4Only: (v: string) => this.ifc4Only(v),
      ifc2x3Only: (v: string) => this.ifc2x3Only(v),
    });
  }

  elementContext(): ElementEmitterContext {
    return (this.cachedElementCtx ??= {
      ...this.geometryContext(),
      schema: this.schema,
      ownerRef: this.ownerRef,
      newGlobalId: () => this.newGlobalId(),
      getStoreyPlacement: (storeyId: number) => this.getStoreyPlacement(storeyId),
      classified: (entity, op, p, fallback, attr) => this.classified(entity, op, p, fallback, attr),
      registerElement: (storeyId, elementId, type, Name, solids) => {
        this.elementSolids.set(elementId, solids);
        this.trackElement(storeyId, elementId);
        this.entities.push({ expressId: elementId, type, Name });
      },
      registerWall: (wallId, placementId, thickness) => {
        this.wallPlacements.set(wallId, placementId);
        this.wallThicknesses.set(wallId, thickness);
      },
      getHostedWallInfo: (wallId: number) => this.getHostedWallInfo(wallId),
      addRelFillsElement: (openingId: number, fillingId: number) => emitRelFillsElement(openingId, fillingId, {
        emit: this.emitEntity,
        newGlobalId: () => this.newGlobalId(),
        ownerRef: this.ownerRef,
      }),
      pushEntity: (expressId, type, Name) => this.entities.push({ expressId, type, Name }),
    });
  }

  definitionContext(): DefinitionContext {
    return (this.cachedDefinitionCtx ??= {
      schema: this.schema,
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      ownerRef: this.ownerRef,
      ifc4Only: (v: string) => this.ifc4Only(v),
    });
  }

  schedulingContext(): SchedulingContext {
    return (this.cachedSchedulingCtx ??= {
      schema: this.schema,
      ownerRef: this.ownerRef,
      allocId: () => this.nextId++,
      line: (id: number, type: string, attrs: string) => { this.lines.push(stepLine(id, type, attrs)); },
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      ifc4Only: (v: string) => this.ifc4Only(v),
    });
  }

  materialContext(): MaterialContext {
    return (this.cachedMaterialCtx ??= {
      emit: this.emitEntity,
      ifc4Only: (v: string) => this.ifc4Only(v),
      materialCache: this.materialCache,
      elementMaterials: this.elementMaterials,
    });
  }

  finalizeToIfc(): CreateResult {
    if (this.finalized) throw new Error('toIfc() has already been called — creator is not reusable');
    this.finalized = true;

    emitStyledItems(this.elementSolids, this.elementColors, this.defaultStyleId, {
      emit: this.emitEntity,
      wrapStyles: this.schema === 'IFC2X3',
    });
    emitMaterialAssociations(this.elementMaterials, this.ownerRef, () => this.newGlobalId(), this.emitEntity);
    emitSpatialRelationships({
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      ownerRef: this.ownerRef,
      projectId: this.projectId,
      siteId: this.siteId,
      buildingId: this.buildingId,
      storeyIds: this.storeyIds,
      storeyElements: this.storeyElements,
      spaceIds: spaceIdsOf(this.entities),
      siteElements: this.siteElements,
      projectElements: this.projectElements,
    });

    const header = buildStepHeader(
      this.nowMs(),
      this.projectParams.Author ?? '',
      this.projectParams.Organization ?? '',
      fileSchemaIdentifier(this.schema),
      this.projectParams,
    );
    const content = `${header}DATA;\n${this.lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
    return {
      content,
      entities: [...this.entities],
      stats: { entityCount: this.lines.length, fileSize: new TextEncoder().encode(content).length },
    };
  }

  private getStoreyPlacement(storeyId: number): number {
    const placementId = this.storeyPlacements.get(storeyId);
    if (placementId === undefined) throw new Error(`Unknown storeyId #${storeyId} — call addIfcBuildingStorey() first`);
    return placementId;
  }

  private getHostedWallInfo(wallId: number): { storeyId: number; placementId: number; wallThickness: number } {
    const storeyId = this.elementStoreys.get(wallId);
    const placementId = this.wallPlacements.get(wallId);
    const wallThickness = this.wallThicknesses.get(wallId);
    if (storeyId === undefined || placementId === undefined || wallThickness === undefined) {
      throw new Error(`Unknown wallId #${wallId} — call addIfcWall() first`);
    }
    return { storeyId, placementId, wallThickness };
  }

  private trackElement(storeyId: number, elementId: number): void {
    const elements = this.storeyElements.get(storeyId);
    if (!elements) throw new Error(`Unknown storeyId #${storeyId} — call addIfcBuildingStorey() first`);
    elements.push(elementId);
    this.elementStoreys.set(elementId, storeyId);
  }

  private ifc4Only(v: string): string { return this.schema === 'IFC2X3' ? '' : `,${v}`; }
  private ifc2x3Only(v: string): string { return this.schema === 'IFC2X3' ? `,${v}` : ''; }
  private classified(
    entity: string,
    op: string,
    p: { PredefinedType?: string; ObjectType?: string },
    fallback: string,
    attribute?: string,
  ): string {
    const t = classificationToken(this.schema, { entity, value: p.PredefinedType, fallback, objectType: p.ObjectType, op, attribute });
    return t === null ? '' : `,${t}`;
  }
}
