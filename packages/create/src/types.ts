/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Types for IFC creation from scratch.
 *
 * IfcCreator takes coordinates in project units (metres by default). Angles are in radians.
 * Uses IFC PascalCase names per AGENTS.md.
 */

import type { Placement3D, Point3D, ProfileDef } from './types-geometry.js';
import type { ElementAttributes } from './types-elements.js';

// ============================================================================
// Geometry primitives
// ============================================================================

// The shapes themselves live in `types-geometry.ts` — a sibling split for
// module size, re-exported here so `./types.js` stays the one import path.
export type {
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
} from './types-geometry.js';

// ============================================================================
// Building element parameters
// ============================================================================

// The shapes themselves live in `types-elements.ts` — a sibling split for
// module size, re-exported here so `./types.js` stays the one import path.
export type {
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
  DoorParams,
  WindowParams,
  RampParams,
  RailingParams,
  PlateParams,
  MemberParams,
  FootingParams,
  PileParams,
  SpaceParams,
  CurtainWallParams,
  FurnishingParams,
  ProxyParams,
} from './types-elements.js';

// ============================================================================
// Property / Quantity helpers
// ============================================================================

/** IFC property value types */
/**
 * A numeric measure type -- `IfcThermalTransmittanceMeasure`,
 * `IfcPositiveLengthMeasure`, `IfcCountMeasure`, `IfcPlaneAngleMeasure`, ...
 * Standard property sets declare their values in these (Pset_WallCommon's
 * ThermalTransmittance is an IfcThermalTransmittanceMeasure, not an IfcReal),
 * and an IDS check on the data type fails a value written as the wrong one.
 */
export type PropertyMeasureType = `Ifc${string}Measure`;

export type PropertyType =
  | 'IfcLabel' | 'IfcText' | 'IfcIdentifier' | 'IfcReal' | 'IfcInteger' | 'IfcBoolean' | 'IfcLogical'
  | PropertyMeasureType;

/** Single property definition */
export interface PropertyDef {
  Name: string;
  NominalValue: string | number | boolean;
  /**
   * Defaults to IfcLabel for strings, IfcInteger/IfcReal for numbers, IfcBoolean
   * for booleans. A numeric value may declare any measure type and is written as it.
   * Text under a numeric type is written as the number it states and blank text as
   * no value (`$`); any other text throws, and so does a fraction, as text
   * or as a number, under an integer type.
   */
  Type?: PropertyType;
}

/** Property set to attach to an element */
export interface PropertySetDef {
  Name: string;
  Properties: PropertyDef[];
}

/** Quantity types */
export type QuantityKind = 'IfcQuantityLength' | 'IfcQuantityArea' | 'IfcQuantityVolume' | 'IfcQuantityCount' | 'IfcQuantityWeight';

/** Single quantity definition */
export interface QuantityDef {
  Name: string;
  /**
   * A finite number. A physical quantity must be at least 0; only the
   * dimensionless IFC4X3 IfcQuantityNumber may be negative.
   * An IfcQuantityCount can have a fraction in IFC2X3 and IFC4; IFC4X3 allows
   * whole numbers only, so a fraction is refused there.
   */
  Value: number;
  Kind: QuantityKind;
}

/** Element quantity set to attach to an element */
export interface QuantitySetDef {
  Name: string;
  Quantities: QuantityDef[];
}

// ============================================================================
// Material definitions
// ============================================================================

/** A single layer within a material layer set */
export interface MaterialLayerDef {
  /** Material name for this layer */
  Name: string;
  /** Layer thickness in project length units */
  Thickness: number;
  /** Category (e.g. 'Structural', 'Insulation', 'Finish') */
  Category?: string;
  /** Whether the layer allows airflow */
  IsVentilated?: boolean;
}

/** Material definition — simple or layered */
export interface MaterialDef {
  /** Material or layer-set name */
  Name: string;
  /** Category (used for simple materials without layers) */
  Category?: string;
  /** If provided, creates IfcMaterialLayerSet; otherwise simple IfcMaterial */
  Layers?: MaterialLayerDef[];
}

// ============================================================================
// Spatial structure
// ============================================================================

/** Project-level options */
export interface ProjectParams {
  Name?: string;
  Description?: string;
  Schema?: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  /** Unit for coordinates and lengths. Use 'METRE' (default), 'MILLIMETRE' or 'FOOT'. */
  LengthUnit?: string;
  /**
   * Project currency (e.g. 'CHF'), written as an IfcMonetaryUnit in the
   * IfcUnitAssignment. THERE IS NO DEFAULT: leave it out and the file states no
   * currency, which is a different answer from a guessed one and is the answer
   * the cost read model gives back.
   */
  Currency?: string;
  Author?: string;
  Organization?: string;
  /**
   * STEP header `FILE_NAME.name`, e.g. `'tiny-house.ifc'`. Defaults to
   * `'created.ifc'`. At most 256 characters (ISO 10303-21 `STRING (256)`).
   */
  FileName?: string;
  /**
   * STEP header `FILE_DESCRIPTION.description`: one string, or several for
   * several list entries (e.g. a `ViewDefinition [...]` entry plus free text).
   * Defaults to `'Created by ifc-lite'`. Each entry at most 256 characters; an
   * empty array is rejected, because the attribute is `LIST [1:?]`.
   */
  FileDescription?: string | string[];
  /**
   * Fixed creation instant (epoch milliseconds or Date) used for the FILE_NAME
   * header timestamp, IfcOwnerHistory.CreationDate, and the default
   * work-schedule/work-plan CreationDate. Defaults to the wall clock; set it
   * (together with GuidSource) for byte-reproducible output.
   */
  Timestamp?: number | Date;
  /**
   * Deterministic GlobalId source: called once per generated GlobalId and must
   * return a valid 22-character IFC GUID - e.g. `() => generateIfcGuid(rng)`
   * with a seeded `RandomSource` from `@ifc-lite/encoding`. Defaults to the
   * platform CSPRNG. Values already used by this creator are retried, so the
   * source must not repeat indefinitely.
   */
  GuidSource?: () => string;
}

/** Site-level options */
export interface SiteParams {
  Name?: string;
  Description?: string;
}

/** Building-level options */
export interface BuildingParams {
  Name?: string;
  Description?: string;
}

/** Building storey (floor) options */
export interface StoreyParams {
  Name?: string;
  Description?: string;
  Elevation: number;
}

// ============================================================================
// Scheduling / 4D (IfcWorkSchedule, IfcTask, IfcRelSequence)
// ============================================================================

// The shapes themselves live in `types-scheduling.ts` — a sibling split for
// module size, re-exported here so `./types.js` stays the one import path.
export type {
  WorkScheduleType, TaskPredefinedType, TaskDurationType, SequenceType,
  WorkCalendarType, RecurrenceType,
  WorkScheduleParams, WorkPlanParams, TaskParams,
  IfcRelSequenceParams, SequenceParams,
  WorkCalendarParams, WorkTimeParams, RecurrencePatternParams, TimePeriodParams,
  IfcWorkScheduleParams, IfcWorkPlanParams, IfcTaskParams,
  IfcWorkScheduleType, IfcTaskPredefinedType, IfcTaskDurationType, IfcRelSequenceType,
  IfcWorkCalendarParams, IfcWorkTimeParams, IfcRecurrencePatternParams, IfcTimePeriodParams,
  IfcWorkCalendarType, IfcRecurrenceType,
} from './types-scheduling.js';

// ============================================================================
// Creation result
// ============================================================================

/** Reference to a created entity (expressId within the created file) */
export interface CreatedEntity {
  expressId: number;
  type: string;
  Name?: string;
}

/** Result of toIfc() */
export interface CreateResult {
  /** Complete IFC STEP file content */
  content: string;
  /** All created entities */
  entities: CreatedEntity[];
  /** Statistics */
  stats: {
    entityCount: number;
    fileSize: number;
  };
}

// ============================================================================
// Generic element creation (low-level API)
// ============================================================================

/**
 * Parameters for the generic addElement() method.
 * Allows creating ANY IFC entity type with ANY geometry creation method.
 *
 * ```ts
 * creator.addElement(storeyId, {
 *   IfcType: 'IFCFLOWSEGMENT',
 *   Placement: { Location: [0, 0, 0] },
 *   Profile: { ProfileType: 'AREA', Radius: 0.1 },
 *   Depth: 5,
 * });
 * ```
 */
export interface GenericElementParams extends ElementAttributes {
  /**
   * IFC entity type name in UPPERCASE (e.g. 'IFCFLOWSEGMENT', 'IFCFLOWFITTING',
   * 'IFCELECTRICALAPPLIANCE', 'IFCWALLSTANDARDCASE', etc.).
   *
   * Any concrete IFC product a storey can hold: an IfcElement or another
   * product (contained), or an IfcSpace (aggregated). Groups and other spatial elements throw.
   */
  IfcType: string;

  /** 3D placement for the element */
  Placement: Placement3D;

  /**
   * Cross-section profile to extrude. Supports all profile types:
   * Rectangle, Circle, CircleHollow, IShape, LShape, TShape, UShape, CShape,
   * RectangleHollow, or Arbitrary (polyline).
   */
  Profile: ProfileDef;

  /** Extrusion depth (length along the extrusion direction) */
  Depth: number;

  /**
   * Extrusion direction in the PROFILE's coordinate system, where the profile
   * lies in the XY plane. Default: [0, 0, 1] (perpendicular to the profile).
   * It must have a non-zero Z component (IFC4 IfcExtrudedAreaSolid.WR31): a
   * direction like [1, 0, 0] lies IN the profile plane and sweeps the profile
   * into a zero-volume sheet. To orient the element in the model (e.g. a
   * horizontal pipe), keep the default and set `Placement.Axis` to the world
   * direction the element should run along instead.
   */
  ExtrusionDirection?: Point3D;

  /**
   * Optional predefined type token (without surrounding dots).
   * The serializer wraps it as `.TOKEN.` in the STEP output.
   * E.g. 'RIGIDSEGMENT', 'NOTDEFINED'
   */
  PredefinedType?: string;
}

/**
 * Parameters for creating an extruded element along an axis (Start → End).
 * The profile is extruded along the axis between Start and End.
 *
 * ```ts
 * creator.addAxisElement(storeyId, {
 *   IfcType: 'IFCPIPESEGMENT',
 *   Start: [0, 0, 3],
 *   End: [5, 0, 3],
 *   Profile: { ProfileType: 'AREA', Radius: 0.05 },
 * });
 * ```
 */
export interface AxisElementParams extends ElementAttributes {
  /** IFC entity type name in UPPERCASE */
  IfcType: string;
  /** Start point of the element axis */
  Start: Point3D;
  /** End point of the element axis */
  End: Point3D;
  /** Cross-section profile (extruded along the axis) */
  Profile: ProfileDef;
  /** Optional predefined type token without dots, e.g. 'RIGIDSEGMENT'. Serializer wraps as .TOKEN. */
  PredefinedType?: string;
}
