/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Creation and surface-style re-exports from `@ifc-lite/create` for the
 * `@ifc-lite/sdk` root entry point.
 */

export { IfcCreator } from '@ifc-lite/create';

// Re-exported so a TypeScript consumer can name `bim.style.apply`'s return
// type without taking a direct dependency on @ifc-lite/create.
export type { ApplyStyleOptions, ApplyStyleResult, SurfaceStyleColor } from '@ifc-lite/create';

export type {
  // Geometry primitives
  Point3D,
  Point2D,
  Placement3D,
  RectangleProfile,
  ArbitraryProfile,
  CircleProfile,
  CircleHollowProfile,
  IShapeProfile,
  LShapeProfile,
  TShapeProfile,
  UShapeProfile,
  CShapeProfile,
  RectangleHollowProfile,
  ProfileDef,
  RectangularOpening,

  // Generic element creation (low-level API)
  GenericElementParams,
  AxisElementParams,

  // Element parameters — structural
  ElementAttributes,
  WallParams,
  SlabParams,
  ColumnParams,
  BeamParams,
  StairParams,
  RoofParams,
  GableRoofParams,
  WallDoorParams,
  WallWindowParams,
  PlateParams,
  MemberParams,
  FootingParams,
  PileParams,

  // Element parameters — architectural
  DoorParams,
  WindowParams,
  RampParams,
  RailingParams,
  SpaceParams,
  CurtainWallParams,
  FurnishingParams,
  ProxyParams,

  // Properties & quantities
  PropertySetDef,
  QuantitySetDef,
  PropertyDef,
  QuantityDef,
  PropertyType,
  QuantityKind,

  // Materials
  MaterialDef,
  MaterialLayerDef,

  // Spatial structure
  ProjectParams,
  SiteParams,
  BuildingParams,
  StoreyParams,

  // Scheduling / 4D — canonical IFC-prefixed names + legacy aliases
  IfcWorkScheduleParams,
  IfcWorkPlanParams,
  IfcTaskParams,
  IfcRelSequenceParams,
  IfcWorkScheduleType,
  IfcTaskPredefinedType,
  IfcTaskDurationType,
  IfcRelSequenceType,
  WorkScheduleParams,
  WorkPlanParams,
  TaskParams,
  SequenceParams,
  WorkScheduleType,
  TaskPredefinedType,
  TaskDurationType,
  SequenceType,

  // Results
  CreatedEntity,
  CreateResult,
} from '@ifc-lite/create';
