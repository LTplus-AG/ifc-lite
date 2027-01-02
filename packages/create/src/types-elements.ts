/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Building element parameter types for IFC creation from scratch.
 *
 * IfcCreator takes coordinates in project units (metres by default). Angles are in radians.
 * Uses IFC PascalCase names per AGENTS.md. Re-exported from `./types.js`.
 */

import type { Point2D, Point3D, RectangularOpening } from './types-geometry.js';

/** Common attributes shared by all building elements */
export interface ElementAttributes {
  Name?: string;
  Description?: string;
  ObjectType?: string;
  Tag?: string;
}

/** Wall: extruded rectangle profile */
export interface WallParams extends ElementAttributes {
  /** Start point of wall axis [x, y, z] */
  Start: Point3D;
  /** End point of wall axis [x, y, z] */
  End: Point3D;
  /** Wall thickness (perpendicular to axis) */
  Thickness: number;
  /** Wall height */
  Height: number;
  /** Rectangular openings in the wall */
  Openings?: RectangularOpening[];
  /**
   * `IfcWallTypeEnum` value (IFC4/IFC4X3; IFC2X3 `IfcWall` has no PredefinedType, so passing one
   * there throws). Default `NOTDEFINED`. Checked against the target schema at runtime: RETAININGWALL
   * and WAVEWALL are IFC4X3-only, ELEMENTEDWALL is deprecated in IFC4, and the deprecated STANDARD
   * and POLYGONAL are refused. USERDEFINED requires `ObjectType`.
   */
  PredefinedType?: 'MOVABLE' | 'PARAPET' | 'PARTITIONING' | 'PLUMBINGWALL' | 'SHEAR' | 'SOLIDWALL'
    | 'ELEMENTEDWALL' | 'RETAININGWALL' | 'WAVEWALL' | 'USERDEFINED' | 'NOTDEFINED';
}

/** Slab: extruded rectangle or arbitrary profile */
export interface SlabParams extends ElementAttributes {
  /** Placement origin */
  Position: Point3D;
  /** Slab thickness (extrusion height, along Z) */
  Thickness: number;
  /** Width (X dimension) — used when Profile is omitted */
  Width?: number;
  /** Depth (Y dimension) — used when Profile is omitted */
  Depth?: number;
  /** Custom profile outline (overrides Width/Depth) */
  Profile?: Point2D[];
  /** Rectangular openings in the slab */
  Openings?: RectangularOpening[];
  /** `IfcSlabTypeEnum` value, checked against the target schema. Default `FLOOR`. */
  PredefinedType?: string;
}

/** Column: extruded rectangle profile */
export interface ColumnParams extends ElementAttributes {
  /** Base point */
  Position: Point3D;
  /** Column width (X) */
  Width: number;
  /** Column depth (Y) */
  Depth: number;
  /** Column height (Z) */
  Height: number;
  /** `IfcColumnTypeEnum` value (IFC4/IFC4X3 only), checked against the target schema. Default `COLUMN`. */
  PredefinedType?: string;
}

/** Beam: extruded rectangle profile along an axis */
export interface BeamParams extends ElementAttributes {
  /** Start point */
  Start: Point3D;
  /** End point */
  End: Point3D;
  /** Beam width */
  Width: number;
  /** Beam height (depth of section) */
  Height: number;
  /** `IfcBeamTypeEnum` value (IFC4/IFC4X3 only), checked against the target schema. Default `BEAM`. */
  PredefinedType?: string;
}

/** Stair: simplified parametric stair (straight run) */
export interface StairParams extends ElementAttributes {
  /** Base point of first riser */
  Position: Point3D;
  /** Direction angle in XY plane (radians, 0 = +X) */
  Direction?: number;
  /** Number of risers */
  NumberOfRisers: number;
  /** Riser height */
  RiserHeight: number;
  /** Tread length (going) */
  TreadLength: number;
  /** Stair width */
  Width: number;
}

/** Roof: extruded slab with optional slope */
export interface RoofParams extends ElementAttributes {
  /** Placement origin */
  Position: Point3D;
  /** Roof thickness */
  Thickness: number;
  /** Width (X dimension) */
  Width: number;
  /** Depth (Y dimension) */
  Depth: number;
  /** Slope angle in radians (0 = flat). Slope is along X axis. */
  Slope?: number;
}

/** Gable roof: dual-pitch roof generated from a rectangular footprint */
export interface GableRoofParams extends ElementAttributes {
  /** Placement origin at the footprint minimum corner */
  Position: Point3D;
  /** Footprint width along X */
  Width: number;
  /** Footprint depth along Y */
  Depth: number;
  /** Roof thickness measured normal to each roof plane */
  Thickness: number;
  /** Roof pitch angle in radians */
  Slope: number;
  /** Optional symmetric overhang applied to all eaves/rakes */
  Overhang?: number;
}

/** Wall-hosted door: aligned to a host wall and its opening */
export interface WallDoorParams extends ElementAttributes {
  /** Position relative to wall local axes: [alongWall, 0, baseHeight] */
  Position: Point3D;
  /** Door width along wall axis */
  Width: number;
  /** Door height upward from base */
  Height: number;
  /** Door thickness through wall. Defaults to host wall thickness. */
  Thickness?: number;
  /** Predefined type (IFC4 IfcDoorTypeEnum) */
  PredefinedType?: 'DOOR' | 'GATE' | 'TRAPDOOR' | 'USERDEFINED' | 'NOTDEFINED';
  /** Operation type (IFC4 IfcDoorTypeOperationEnum) */
  OperationType?: 'SINGLE_SWING_LEFT' | 'SINGLE_SWING_RIGHT' | 'DOUBLE_DOOR_SINGLE_SWING' | 'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT' | 'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_RIGHT' | 'DOUBLE_SWING_LEFT' | 'DOUBLE_SWING_RIGHT' | 'DOUBLE_DOOR_DOUBLE_SWING' | 'SLIDING_TO_LEFT' | 'SLIDING_TO_RIGHT' | 'DOUBLE_DOOR_SLIDING' | 'FOLDING_TO_LEFT' | 'FOLDING_TO_RIGHT' | 'DOUBLE_DOOR_FOLDING' | 'REVOLVING' | 'ROLLINGUP' | 'SWING_FIXED_LEFT' | 'SWING_FIXED_RIGHT' | 'USERDEFINED' | 'NOTDEFINED';
}

/** Wall-hosted window: aligned to a host wall and its opening */
export interface WallWindowParams extends ElementAttributes {
  /** Position relative to wall local axes: [alongWall, 0, sillHeight] */
  Position: Point3D;
  /** Window width along wall axis */
  Width: number;
  /** Window height upward from sill */
  Height: number;
  /** Window thickness through wall. Defaults to host wall thickness. */
  Thickness?: number;
  /** Partitioning type */
  PartitioningType?: 'SINGLE_PANEL' | 'DOUBLE_PANEL_HORIZONTAL' | 'DOUBLE_PANEL_VERTICAL' | 'TRIPLE_PANEL_HORIZONTAL' | 'NOTDEFINED';
}

/** Door: standalone axis-aligned element (not hosted in a wall opening) */
export interface DoorParams extends ElementAttributes {
  /** Door position, relative to the storey it is added to */
  Position: Point3D;
  /** Door width */
  Width: number;
  /** Door height */
  Height: number;
  /** Door thickness (panel depth) */
  Thickness?: number;
  /** Predefined type (IFC4 IfcDoorTypeEnum) */
  PredefinedType?: 'DOOR' | 'GATE' | 'TRAPDOOR' | 'USERDEFINED' | 'NOTDEFINED';
  /** Operation type (IFC4 IfcDoorTypeOperationEnum) */
  OperationType?: 'SINGLE_SWING_LEFT' | 'SINGLE_SWING_RIGHT' | 'DOUBLE_DOOR_SINGLE_SWING' | 'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT' | 'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_RIGHT' | 'DOUBLE_SWING_LEFT' | 'DOUBLE_SWING_RIGHT' | 'DOUBLE_DOOR_DOUBLE_SWING' | 'SLIDING_TO_LEFT' | 'SLIDING_TO_RIGHT' | 'DOUBLE_DOOR_SLIDING' | 'FOLDING_TO_LEFT' | 'FOLDING_TO_RIGHT' | 'DOUBLE_DOOR_FOLDING' | 'REVOLVING' | 'ROLLINGUP' | 'SWING_FIXED_LEFT' | 'SWING_FIXED_RIGHT' | 'USERDEFINED' | 'NOTDEFINED';
}

/** Window: standalone axis-aligned element (not hosted in a wall opening) */
export interface WindowParams extends ElementAttributes {
  /** Window position, relative to the storey it is added to */
  Position: Point3D;
  /** Window width */
  Width: number;
  /** Window height */
  Height: number;
  /** Window thickness (frame depth) */
  Thickness?: number;
  /** Partitioning type */
  PartitioningType?: 'SINGLE_PANEL' | 'DOUBLE_PANEL_HORIZONTAL' | 'DOUBLE_PANEL_VERTICAL' | 'TRIPLE_PANEL_HORIZONTAL' | 'NOTDEFINED';
}

/** Ramp: extruded profile with optional slope */
export interface RampParams extends ElementAttributes {
  /** Placement origin */
  Position: Point3D;
  /** Ramp width */
  Width: number;
  /** Ramp length (horizontal run) */
  Length: number;
  /** Ramp thickness */
  Thickness: number;
  /** Rise (vertical height change) */
  Rise?: number;
}

/** Railing: extruded along a path */
export interface RailingParams extends ElementAttributes {
  /** Start point */
  Start: Point3D;
  /** End point */
  End: Point3D;
  /** Railing height */
  Height: number;
  /** Rail diameter/width */
  Width?: number;
}

/** Plate: thin flat element (e.g. steel plate) */
export interface PlateParams extends ElementAttributes {
  /** Placement origin */
  Position: Point3D;
  /** Width (X) */
  Width: number;
  /** Depth (Y) */
  Depth: number;
  /** Plate thickness (Z) */
  Thickness: number;
  /** Custom profile outline (overrides Width/Depth) */
  Profile?: Point2D[];
}

/** Member: structural member (e.g. steel brace, strut) */
export interface MemberParams extends ElementAttributes {
  /** Start point */
  Start: Point3D;
  /** End point */
  End: Point3D;
  /** Cross-section width */
  Width: number;
  /** Cross-section height */
  Height: number;
}

/** Footing: foundation element */
export interface FootingParams extends ElementAttributes {
  /** Placement origin (top centre) */
  Position: Point3D;
  /** Footing width (X) */
  Width: number;
  /** Footing depth (Y) */
  Depth: number;
  /** Footing height (Z, extends downward) */
  Height: number;
  /** Footing type */
  PredefinedType?: 'STRIP_FOOTING' | 'PAD_FOOTING' | 'PILE_CAP' | 'NOTDEFINED';
}

/** Pile: deep foundation element */
export interface PileParams extends ElementAttributes {
  /** Top of pile position */
  Position: Point3D;
  /** Pile length (extends downward) */
  Length: number;
  /** Pile diameter (circular) or width (rectangular) */
  Diameter: number;
  /** If true, uses rectangular cross-section instead of circular */
  IsRectangular?: boolean;
  /** Depth for rectangular piles (default = Diameter) */
  RectangularDepth?: number;
}

/** Space: an enclosed volume (room) */
export interface SpaceParams extends ElementAttributes {
  /** Placement origin */
  Position: Point3D;
  /** Width (X) */
  Width: number;
  /** Depth (Y) */
  Depth: number;
  /** Height (Z) */
  Height: number;
  /** Long name (room name) */
  LongName?: string;
  /** Custom profile outline (overrides Width/Depth) */
  Profile?: Point2D[];
  /**
   * `IfcSpaceTypeEnum` value (IFC2X3: the `IfcInternalOrExternalEnum` of `InteriorOrExteriorSpace`),
   * checked against the target schema. Default `INTERNAL`, except IFC4X3, which deprecates INTERNAL
   * and EXTERNAL (use `Pset_SpaceCommon.IsExternal`) and so defaults to `NOTDEFINED`.
   */
  PredefinedType?: string;
}

/** Curtain wall: planar curtain wall panel */
export interface CurtainWallParams extends ElementAttributes {
  /** Start point of wall axis */
  Start: Point3D;
  /** End point of wall axis */
  End: Point3D;
  /** Curtain wall height */
  Height: number;
  /** Panel thickness */
  Thickness?: number;
}

/** Furnishing element: generic furniture/equipment */
export interface FurnishingParams extends ElementAttributes {
  /** Placement origin */
  Position: Point3D;
  /** Bounding box width (X) */
  Width: number;
  /** Bounding box depth (Y) */
  Depth: number;
  /** Bounding box height (Z) */
  Height: number;
  /** Direction angle in XY plane (radians, 0 = +X) */
  Direction?: number;
}

/** Proxy element: generic element for anything not covered by specific types */
export interface ProxyParams extends ElementAttributes {
  /** Placement origin */
  Position: Point3D;
  /** Width (X) */
  Width: number;
  /** Depth (Y) */
  Depth: number;
  /** Height (Z) */
  Height: number;
  /** Custom profile outline (overrides Width/Depth) */
  Profile?: Point2D[];
  /** Proxy type hint */
  ProxyType?: string;
}
