/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geometry primitive, profile, and opening parameter types for IFC creation.
 *
 * IfcCreator takes coordinates in project units (metres by default). Angles are in radians.
 * Uses IFC PascalCase names per AGENTS.md. Re-exported from `./types.js`.
 */

/** 3D point [x, y, z] in the units of the calling API */
export type Point3D = [number, number, number];

/** 2D point [x, y] in the units of the calling API */
export type Point2D = [number, number];

/** Axis-aligned placement: origin + optional Z direction + optional X direction */
export interface Placement3D {
  Location: Point3D;
  Axis?: Point3D;        // Z direction, default [0,0,1]
  RefDirection?: Point3D; // X direction, default world X projected normal to Axis (IfcFirstProjAxis)
}

/** 2D rectangle profile (width along X, depth along Y, centered at origin) */
export interface RectangleProfile {
  ProfileType: 'AREA';
  XDim: number;
  YDim: number;
}

/** Arbitrary closed profile defined by a polyline */
export interface ArbitraryProfile {
  ProfileType: 'AREA';
  OuterCurve: Point2D[];
}

/** Circle profile (centred at origin) */
export interface CircleProfile {
  ProfileType: 'AREA';
  Radius: number;
}

/** Hollow circle profile (centred at origin) */
export interface CircleHollowProfile {
  ProfileType: 'AREA';
  Radius: number;
  WallThickness: number;
}

/** I-shape profile (wide-flange / H-shape, centred at origin) */
export interface IShapeProfile {
  ProfileType: 'AREA';
  /** Overall width of flanges */
  OverallWidth: number;
  /** Overall depth (height) */
  OverallDepth: number;
  /** Web thickness */
  WebThickness: number;
  /** Flange thickness */
  FlangeThickness: number;
  /** Fillet radius at web-flange junction */
  FilletRadius?: number;
}

/** L-shape profile (angle section, corner at origin) */
export interface LShapeProfile {
  ProfileType: 'AREA';
  /** Depth (vertical leg) */
  Depth: number;
  /** Width (horizontal leg) */
  Width: number;
  /** Thickness of both legs */
  Thickness: number;
  /** Fillet radius at inner corner */
  FilletRadius?: number;
}

/** T-shape profile (tee section, centred at origin) */
export interface TShapeProfile {
  ProfileType: 'AREA';
  /** Discriminator — identifies this as an IFC T-shape profile */
  Shape: 'IfcTShapeProfileDef';
  /** Flange width */
  FlangeWidth: number;
  /** Overall depth */
  Depth: number;
  /** Web thickness */
  WebThickness: number;
  /** Flange thickness */
  FlangeThickness: number;
  /** Fillet radius */
  FilletRadius?: number;
}

/** U-shape profile (channel section, centred at origin) */
export interface UShapeProfile {
  ProfileType: 'AREA';
  /** Discriminator — identifies this as an IFC U-shape profile */
  Shape: 'IfcUShapeProfileDef';
  /** Overall depth */
  Depth: number;
  /** Flange width */
  FlangeWidth: number;
  /** Web thickness */
  WebThickness: number;
  /** Flange thickness */
  FlangeThickness: number;
  /** Fillet radius */
  FilletRadius?: number;
}

/** C-shape profile (cold-formed channel, centred at origin) */
export interface CShapeProfile {
  ProfileType: 'AREA';
  /** Overall depth */
  Depth: number;
  /** Overall width */
  Width: number;
  /** Wall thickness */
  WallThickness: number;
  /** Girth (lip length) */
  Girth: number;
}

/** Rectangle hollow profile (tube section, centred at origin) */
export interface RectangleHollowProfile {
  ProfileType: 'AREA';
  /** Outer width */
  XDim: number;
  /** Outer height */
  YDim: number;
  /** Wall thickness */
  WallThickness: number;
  /** Inner fillet radius */
  InnerFilletRadius?: number;
  /** Outer fillet radius */
  OuterFilletRadius?: number;
}

export type ProfileDef =
  | RectangleProfile
  | ArbitraryProfile
  | CircleProfile
  | CircleHollowProfile
  | IShapeProfile
  | LShapeProfile
  | TShapeProfile
  | UShapeProfile
  | CShapeProfile
  | RectangleHollowProfile;

/** Rectangular opening cut (width, height, position relative to host element) */
export interface RectangularOpening {
  Name?: string;
  Width: number;
  Height: number;
  /** Position of opening centre relative to host element origin */
  Position: Point3D;
}
