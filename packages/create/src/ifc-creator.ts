/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IfcCreator — build valid IFC4 STEP files from scratch.
 *
 * Coordinate convention (construction-standard):
 * - Walls: Start/End define the wall centerline axis in plan.
 *   The wall solid goes exactly from Start to End, centered on thickness.
 * - Slabs/Roofs: Position is the minimum corner (bottom-left in plan).
 *   Width extends along +X, Depth along +Y, Thickness along +Z.
 * - Columns: Position is the base center. Width(X) × Depth(Y) × Height(Z).
 * - Beams: Start/End define the beam axis. Cross-section centered on axis.
 * - Stairs: Position is the nose of the first tread, treads go along +X.
 * - Openings: Position is relative to host element. [along_axis, 0, sill_height].
 *
 * All values in metres unless LengthUnit is overridden.
 */

import type {
  Point3D, Point2D, Placement3D, ProfileDef, GenericElementParams, AxisElementParams,
  WallParams, SlabParams, ColumnParams, BeamParams, StairParams, RoofParams, GableRoofParams, WallDoorParams, WallWindowParams,
  DoorParams, WindowParams, RampParams, RailingParams, PlateParams, MemberParams, FootingParams, PileParams, SpaceParams,
  CurtainWallParams, FurnishingParams, ProxyParams, ProjectParams, StoreyParams, PropertySetDef, QuantitySetDef, MaterialDef,
  WorkScheduleParams, WorkPlanParams, TaskParams, SequenceParams, WorkCalendarParams, CreatedEntity, CreateResult,
} from './types.js';

import type {
  CostItemParams, CostQuantityParams, CostScheduleParams, CostTypedValue,
  CostValueParams, SIUnitParams,
} from './types-cost.js';
import { esc, stepLine, num, assertPositiveFinite } from './ifc-creator-math.js';
import { classificationToken } from './ifc-creator-predefined-type.js';
import {
  emitWorkCalendar, emitTask, emitRelSequence, emitRelAssignsToControl,
  emitRelAssignsToProcess, emitRelNests, workControlAttrs, ifc2x3Unsupported,
  type SchedulingContext,
} from './ifc-creator-scheduling.js';
import {
  assertCostSchema, emitCostItem, emitCostSchedule, emitCostValue,
  emitMeasureWithUnit, emitMonetaryUnit, emitPhysicalQuantity,
  emitRelAssignsToProduct, emitSIUnit,
} from './ifc-creator-cost.js';
import { emitElementQuantity, emitPropertySet, type DefinitionContext } from './ifc-creator-definitions.js';
import { createTerrainWriter, type TerrainContext, type TerrainWriter } from './ifc-creator-terrain.js';
import { emitRelFillsElement, emitSpatialRelationships, spaceIdsOf } from './ifc-creator-relationships.js';
import { emitStyledItems } from './ifc-creator-styles.js';
import { buildStepHeader } from './ifc-creator-header.js';
import {
  type ElementEmitterContext, type GeometryContext,
  emitArbitraryProfile, emitCShapeProfile,
  emitCircleHollowProfile, emitCircleProfile, emitDirection,
  emitExtrudedAreaSolid, emitIShapeProfile, emitLShapeProfile, emitLocalPlacement,
  emitProductDefinitionShape, emitProfileDef, emitRectangleHollowProfile,
  emitRectangleProfile, emitShapeRepresentation, emitTShapeProfile, emitUShapeProfile,
} from './ifc-creator-geometry.js';
import {
  assignElementMaterial, emitMaterialAssociations, emitPreamble, type MaterialContext,
} from './ifc-creator-preamble.js';
import {
  emitBeam, emitColumn, emitGableRoof, emitRoof, emitSlab, emitStair, emitWall,
} from './ifc-creator-structural.js';
import {
  emitDoor, emitRailing, emitRamp, emitWallDoor, emitWallWindow, emitWindow,
} from './ifc-creator-openings.js';
import {
  emitAxisElement, emitBuildingElementProxy, emitCurtainWall, emitFooting,
  emitFurnishingElement, emitGenericElement, emitMember, emitPile, emitPlate, emitSpace,
} from './ifc-creator-elements.js';
import {
  type CircularColumnParams, type HollowCircularColumnParams, type IShapeBeamParams,
  type LShapeMemberParams, type RectangleHollowBeamParams, type TShapeMemberParams,
  type UShapeMemberParams, emitCircularColumn, emitHollowCircularColumn, emitIShapeBeam,
  emitLShapeMember, emitRectangleHollowBeam, emitTShapeMember, emitUShapeMember,
} from './ifc-creator-profiles.js';
import { generateIfcGuid, isValidIfcGuid } from '@ifc-lite/encoding';
import { fileSchemaIdentifier } from '@ifc-lite/data';

// ============================================================================
// IfcCreator
// ============================================================================

/**
 * PLACEMENT CONTRACT
 *
 * Every `addIfcXxx(storeyId, …)` / `addElement(storeyId, …)` method takes the
 * storey as its first argument and emits an `IfcRelContainedInSpatialStructure`
 * putting the product in that storey. The product's `IfcLocalPlacement` is
 * therefore chained to the STOREY's placement, never to the world: the
 * placement hierarchy has to agree with the containment hierarchy, or moving a
 * storey leaves its own contents behind.
 *
 * Consequence for callers: **coordinates passed to these methods are
 * storey-relative.** `IfcBuildingStorey.Elevation` is applied exactly once, by
 * the storey's own placement (`[0, 0, Elevation]`, the only placement in this
 * class that is chained to the world). A wall whose floor sits on a storey at
 * `Elevation: 3` is created with `Z = 0`, not `Z = 3`.
 *
 * Before 2.0.0 only `addIfcWall`, `addIfcSlab`, `addIfcColumn`, `addIfcBeam`,
 * `addIfcStair`, `addIfcRoof` and `addIfcGableRoof` behaved this way; the other
 * 21 constructors chained to the world, so a caller mixing them on a storey
 * with a non-zero elevation got two different datums in one model.
 */
export class IfcCreator {
  private nextId = 1;
  private lines: string[] = [];
  private entities: CreatedEntity[] = [];
  private schema: 'IFC2X3' | 'IFC4' | 'IFC4X3';

  /** Track generated GlobalIds to guarantee uniqueness per IfcCreator instance */
  private usedGlobalIds = new Set<string>();

  // Shared entity IDs (created in constructor)
  private projectId = 0;
  private siteId = 0;
  private buildingId = 0;
  private buildingPlacementId = 0; // IFC2X3: the building's own placement; otherwise the world placement
  private ownerHistoryId = 0;
  private contextId = 0;
  private subContextBody = 0;
  private subContextAxis = 0;
  private dirZ = 0;
  private worldPlacementId = 0;

  // Products contained directly in the site rather than a storey: terrain and
  // survey annotations have no storey, and inventing one would put them on a
  // datum the source never declared.
  private siteElements: number[] = [];
  /** Products aggregated by the project itself — `IfcAlignment` (§11 of the LandXML mapping). */
  private projectElements: number[] = [];
  private georeferenced = false;
  /** The length `IfcNamedUnit` `IfcProjectedCRS.MapUnit` points at. */
  private lengthUnitId = 0;

  // Guard against repeated toIfc() calls (relationships are not idempotent)
  private finalized = false;

  // Default surface style (applied to elements without custom color)
  private defaultStyleId = 0;

  // Per-element style tracking (deferred to finalization)
  private elementSolids: Map<number, number[]> = new Map();
  private elementColors: Map<number, { name: string; rgb: [number, number, number] }> = new Map();

  // Material tracking (deferred IfcRelAssociatesMaterial at finalization)
  private materialCache: Map<string, number> = new Map();       // name → IfcMaterial id
  private elementMaterials: Map<number, number> = new Map();     // elementId → materialRefId

  // Tracking for spatial aggregation
  private storeyIds: number[] = [];
  private storeyElements: Map<number, number[]> = new Map();
  /** Storey expressId → its IfcLocalPlacement id (at [0,0,elevation]) */
  private storeyPlacements: Map<number, number> = new Map();
  /** Element expressId → containing storey expressId */
  private elementStoreys: Map<number, number> = new Map();
  /** Wall expressId → wall local placement */
  private wallPlacements: Map<number, number> = new Map();
  /** Wall expressId → wall thickness */
  private wallThicknesses: Map<number, number> = new Map();

  private projectParams: ProjectParams;

  /** Fixed creation instant (epoch ms) for header/owner-history; null = wall clock. */
  private readonly fixedTimestampMs: number | null;
  /** Deterministic GlobalId source; null = platform CSPRNG. */
  private readonly guidSource: (() => string) | null;

  constructor(params: ProjectParams = {}) {
    this.projectParams = params;
    this.schema = params.Schema ?? 'IFC4';
    this.fixedTimestampMs = params.Timestamp === undefined
      ? null
      : typeof params.Timestamp === 'number' ? params.Timestamp : params.Timestamp.getTime();
    // Finite is not enough: epoch-ms past ±8.64e15 is outside the Date range,
    // so it survives `Number.isFinite` and only blows up later in
    // `toISOString()` while writing the header. Reject it here, where the
    // message can still name the offending parameter.
    if (this.fixedTimestampMs !== null
      && (!Number.isFinite(this.fixedTimestampMs) || Number.isNaN(new Date(this.fixedTimestampMs).getTime()))) {
      throw new Error('IfcCreator: Timestamp must be a finite epoch-milliseconds number within the Date range, or a valid Date');
    }
    this.guidSource = params.GuidSource ?? null;
    this.buildPreamble(params);
  }

  /** The creation instant used everywhere: the fixed Timestamp when provided, else the wall clock. */
  private nowMs(): number {
    return this.fixedTimestampMs ?? Date.now();
  }

  /** Generate a spec-valid 22-character IFC GlobalId (canonical encoder from @ifc-lite/encoding). */
  private newGlobalId(): string {
    const generate = this.guidSource ?? generateIfcGuid;
    // Bounded retry: with the default CSPRNG a collision is astronomically
    // unlikely; with a user GuidSource the bound turns a repeating source into
    // a clear error instead of an infinite loop.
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

  // ============================================================================
  // Public API — Spatial Structure
  // ============================================================================

  /** Add a building storey. Returns the storey expressId for use with element creation. */
  addIfcBuildingStorey(params: StoreyParams): number {
    const id = this.id();
    const globalId = this.newGlobalId();
    const name = params.Name ?? 'Storey';
    const desc = params.Description ? `'${esc(params.Description)}'` : '$';
    const elevation = num(params.Elevation);

    // Create a placement at [0, 0, elevation] so child elements are offset to the correct height
    const storeyPlacementId = this.addLocalPlacement(this.buildingPlacementId, {
      Location: [0, 0, params.Elevation],
    });

    this.line(id, 'IFCBUILDINGSTOREY',
      `'${globalId}',#${this.ownerHistoryId},'${esc(name)}',${desc},$,#${storeyPlacementId},$,$,.ELEMENT.,${elevation}`);

    this.storeyIds.push(id);
    this.storeyElements.set(id, []);
    this.storeyPlacements.set(id, storeyPlacementId);
    this.entities.push({ expressId: id, type: 'IfcBuildingStorey', Name: name });
    return id;
  }

  /**
   * The `IfcLocalPlacement` every product of this storey chains to.
   *
   * Throws on an unknown storey rather than falling back to the world
   * placement: the fallback silently produced a product on a different datum
   * from its siblings, which is the exact failure this parent is here to make
   * impossible. `trackElement` rejects the same id a few lines later anyway,
   * so failing here only means the half-built placement entities are never
   * emitted.
   */
  private getStoreyPlacement(storeyId: number): number {
    const placementId = this.storeyPlacements.get(storeyId);
    if (placementId === undefined) {
      throw new Error(`Unknown storeyId #${storeyId} — call addIfcBuildingStorey() first`);
    }
    return placementId;
  }

  // --- Building Elements ---
  addIfcWall(storeyId: number, params: WallParams): number { return emitWall(this.elementContext(), storeyId, params); }
  addIfcSlab(storeyId: number, params: SlabParams): number { return emitSlab(this.elementContext(), storeyId, params); }
  addIfcColumn(storeyId: number, params: ColumnParams): number {
    assertPositiveFinite({ Width: params.Width, Depth: params.Depth, Height: params.Height }, 'addIfcColumn');
    return emitColumn(this.elementContext(), storeyId, params);
  }
  /** Adversarial-fixture seam: build a column without dimension validation (see world-gym `degenerate-geometry`). */
  addIfcColumnUnvalidated(storeyId: number, params: ColumnParams): number { return emitColumn(this.elementContext(), storeyId, params); }
  addIfcBeam(storeyId: number, params: BeamParams): number { return emitBeam(this.elementContext(), storeyId, params); }
  addIfcStair(storeyId: number, params: StairParams): number { return emitStair(this.elementContext(), storeyId, params); }
  addIfcRoof(storeyId: number, params: RoofParams): number { return emitRoof(this.elementContext(), storeyId, params); }
  addIfcGableRoof(storeyId: number, params: GableRoofParams): number { return emitGableRoof(this.elementContext(), storeyId, params); }

  // --- Openings, Doors, Windows, Ramps & Railings ---
  addIfcWallDoor(wallId: number, params: WallDoorParams): number { return emitWallDoor(this.elementContext(), wallId, params); }
  addIfcWallWindow(wallId: number, params: WallWindowParams): number { return emitWallWindow(this.elementContext(), wallId, params); }
  addIfcDoor(storeyId: number, params: DoorParams): number { return emitDoor(this.elementContext(), storeyId, params); }
  addIfcWindow(storeyId: number, params: WindowParams): number { return emitWindow(this.elementContext(), storeyId, params); }
  addIfcRamp(storeyId: number, params: RampParams): number { return emitRamp(this.elementContext(), storeyId, params); }
  addIfcRailing(storeyId: number, params: RailingParams): number { return emitRailing(this.elementContext(), storeyId, params); }

  // --- Secondary Elements ---
  addIfcPlate(storeyId: number, params: PlateParams): number { return emitPlate(this.elementContext(), storeyId, params); }
  addIfcMember(storeyId: number, params: MemberParams): number { return emitMember(this.elementContext(), storeyId, params); }
  addIfcFooting(storeyId: number, params: FootingParams): number { return emitFooting(this.elementContext(), storeyId, params); }
  addIfcPile(storeyId: number, params: PileParams): number { return emitPile(this.elementContext(), storeyId, params); }
  addIfcSpace(storeyId: number, params: SpaceParams): number { return emitSpace(this.elementContext(), storeyId, params); }
  addIfcCurtainWall(storeyId: number, params: CurtainWallParams): number { return emitCurtainWall(this.elementContext(), storeyId, params); }
  addIfcFurnishingElement(storeyId: number, params: FurnishingParams): number { return emitFurnishingElement(this.elementContext(), storeyId, params); }
  addIfcBuildingElementProxy(storeyId: number, params: ProxyParams): number { return emitBuildingElementProxy(this.elementContext(), storeyId, params); }

  // ============================================================================
  // Public API — Advanced Geometry (Circle, I-Shape, L-Shape, T-Shape, U-Shape, C-Shape profiles)
  // ============================================================================

  // --- Profiled Structural Elements ---
  addIfcCircularColumn(storeyId: number, params: CircularColumnParams): number { return emitCircularColumn(this.elementContext(), storeyId, params); }
  addIfcIShapeBeam(storeyId: number, params: IShapeBeamParams): number { return emitIShapeBeam(this.elementContext(), storeyId, params); }
  addIfcLShapeMember(storeyId: number, params: LShapeMemberParams): number { return emitLShapeMember(this.elementContext(), storeyId, params); }
  addIfcTShapeMember(storeyId: number, params: TShapeMemberParams): number { return emitTShapeMember(this.elementContext(), storeyId, params); }
  addIfcUShapeMember(storeyId: number, params: UShapeMemberParams): number { return emitUShapeMember(this.elementContext(), storeyId, params); }
  addIfcHollowCircularColumn(storeyId: number, params: HollowCircularColumnParams): number { return emitHollowCircularColumn(this.elementContext(), storeyId, params); }
  addIfcRectangleHollowBeam(storeyId: number, params: RectangleHollowBeamParams): number { return emitRectangleHollowBeam(this.elementContext(), storeyId, params); }

  // ============================================================================
  // Public API — Terrain & survey (IFC4X3, LandXML→IFC mapping)
  // ============================================================================

  /**
   * The terrain/survey authoring surface: TIN surfaces, survey points, their
   * property sets and the file's georeferencing.
   *
   * One accessor rather than four methods: each needs the same creator
   * internals and nothing else. `ifc-creator-terrain.ts` documents each call.
   */
  terrain(): TerrainWriter {
    return createTerrainWriter(this.terrainContext(), {
      trackSiteProduct: (expressId, type, name) => {
        this.siteElements.push(expressId);
        this.entities.push({ expressId, type, Name: name });
      },
      lengthUnitRef: () => `#${this.lengthUnitId}`,
      siteId: () => this.siteId,
      trackProjectProduct: (expressId, type, name) => {
        this.projectElements.push(expressId);
        this.entities.push({ expressId, type, Name: name });
      },
      claimGeoreferencing: () => {
        if (this.georeferenced) {
          throw new Error('setGeoreferencing: already called — a file has at most one IfcMapConversion for its model context');
        }
        this.georeferenced = true;
      },
    });
  }

  /** The creator hooks `ifc-creator-terrain.ts`'s emitters need. */
  private terrainContext(): TerrainContext {
    return {
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      ownerRef: `#${this.ownerHistoryId}`,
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
  }

  // ============================================================================
  // Public API — Properties & Quantities
  // ============================================================================

  /** Attach a property set to an element */
  addIfcPropertySet(elementId: number, pset: PropertySetDef): number {
    return emitPropertySet(elementId, pset, this.definitionContext());
  }

  /** Attach element quantities to an element */
  addIfcElementQuantity(elementId: number, qset: QuantitySetDef): number {
    return emitElementQuantity(elementId, qset, this.definitionContext());
  }

  /** The creator hooks `ifc-creator-definitions.ts`'s emitters need. */
  private definitionContext(): DefinitionContext {
    return { emit: this.emitEntity, newGlobalId: () => this.newGlobalId(),
      ownerRef: `#${this.ownerHistoryId}`, ifc4Only: (v: string) => this.ifc4Only(v) };
  }

  // ============================================================================
  // Public API — Styling
  // ============================================================================

  /**
   * Assign a named colour to an element. Call before toIfc().
   * Elements without a custom colour get the default grey.
   *
   * @param elementId The expressId returned by addWall/addSlab/…
   * @param name      Material name shown in IFC viewers (e.g. 'Concrete')
   * @param rgb       [r, g, b] each 0‒1
   */
  setColor(elementId: number, name: string, rgb: [number, number, number]): void {
    this.elementColors.set(elementId, { name, rgb });
  }

  // ============================================================================
  // Public API — Materials
  // ============================================================================

  addIfcMaterial(elementId: number, def: MaterialDef): void {
    assignElementMaterial(elementId, def, this.materialContext());
  }

  private materialContext(): MaterialContext {
    return {
      emit: this.emitEntity,
      ifc4Only: (v: string) => this.ifc4Only(v),
      materialCache: this.materialCache,
      elementMaterials: this.elementMaterials,
    };
  }

  // ============================================================================
  // Public API — Scheduling / 4D  (IfcWorkSchedule, IfcTask, IfcRelSequence, IfcWorkCalendar)
  // ============================================================================

  /**
   * Create an IfcWorkSchedule. Returns its expressId for assigning tasks
   * via `assignTasksToWorkSchedule(scheduleId, taskIds)`.
   */
  addIfcWorkSchedule(params: WorkScheduleParams): number {
    return this.buildWorkControl('IFCWORKSCHEDULE', params);
  }

  /**
   * Create an IfcWorkPlan — a container that groups multiple IfcWorkSchedules.
   * Attach schedules to the plan with `assignSchedulesToWorkPlan(planId, scheduleIds)`.
   */
  addIfcWorkPlan(params: WorkPlanParams): number {
    return this.buildWorkControl('IFCWORKPLAN', params);
  }

  /**
   * Create an IfcWorkCalendar — the working / non-working time calendar an
   * IfcTask or IfcWorkSchedule can be assigned to. `WorkingTimes` /
   * `ExceptionTimes` entries become nested IfcWorkTime entities (with their
   * IfcRecurrencePattern / IfcTimePeriod when the entry carries a
   * recurrence), the same way `addIfcTask` emits its IfcTaskTime. Assign it
   * with `assignCalendarToTasks`. Returns the calendar expressId.
   */
  addIfcWorkCalendar(params: WorkCalendarParams): number {
    if (this.schema === 'IFC2X3') {
      throw new Error('addIfcWorkCalendar is not supported for IFC2X3');
    }
    const id = emitWorkCalendar(params, this.newGlobalId(), `#${this.ownerHistoryId}`, this.emitEntity);
    this.entities.push({ expressId: id, type: 'IfcWorkCalendar', Name: params.Name });
    return id;
  }

  /**
   * Allocate an express id, write its STEP line, and hand the id back — the
   * one hook `ifc-creator-scheduling.ts`'s emitters need from the creator.
   * An arrow property so it can be passed by reference without binding.
   */
  private emitEntity = (type: string, attrs: string): number => {
    const entityId = this.id();
    this.line(entityId, type, attrs);
    return entityId;
  };

  private schedulingContext(): SchedulingContext {
    return {
      schema: this.schema,
      ownerRef: `#${this.ownerHistoryId}`,
      allocId: () => this.id(),
      line: (id: number, type: string, attrs: string) => this.line(id, type, attrs),
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      ifc4Only: (v: string) => this.ifc4Only(v),
    };
  }

  addIfcTask(params: TaskParams): number {
    const id = emitTask(params, this.schedulingContext());
    this.entities.push({ expressId: id, type: 'IfcTask', Name: params.Name });
    return id;
  }

  addIfcRelSequence(predecessorTaskId: number, successorTaskId: number, params: SequenceParams = {}): number {
    return emitRelSequence(predecessorTaskId, successorTaskId, params, this.schedulingContext());
  }

  addIfcRelAssignsToControl(relatingControlId: number, relatedObjectIds: number[]): number {
    return emitRelAssignsToControl(relatingControlId, relatedObjectIds, this.schedulingContext());
  }

  assignTasksToWorkSchedule(scheduleId: number, taskIds: number[]): number {
    return this.addIfcRelAssignsToControl(scheduleId, taskIds);
  }

  assignSchedulesToWorkPlan(planId: number, scheduleIds: number[]): number {
    return this.addIfcRelAssignsToControl(planId, scheduleIds);
  }

  assignCalendarToTasks(calendarId: number, taskIds: number[]): number {
    return this.addIfcRelAssignsToControl(calendarId, taskIds);
  }

  addIfcRelAssignsToProcess(relatingProcessId: number, relatedObjectIds: number[]): number {
    return emitRelAssignsToProcess(relatingProcessId, relatedObjectIds, this.schedulingContext());
  }

  assignProductsToTask(taskId: number, productIds: number[]): number {
    return this.addIfcRelAssignsToProcess(taskId, productIds);
  }

  addIfcRelNests(relatingObjectId: number, relatedObjectIds: number[]): number {
    return emitRelNests(relatingObjectId, relatedObjectIds, this.schedulingContext());
  }

  nestTasks(parentTaskId: number, childTaskIds: number[]): number {
    return this.addIfcRelNests(parentTaskId, childTaskIds);
  }

  // Public API — Cost / 5D. Every method delegates to `ifc-creator-cost.ts` and refuses
  // IFC2X3 by name (its cost entity layout differs, so IFC4 records would parse and mislead).
  /** Create an IfcCostSchedule (IFC4 / IFC4X3 only). Returns its expressId. */
  addIfcCostSchedule(params: CostScheduleParams): number {
    assertCostSchema(this.schema, 'addIfcCostSchedule');
    const id = emitCostSchedule(params, this.newGlobalId(), `#${this.ownerHistoryId}`, this.emitEntity);
    this.entities.push({ expressId: id, type: 'IfcCostSchedule', Name: params.Name });
    return id;
  }

  /** Create an IfcCostItem (IFC4 / IFC4X3 only). Returns its expressId. */
  addIfcCostItem(params: CostItemParams): number {
    assertCostSchema(this.schema, 'addIfcCostItem');
    const id = emitCostItem(params, this.newGlobalId(), `#${this.ownerHistoryId}`, this.emitEntity);
    this.entities.push({ expressId: id, type: 'IfcCostItem', Name: params.Name });
    return id;
  }

  /** Create an IfcCostValue (IFC4 / IFC4X3 only). Returns its expressId. */
  addIfcCostValue(params: CostValueParams): number {
    assertCostSchema(this.schema, 'addIfcCostValue');
    const id = emitCostValue(params, this.schema, this.emitEntity);
    this.entities.push({ expressId: id, type: 'IfcCostValue', Name: params.Name });
    return id;
  }

  /** Create an IfcMonetaryUnit for `currency`. No default — omit it to leave the currency unstated. */
  addIfcMonetaryUnit(currency: string): number {
    assertCostSchema(this.schema, 'addIfcMonetaryUnit');
    return emitMonetaryUnit(currency, this.emitEntity);
  }

  /** Create an IfcSIUnit, for use as an IfcMeasureWithUnit or quantity unit. */
  addIfcSIUnit(params: SIUnitParams): number {
    assertCostSchema(this.schema, 'addIfcSIUnit');
    return emitSIUnit(params, this.emitEntity);
  }

  /** Create an IfcMeasureWithUnit — what a UnitBasis or entity-valued AppliedValue points at. */
  addIfcMeasureWithUnit(value: CostTypedValue, unitId: number): number {
    assertCostSchema(this.schema, 'addIfcMeasureWithUnit');
    return emitMeasureWithUnit(value, unitId, this.schema, this.emitEntity);
  }

  /** Create a standalone IfcPhysicalSimpleQuantity for IfcCostItem.CostQuantities. */
  addIfcPhysicalQuantity(params: CostQuantityParams): number {
    assertCostSchema(this.schema, 'addIfcPhysicalQuantity');
    return emitPhysicalQuantity(params, this.schema, this.emitEntity);
  }

  /** Emit an IfcRelAssignsToProduct — see {@link emitRelAssignsToProduct} for the direction rule. */
  addIfcRelAssignsToProduct(relatingProductId: number, relatedObjectIds: number[]): number {
    return emitRelAssignsToProduct(relatingProductId, relatedObjectIds,
      () => this.newGlobalId(), `#${this.ownerHistoryId}`, this.emitEntity);
  }

  // Ergonomic aliases over the canonical relationships: cost items under a
  // schedule, cost items pricing a product, tasks bound to a cost item (an
  // IfcCostItem is an IfcControl), and the cost breakdown hierarchy.
  assignCostItemsToSchedule(scheduleId: number, costItemIds: number[]): number {
    return this.addIfcRelAssignsToControl(scheduleId, costItemIds);
  }

  assignCostItemsToProduct(productId: number, costItemIds: number[]): number {
    return this.addIfcRelAssignsToProduct(productId, costItemIds);
  }

  assignTasksToCostItem(costItemId: number, taskIds: number[]): number {
    return this.addIfcRelAssignsToControl(costItemId, taskIds);
  }

  nestCostItems(parentCostItemId: number, childCostItemIds: number[]): number {
    return this.addIfcRelNests(parentCostItemId, childCostItemIds);
  }

  /**
   * Internal — emit an IfcWorkSchedule or IfcWorkPlan (identical attribute
   * layout). Separate helpers are exposed publicly for ergonomics.
   */
  private buildWorkControl(
    entity: 'IFCWORKSCHEDULE' | 'IFCWORKPLAN',
    params: WorkScheduleParams,
  ): number {
    if (this.schema === 'IFC2X3') throw ifc2x3Unsupported(entity === 'IFCWORKSCHEDULE' ? 'addIfcWorkSchedule' : 'addIfcWorkPlan', 'work controls (dates are IfcDateAndTime references there)');
    const id = this.id();
    const name = params.Name;
    this.line(id, entity, workControlAttrs(params, this.newGlobalId(), `#${this.ownerHistoryId}`, this.nowMs()));
    const kind = entity === 'IFCWORKSCHEDULE' ? 'IfcWorkSchedule' : 'IfcWorkPlan';
    this.entities.push({ expressId: id, type: kind, Name: name });
    return id;
  }

  // ============================================================================
  // Public API — Export
  // ============================================================================

  /** Generate the complete IFC STEP file. May only be called once. */
  toIfc(): CreateResult {
    if (this.finalized) throw new Error('toIfc() has already been called — creator is not reusable');
    this.finalized = true;

    this.finalizeStyles();
    this.finalizeMaterials();
    this.finalizeRelationships();

    const header = this.buildHeader();
    const data = this.lines.join('\n');
    const content = `${header}DATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;

    return {
      content,
      entities: [...this.entities],
      stats: {
        entityCount: this.lines.length,
        fileSize: new TextEncoder().encode(content).length,
      },
    };
  }

  private buildHeader(): string {
    return buildStepHeader(this.nowMs(), this.projectParams.Author ?? '', this.projectParams.Organization ?? '',
      fileSchemaIdentifier(this.schema), this.projectParams);
  }

  private buildPreamble(params: ProjectParams): void {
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

  private finalizeStyles(): void {
    emitStyledItems(this.elementSolids, this.elementColors, this.defaultStyleId, {
      emit: this.emitEntity,
      wrapStyles: this.schema === 'IFC2X3',
    });
  }

  private finalizeMaterials(): void {
    emitMaterialAssociations(this.elementMaterials, `#${this.ownerHistoryId}`, () => this.newGlobalId(), this.emitEntity);
  }

  // --- Low-Level Geometry & Profiles ---
  private geometryContext(): GeometryContext {
    return {
      emit: this.emitEntity,
      dirZ: this.dirZ,
      subContextBody: this.subContextBody,
      subContextAxis: this.subContextAxis,
      ifc4Only: (v: string) => this.ifc4Only(v),
      ifc2x3Only: (v: string) => this.ifc2x3Only(v),
    };
  }

  private elementContext(): ElementEmitterContext {
    return {
      ...this.geometryContext(),
      schema: this.schema,
      ownerRef: `#${this.ownerHistoryId}`,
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
      addRelFillsElement: (openingId: number, fillingId: number) => this.addIfcRelFillsElement(openingId, fillingId),
      pushEntity: (expressId, type, Name) => this.entities.push({ expressId, type, Name }),
    };
  }

  addLocalPlacement(relativeTo: number, placement: Placement3D): number { return emitLocalPlacement(this.emitEntity, relativeTo, placement); }
  addRectangleProfile(xDim: number, yDim: number, center?: Point2D): number { return emitRectangleProfile(this.emitEntity, xDim, yDim, center); }
  addCircleProfile(radius: number): number { return emitCircleProfile(this.emitEntity, radius); }
  addCircleHollowProfile(radius: number, wallThickness: number): number { return emitCircleHollowProfile(this.emitEntity, radius, wallThickness); }
  addIShapeProfile(overallWidth: number, overallDepth: number, webThickness: number, flangeThickness: number, filletRadius?: number): number {
    return emitIShapeProfile(this.geometryContext(), overallWidth, overallDepth, webThickness, flangeThickness, filletRadius);
  }
  addLShapeProfile(depth: number, width: number, thickness: number, filletRadius?: number): number {
    return emitLShapeProfile(this.geometryContext(), depth, width, thickness, filletRadius);
  }
  addTShapeProfile(flangeWidth: number, depth: number, webThickness: number, flangeThickness: number, filletRadius?: number): number {
    return emitTShapeProfile(this.geometryContext(), flangeWidth, depth, webThickness, flangeThickness, filletRadius);
  }
  addUShapeProfile(depth: number, flangeWidth: number, webThickness: number, flangeThickness: number, filletRadius?: number): number {
    return emitUShapeProfile(this.geometryContext(), depth, flangeWidth, webThickness, flangeThickness, filletRadius);
  }
  addCShapeProfile(depth: number, width: number, wallThickness: number, girth: number): number {
    return emitCShapeProfile(this.geometryContext(), depth, width, wallThickness, girth);
  }
  addRectangleHollowProfile(xDim: number, yDim: number, wallThickness: number, innerFilletRadius?: number, outerFilletRadius?: number): number {
    return emitRectangleHollowProfile(this.emitEntity, xDim, yDim, wallThickness, innerFilletRadius, outerFilletRadius);
  }
  addArbitraryProfile(points: Point2D[]): number { return emitArbitraryProfile(this.emitEntity, points); }
  addExtrudedAreaSolid(profileId: number, depth: number, extrusionDir?: number, positionId?: number): number {
    return emitExtrudedAreaSolid(this.geometryContext(), profileId, depth, extrusionDir, positionId);
  }
  addShapeRepresentation(repType: string, itemIds: number[]): number { return emitShapeRepresentation(this.geometryContext(), repType, itemIds); }
  addProductDefinitionShape(repIds: number[]): number { return emitProductDefinitionShape(this.emitEntity, repIds); }
  getWorldPlacementId(): number { return this.worldPlacementId; }
  addDirection3D(d: Point3D): number { return emitDirection(this.emitEntity, d); }
  createProfile(profile: ProfileDef): number { return emitProfileDef(this.geometryContext(), profile); }

  addElement(storeyId: number, params: GenericElementParams): number { return emitGenericElement(this.elementContext(), storeyId, params); }
  addAxisElement(storeyId: number, params: AxisElementParams): number { return emitAxisElement(this.elementContext(), storeyId, params); }

  // `serializePropertyValue` / `quantityValueField` moved to `ifc-creator-math.ts`.
  private ifc4Only(v: string): string { return this.schema === 'IFC2X3' ? '' : `,${v}`; } // trailing IFC4/4X3-only attribute
  private ifc2x3Only(v: string): string { return this.schema === 'IFC2X3' ? `,${v}` : ''; } // trailing IFC2X3-only attribute (dropped in IFC4)
  /** `,.TOKEN.` for the classification enum (see ./ifc-creator-predefined-type.ts), or '' where the schema has no such attribute. */
  private classified(entity: string, op: string, p: { PredefinedType?: string; ObjectType?: string }, fallback: string, attribute?: string): string {
    const t = classificationToken(this.schema, { entity, value: p.PredefinedType, fallback, objectType: p.ObjectType, op, attribute });
    return t === null ? '' : `,${t}`;
  }

  // ============================================================================
  // Internal — Relationship finalization
  // ============================================================================

  private finalizeRelationships(): void {
    emitSpatialRelationships({
      emit: this.emitEntity,
      newGlobalId: () => this.newGlobalId(),
      ownerRef: `#${this.ownerHistoryId}`,
      projectId: this.projectId,
      siteId: this.siteId,
      buildingId: this.buildingId,
      storeyIds: this.storeyIds,
      storeyElements: this.storeyElements, spaceIds: spaceIdsOf(this.entities),
      siteElements: this.siteElements,
      projectElements: this.projectElements,
    });
  }

  private addIfcRelFillsElement(openingId: number, fillingId: number): void {
    emitRelFillsElement(openingId, fillingId, {
      emit: this.emitEntity, newGlobalId: () => this.newGlobalId(), ownerRef: `#${this.ownerHistoryId}`,
    });
  }

  // ============================================================================
  // Internal — Utilities
  // ============================================================================

  private id(): number {
    return this.nextId++;
  }

  private line(id: number, type: string, args: string): void {
    this.lines.push(stepLine(id, type, args));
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
    if (!elements) {
      throw new Error(`Unknown storeyId #${storeyId} — call addIfcBuildingStorey() first`);
    }
    elements.push(elementId);
    this.elementStoreys.set(elementId, storeyId);
  }
}
