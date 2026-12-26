/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IfcCreator — build valid IFC2X3 / IFC4 / IFC4X3 STEP files from scratch.
 *
 * Placement contract: every `addIfcXxx(storeyId, …)` / `addElement(storeyId, …)`
 * chains its `IfcLocalPlacement` to the storey's placement, so coordinates are
 * storey-relative and `IfcBuildingStorey.Elevation` is applied once.
 */

import type {
  Point3D, Point2D, Placement3D, ProfileDef, GenericElementParams, AxisElementParams,
  WallParams, SlabParams, ColumnParams, BeamParams, StairParams, RoofParams, GableRoofParams,
  WallDoorParams, WallWindowParams, DoorParams, WindowParams, RampParams, RailingParams,
  PlateParams, MemberParams, FootingParams, PileParams, SpaceParams, CurtainWallParams,
  FurnishingParams, ProxyParams, ProjectParams, StoreyParams, PropertySetDef, QuantitySetDef,
  MaterialDef, WorkScheduleParams, WorkPlanParams, TaskParams, SequenceParams,
  WorkCalendarParams, CreateResult,
} from './types.js';
import type {
  CostItemParams, CostQuantityParams, CostScheduleParams, CostTypedValue,
  CostValueParams, SIUnitParams,
} from './types-cost.js';
import { assertPositiveFinite } from './ifc-creator-math.js';
import {
  emitWorkCalendar, emitTask, emitRelSequence, emitRelAssignsToControl,
  emitRelAssignsToProcess, emitRelNests,
} from './ifc-creator-scheduling.js';
import {
  assertCostSchema, emitCostItem, emitCostSchedule, emitCostValue,
  emitMeasureWithUnit, emitMonetaryUnit, emitPhysicalQuantity,
  emitRelAssignsToProduct, emitSIUnit,
} from './ifc-creator-cost.js';
import { emitElementQuantity, emitPropertySet } from './ifc-creator-definitions.js';
import type { TerrainWriter } from './ifc-creator-terrain.js';
import type { GeotechnicalWriter } from './ifc-creator-geotechnical.js';
import {
  emitArbitraryProfile, emitCShapeProfile, emitCircleHollowProfile, emitCircleProfile,
  emitDirection, emitExtrudedAreaSolid, emitIShapeProfile, emitLShapeProfile,
  emitLocalPlacement, emitProductDefinitionShape, emitProfileDef, emitRectangleHollowProfile,
  emitRectangleProfile, emitShapeRepresentation, emitTShapeProfile, emitUShapeProfile,
} from './ifc-creator-geometry.js';
import { assignElementMaterial } from './ifc-creator-preamble.js';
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
import { IfcCreatorState } from './ifc-creator-state.js';

const CREATOR_STATE = Symbol('ifcCreatorState');

function stateOf(creator: object): IfcCreatorState {
  const getter: unknown = Reflect.get(creator, CREATOR_STATE);
  if (typeof getter !== 'function') {
    throw new TypeError('IfcCreator method called on an incompatible receiver');
  }
  const state: unknown = Reflect.apply(getter, undefined, []);
  if (!(state instanceof IfcCreatorState)) {
    throw new TypeError('IfcCreator method called on an incompatible receiver');
  }
  return state;
}

export class IfcCreator {
  constructor(params: ProjectParams = {}) {
    const state = new IfcCreatorState(params);
    Object.defineProperty(this, CREATOR_STATE, {
      value: () => state,
      writable: true,
      configurable: true,
    });
  }

  // --- Spatial Structure ---
  addIfcBuildingStorey(params: StoreyParams): number {
    return stateOf(this).addStorey(params, (relTo, loc) => this.addLocalPlacement(relTo, { Location: loc }));
  }

  // --- Building Elements ---
  addIfcWall(storeyId: number, params: WallParams): number { return emitWall(stateOf(this).elementContext(), storeyId, params); }
  addIfcSlab(storeyId: number, params: SlabParams): number { return emitSlab(stateOf(this).elementContext(), storeyId, params); }
  addIfcColumn(storeyId: number, params: ColumnParams): number {
    assertPositiveFinite({ Width: params.Width, Depth: params.Depth, Height: params.Height }, 'addIfcColumn');
    return emitColumn(stateOf(this).elementContext(), storeyId, params);
  }
  /** Adversarial-fixture seam: build a column without dimension validation (see world-gym `degenerate-geometry`). */
  addIfcColumnUnvalidated(storeyId: number, params: ColumnParams): number { return emitColumn(stateOf(this).elementContext(), storeyId, params); }
  addIfcBeam(storeyId: number, params: BeamParams): number { return emitBeam(stateOf(this).elementContext(), storeyId, params); }
  addIfcStair(storeyId: number, params: StairParams): number { return emitStair(stateOf(this).elementContext(), storeyId, params); }
  addIfcRoof(storeyId: number, params: RoofParams): number { return emitRoof(stateOf(this).elementContext(), storeyId, params); }
  addIfcGableRoof(storeyId: number, params: GableRoofParams): number { return emitGableRoof(stateOf(this).elementContext(), storeyId, params); }
  addIfcWallDoor(wallId: number, params: WallDoorParams): number { return emitWallDoor(stateOf(this).elementContext(), wallId, params); }
  addIfcWallWindow(wallId: number, params: WallWindowParams): number { return emitWallWindow(stateOf(this).elementContext(), wallId, params); }
  addIfcDoor(storeyId: number, params: DoorParams): number { return emitDoor(stateOf(this).elementContext(), storeyId, params); }
  addIfcWindow(storeyId: number, params: WindowParams): number { return emitWindow(stateOf(this).elementContext(), storeyId, params); }
  addIfcRamp(storeyId: number, params: RampParams): number { return emitRamp(stateOf(this).elementContext(), storeyId, params); }
  addIfcRailing(storeyId: number, params: RailingParams): number { return emitRailing(stateOf(this).elementContext(), storeyId, params); }
  addIfcPlate(storeyId: number, params: PlateParams): number { return emitPlate(stateOf(this).elementContext(), storeyId, params); }
  addIfcMember(storeyId: number, params: MemberParams): number { return emitMember(stateOf(this).elementContext(), storeyId, params); }
  addIfcFooting(storeyId: number, params: FootingParams): number { return emitFooting(stateOf(this).elementContext(), storeyId, params); }
  addIfcPile(storeyId: number, params: PileParams): number { return emitPile(stateOf(this).elementContext(), storeyId, params); }
  addIfcSpace(storeyId: number, params: SpaceParams): number { return emitSpace(stateOf(this).elementContext(), storeyId, params); }
  addIfcCurtainWall(storeyId: number, params: CurtainWallParams): number { return emitCurtainWall(stateOf(this).elementContext(), storeyId, params); }
  addIfcFurnishingElement(storeyId: number, params: FurnishingParams): number { return emitFurnishingElement(stateOf(this).elementContext(), storeyId, params); }
  addIfcBuildingElementProxy(storeyId: number, params: ProxyParams): number { return emitBuildingElementProxy(stateOf(this).elementContext(), storeyId, params); }

  // --- Profiled Structural Elements ---
  addIfcCircularColumn(storeyId: number, params: CircularColumnParams): number { return emitCircularColumn(stateOf(this).elementContext(), storeyId, params); }
  addIfcIShapeBeam(storeyId: number, params: IShapeBeamParams): number { return emitIShapeBeam(stateOf(this).elementContext(), storeyId, params); }
  addIfcLShapeMember(storeyId: number, params: LShapeMemberParams): number { return emitLShapeMember(stateOf(this).elementContext(), storeyId, params); }
  addIfcTShapeMember(storeyId: number, params: TShapeMemberParams): number { return emitTShapeMember(stateOf(this).elementContext(), storeyId, params); }
  addIfcUShapeMember(storeyId: number, params: UShapeMemberParams): number { return emitUShapeMember(stateOf(this).elementContext(), storeyId, params); }
  addIfcHollowCircularColumn(storeyId: number, params: HollowCircularColumnParams): number { return emitHollowCircularColumn(stateOf(this).elementContext(), storeyId, params); }
  addIfcRectangleHollowBeam(storeyId: number, params: RectangleHollowBeamParams): number { return emitRectangleHollowBeam(stateOf(this).elementContext(), storeyId, params); }

  // --- Terrain & Survey (IFC4X3) ---
  terrain(): TerrainWriter { return stateOf(this).terrainWriter(); }
  geotechnical(): GeotechnicalWriter { return stateOf(this).geotechnicalWriter(); }

  // --- Properties, Styling & Materials ---
  addIfcPropertySet(elementId: number, pset: PropertySetDef): number { return emitPropertySet(elementId, pset, stateOf(this).definitionContext()); }
  addIfcElementQuantity(elementId: number, qset: QuantitySetDef): number { return emitElementQuantity(elementId, qset, stateOf(this).definitionContext()); }
  setColor(elementId: number, name: string, rgb: [number, number, number]): void { stateOf(this).elementColors.set(elementId, { name, rgb }); }
  addIfcMaterial(elementId: number, def: MaterialDef): void { assignElementMaterial(elementId, def, stateOf(this).materialContext()); }

  // --- Scheduling / 4D ---
  addIfcWorkSchedule(params: WorkScheduleParams): number { return stateOf(this).buildWorkControl('IFCWORKSCHEDULE', params); }
  addIfcWorkPlan(params: WorkPlanParams): number { return stateOf(this).buildWorkControl('IFCWORKPLAN', params); }
  addIfcWorkCalendar(params: WorkCalendarParams): number {
    if (stateOf(this).schema === 'IFC2X3') throw new Error('addIfcWorkCalendar is not supported for IFC2X3');
    const id = emitWorkCalendar(params, stateOf(this).newGlobalId(), stateOf(this).ownerRef, stateOf(this).emitEntity);
    stateOf(this).entities.push({ expressId: id, type: 'IfcWorkCalendar', Name: params.Name });
    return id;
  }
  addIfcTask(params: TaskParams): number {
    const id = emitTask(params, stateOf(this).schedulingContext());
    stateOf(this).entities.push({ expressId: id, type: 'IfcTask', Name: params.Name });
    return id;
  }
  addIfcRelSequence(predecessorTaskId: number, successorTaskId: number, params: SequenceParams = {}): number {
    return emitRelSequence(predecessorTaskId, successorTaskId, params, stateOf(this).schedulingContext());
  }
  addIfcRelAssignsToControl(relatingControlId: number, relatedObjectIds: number[]): number { return emitRelAssignsToControl(relatingControlId, relatedObjectIds, stateOf(this).schedulingContext()); }
  assignTasksToWorkSchedule(scheduleId: number, taskIds: number[]): number { return this.addIfcRelAssignsToControl(scheduleId, taskIds); }
  assignSchedulesToWorkPlan(planId: number, scheduleIds: number[]): number { return this.addIfcRelAssignsToControl(planId, scheduleIds); }
  assignCalendarToTasks(calendarId: number, taskIds: number[]): number { return this.addIfcRelAssignsToControl(calendarId, taskIds); }
  addIfcRelAssignsToProcess(relatingProcessId: number, relatedObjectIds: number[]): number { return emitRelAssignsToProcess(relatingProcessId, relatedObjectIds, stateOf(this).schedulingContext()); }
  assignProductsToTask(taskId: number, productIds: number[]): number { return this.addIfcRelAssignsToProcess(taskId, productIds); }
  addIfcRelNests(relatingObjectId: number, relatedObjectIds: number[]): number { return emitRelNests(relatingObjectId, relatedObjectIds, stateOf(this).schedulingContext()); }
  nestTasks(parentTaskId: number, childTaskIds: number[]): number { return this.addIfcRelNests(parentTaskId, childTaskIds); }

  // --- Cost / 5D ---
  addIfcCostSchedule(params: CostScheduleParams): number {
    assertCostSchema(stateOf(this).schema, 'addIfcCostSchedule');
    const id = emitCostSchedule(params, stateOf(this).newGlobalId(), stateOf(this).ownerRef, stateOf(this).emitEntity);
    stateOf(this).entities.push({ expressId: id, type: 'IfcCostSchedule', Name: params.Name });
    return id;
  }
  addIfcCostItem(params: CostItemParams): number {
    assertCostSchema(stateOf(this).schema, 'addIfcCostItem');
    const id = emitCostItem(params, stateOf(this).newGlobalId(), stateOf(this).ownerRef, stateOf(this).emitEntity);
    stateOf(this).entities.push({ expressId: id, type: 'IfcCostItem', Name: params.Name });
    return id;
  }
  addIfcCostValue(params: CostValueParams): number {
    assertCostSchema(stateOf(this).schema, 'addIfcCostValue');
    const id = emitCostValue(params, stateOf(this).schema, stateOf(this).emitEntity);
    stateOf(this).entities.push({ expressId: id, type: 'IfcCostValue', Name: params.Name });
    return id;
  }
  addIfcMonetaryUnit(currency: string): number { assertCostSchema(stateOf(this).schema, 'addIfcMonetaryUnit'); return emitMonetaryUnit(currency, stateOf(this).emitEntity); }
  addIfcSIUnit(params: SIUnitParams): number { assertCostSchema(stateOf(this).schema, 'addIfcSIUnit'); return emitSIUnit(params, stateOf(this).emitEntity); }
  addIfcMeasureWithUnit(value: CostTypedValue, unitId: number): number { assertCostSchema(stateOf(this).schema, 'addIfcMeasureWithUnit'); return emitMeasureWithUnit(value, unitId, stateOf(this).schema, stateOf(this).emitEntity); }
  addIfcPhysicalQuantity(params: CostQuantityParams): number { assertCostSchema(stateOf(this).schema, 'addIfcPhysicalQuantity'); return emitPhysicalQuantity(params, stateOf(this).schema, stateOf(this).emitEntity); }
  addIfcRelAssignsToProduct(relatingProductId: number, relatedObjectIds: number[]): number {
    return emitRelAssignsToProduct(relatingProductId, relatedObjectIds, () => stateOf(this).newGlobalId(), stateOf(this).ownerRef, stateOf(this).emitEntity);
  }
  assignCostItemsToSchedule(scheduleId: number, costItemIds: number[]): number { return this.addIfcRelAssignsToControl(scheduleId, costItemIds); }
  assignCostItemsToProduct(productId: number, costItemIds: number[]): number { return this.addIfcRelAssignsToProduct(productId, costItemIds); }
  assignTasksToCostItem(costItemId: number, taskIds: number[]): number { return this.addIfcRelAssignsToControl(costItemId, taskIds); }
  nestCostItems(parentCostItemId: number, childCostItemIds: number[]): number { return this.addIfcRelNests(parentCostItemId, childCostItemIds); }

  // --- Low-Level Geometry & Generic Elements ---
  addLocalPlacement(relativeTo: number, placement: Placement3D): number { return emitLocalPlacement(stateOf(this).emitEntity, relativeTo, placement); }
  addRectangleProfile(xDim: number, yDim: number, center?: Point2D): number { return emitRectangleProfile(stateOf(this).emitEntity, xDim, yDim, center); }
  addCircleProfile(radius: number): number { return emitCircleProfile(stateOf(this).emitEntity, radius); }
  addCircleHollowProfile(radius: number, wallThickness: number): number { return emitCircleHollowProfile(stateOf(this).emitEntity, radius, wallThickness); }
  addIShapeProfile(overallWidth: number, overallDepth: number, webThickness: number, flangeThickness: number, filletRadius?: number): number {
    return emitIShapeProfile(stateOf(this).geometryContext(), overallWidth, overallDepth, webThickness, flangeThickness, filletRadius);
  }
  addLShapeProfile(depth: number, width: number, thickness: number, filletRadius?: number): number {
    return emitLShapeProfile(stateOf(this).geometryContext(), depth, width, thickness, filletRadius);
  }
  addTShapeProfile(flangeWidth: number, depth: number, webThickness: number, flangeThickness: number, filletRadius?: number): number {
    return emitTShapeProfile(stateOf(this).geometryContext(), flangeWidth, depth, webThickness, flangeThickness, filletRadius);
  }
  addUShapeProfile(depth: number, flangeWidth: number, webThickness: number, flangeThickness: number, filletRadius?: number): number {
    return emitUShapeProfile(stateOf(this).geometryContext(), depth, flangeWidth, webThickness, flangeThickness, filletRadius);
  }
  addCShapeProfile(depth: number, width: number, wallThickness: number, girth: number): number {
    return emitCShapeProfile(stateOf(this).geometryContext(), depth, width, wallThickness, girth);
  }
  addRectangleHollowProfile(xDim: number, yDim: number, wallThickness: number, innerFilletRadius?: number, outerFilletRadius?: number): number {
    return emitRectangleHollowProfile(stateOf(this).emitEntity, xDim, yDim, wallThickness, innerFilletRadius, outerFilletRadius);
  }
  addArbitraryProfile(points: Point2D[]): number { return emitArbitraryProfile(stateOf(this).emitEntity, points); }
  addExtrudedAreaSolid(profileId: number, depth: number, extrusionDir?: number, positionId?: number): number {
    return emitExtrudedAreaSolid(stateOf(this).geometryContext(), profileId, depth, extrusionDir, positionId);
  }
  addShapeRepresentation(repType: string, itemIds: number[]): number { return emitShapeRepresentation(stateOf(this).geometryContext(), repType, itemIds); }
  addProductDefinitionShape(repIds: number[]): number { return emitProductDefinitionShape(stateOf(this).emitEntity, repIds); }
  getWorldPlacementId(): number { return stateOf(this).worldPlacementId; }
  addDirection3D(d: Point3D): number { return emitDirection(stateOf(this).emitEntity, d); }
  createProfile(profile: ProfileDef): number { return emitProfileDef(stateOf(this).geometryContext(), profile); }
  addElement(storeyId: number, params: GenericElementParams): number { return emitGenericElement(stateOf(this).elementContext(), storeyId, params); }
  addAxisElement(storeyId: number, params: AxisElementParams): number { return emitAxisElement(stateOf(this).elementContext(), storeyId, params); }

  // --- Export ---
  toIfc(): CreateResult { return stateOf(this).finalizeToIfc(); }
}
