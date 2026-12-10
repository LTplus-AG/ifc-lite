/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Typed parameter normalization & element dispatch for `ifc-lite create`.
 *
 * Translates untyped CLI flags / `--from-json` objects into strict `@ifc-lite/create`
 * parameter records without `as unknown as` casts.
 */

import type {
  DoorParams, ElementAttributes, FootingParams, IfcCreator, Point2D, Point3D,
  RectangularOpening, WallParams, WindowParams,
} from '@ifc-lite/create';
import { fatal } from '../output.js';

export const ELEMENT_TYPES = [
  'wall', 'slab', 'column', 'beam', 'stair', 'roof', 'gable-roof',
  'door', 'window', 'wall-door', 'wall-window', 'ramp', 'railing',
  'plate', 'member', 'footing', 'pile', 'space', 'curtain-wall',
  'furnishing', 'proxy', 'circular-column', 'hollow-circular-column',
  'i-shape-beam', 'l-shape-member', 't-shape-member', 'u-shape-member',
  'rectangle-hollow-beam', 'storey',
];

function numOr(p: Record<string, unknown>, key: string, fallback: number): number { return optNum(p, key) ?? fallback; }
function optNum(p: Record<string, unknown>, key: string): number | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${key} must be a finite number`);
  return value;
}
function optStr(p: Record<string, unknown>, key: string): string | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${key} must be a string`);
  return value;
}
function optBool(p: Record<string, unknown>, key: string): boolean | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean`);
  return value;
}

function point3Or(p: Record<string, unknown>, key: string, fallback: Point3D): Point3D {
  const value = p[key];
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) throw new Error(`${key} must contain finite X, Y, and Z coordinates`);
  return [value[0], value[1], value[2]];
}

function optPoint2List(p: Record<string, unknown>, key: string): Point2D[] | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${key} must be an array of [x, y] coordinates`);
  const out: Point2D[] = [];
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2 || !item.every(Number.isFinite)) {
      throw new Error(`${key} must contain finite [x, y] coordinates`);
    }
    out.push([item[0], item[1]]);
  }
  return out.length > 0 ? out : undefined;
}

function optOpenings(p: Record<string, unknown>): RectangularOpening[] | undefined {
  const value = p.Openings;
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('Openings must be an array');
  const out: RectangularOpening[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) throw new Error('Openings entries must be objects');
    const rec = item as Record<string, unknown>;
    const width = optNum(rec, 'Width');
    const height = optNum(rec, 'Height');
    if (width === undefined || height === undefined) throw new Error('Openings entries require finite Width and Height');
    out.push({ Name: optStr(rec, 'Name'), Width: width, Height: height, Position: point3Or(rec, 'Position', [0, 0, 0]) });
  }
  return out;
}

function baseAttrs(p: Record<string, unknown>, defaultName: string): ElementAttributes {
  return { Name: optStr(p, 'Name') ?? defaultName, Description: optStr(p, 'Description'), ObjectType: optStr(p, 'ObjectType'), Tag: optStr(p, 'Tag') };
}
function posAttrs(p: Record<string, unknown>, name: string, pos: Point3D = [0, 0, 0]): ElementAttributes & { Position: Point3D } {
  return { ...baseAttrs(p, name), Position: point3Or(p, 'Position', pos) };
}
function spanAttrs(p: Record<string, unknown>, name: string, start: Point3D, end: Point3D): ElementAttributes & { Start: Point3D; End: Point3D } {
  return { ...baseAttrs(p, name), Start: point3Or(p, 'Start', start), End: point3Or(p, 'End', end) };
}

function optEnumOf<T extends string>(p: Record<string, unknown>, key: string, allowed: readonly T[]): T | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  const match = allowed.find(option => option === value);
  if (!match) throw new Error(`${key} must be one of ${allowed.join(', ')}`);
  return match;
}

const WALL_PREDEFINED: readonly NonNullable<WallParams['PredefinedType']>[] = [
  'MOVABLE', 'PARAPET', 'PARTITIONING', 'PLUMBINGWALL', 'SHEAR', 'SOLIDWALL',
  'ELEMENTEDWALL', 'RETAININGWALL', 'WAVEWALL', 'USERDEFINED', 'NOTDEFINED',
];
const DOOR_PREDEFINED: readonly NonNullable<DoorParams['PredefinedType']>[] = [
  'DOOR', 'GATE', 'TRAPDOOR', 'USERDEFINED', 'NOTDEFINED',
];
const DOOR_OPERATION: readonly NonNullable<DoorParams['OperationType']>[] = [
  'SINGLE_SWING_LEFT', 'SINGLE_SWING_RIGHT', 'DOUBLE_DOOR_SINGLE_SWING',
  'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT', 'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_RIGHT',
  'DOUBLE_SWING_LEFT', 'DOUBLE_SWING_RIGHT', 'DOUBLE_DOOR_DOUBLE_SWING',
  'SLIDING_TO_LEFT', 'SLIDING_TO_RIGHT', 'DOUBLE_DOOR_SLIDING',
  'FOLDING_TO_LEFT', 'FOLDING_TO_RIGHT', 'DOUBLE_DOOR_FOLDING',
  'REVOLVING', 'ROLLINGUP', 'SWING_FIXED_LEFT', 'SWING_FIXED_RIGHT',
  'USERDEFINED', 'NOTDEFINED',
];
const WINDOW_PARTITIONING: readonly NonNullable<WindowParams['PartitioningType']>[] = [
  'SINGLE_PANEL', 'DOUBLE_PANEL_HORIZONTAL', 'DOUBLE_PANEL_VERTICAL', 'TRIPLE_PANEL_HORIZONTAL', 'NOTDEFINED',
];
const FOOTING_PREDEFINED: readonly NonNullable<FootingParams['PredefinedType']>[] = [
  'STRIP_FOOTING', 'PAD_FOOTING', 'PILE_CAP', 'NOTDEFINED',
];

function doorParams(p: Record<string, unknown>, defaultPos: Point3D): DoorParams {
  return {
    ...baseAttrs(p, 'Door'),
    Position: point3Or(p, 'Position', defaultPos),
    Width: numOr(p, 'Width', 0.9),
    Height: numOr(p, 'Height', 2.1),
    Thickness: optNum(p, 'Thickness'),
    PredefinedType: optEnumOf(p, 'PredefinedType', DOOR_PREDEFINED),
    OperationType: optEnumOf(p, 'OperationType', DOOR_OPERATION),
  };
}

function windowParams(p: Record<string, unknown>, defaultPos: Point3D): WindowParams {
  return {
    ...baseAttrs(p, 'Window'),
    Position: point3Or(p, 'Position', defaultPos),
    Width: numOr(p, 'Width', 1.2),
    Height: numOr(p, 'Height', 1.5),
    Thickness: optNum(p, 'Thickness'),
    PartitioningType: optEnumOf(p, 'PartitioningType', WINDOW_PARTITIONING),
  };
}

export function addElement(
  creator: IfcCreator,
  storey: number,
  elementType: string,
  params: Record<string, unknown>,
): number {
  const p = params;
  switch (elementType.toLowerCase()) {
    case 'wall':
      return creator.addIfcWall(storey, {
        ...spanAttrs(p, 'Wall', [0, 0, 0], [5, 0, 0]),
        Height: numOr(p, 'Height', 3),
        Thickness: numOr(p, 'Thickness', 0.2),
        Openings: optOpenings(p),
        PredefinedType: optEnumOf(p, 'PredefinedType', WALL_PREDEFINED),
      });
    case 'slab':
      return creator.addIfcSlab(storey, {
        ...posAttrs(p, 'Slab'),
        Width: numOr(p, 'Width', 10),
        Depth: numOr(p, 'Depth', 8),
        Thickness: numOr(p, 'Thickness', 0.3),
        Profile: optPoint2List(p, 'Profile'),
        Openings: optOpenings(p),
        PredefinedType: optStr(p, 'PredefinedType'),
      });
    case 'column':
      return creator.addIfcColumn(storey, {
        ...posAttrs(p, 'Column'),
        Height: numOr(p, 'Height', 3),
        Width: numOr(p, 'Width', 0.3),
        Depth: numOr(p, 'Depth', 0.3),
        PredefinedType: optStr(p, 'PredefinedType'),
      });
    case 'beam':
      return creator.addIfcBeam(storey, {
        ...spanAttrs(p, 'Beam', [0, 0, 3], [5, 0, 3]),
        Width: numOr(p, 'Width', 0.2),
        Height: numOr(p, 'Height', 0.4),
        PredefinedType: optStr(p, 'PredefinedType'),
      });
    case 'stair':
      return creator.addIfcStair(storey, {
        ...posAttrs(p, 'Stair'),
        NumberOfRisers: numOr(p, 'NumberOfRisers', 12),
        RiserHeight: numOr(p, 'RiserHeight', 0.175),
        TreadLength: numOr(p, 'TreadLength', 0.28),
        Width: numOr(p, 'Width', 1.2),
        Direction: optNum(p, 'Direction'),
      });
    case 'roof':
      return creator.addIfcRoof(storey, {
        ...posAttrs(p, 'Roof', [0, 0, 3]),
        Width: numOr(p, 'Width', 10),
        Depth: numOr(p, 'Depth', 8),
        Thickness: numOr(p, 'Thickness', 0.25),
        Slope: optNum(p, 'Slope'),
      });
    case 'gable-roof':
      return creator.addIfcGableRoof(storey, {
        ...posAttrs(p, 'Gable Roof', [0, 0, 3]),
        Width: numOr(p, 'Width', 10),
        Depth: numOr(p, 'Depth', 8),
        Thickness: numOr(p, 'Thickness', 0.25),
        Slope: numOr(p, 'Slope', 0.5),
        Overhang: optNum(p, 'Overhang'),
      });
    case 'door':
      return creator.addIfcDoor(storey, doorParams(p, [0, 0, 0]));
    case 'window':
      return creator.addIfcWindow(storey, windowParams(p, [0, 0, 1]));
    case 'wall-door': {
      const wallId = optNum(p, 'WallId');
      if (!wallId) fatal('wall-door requires --wall-id (expressId of the host wall)');
      return creator.addIfcWallDoor(wallId, doorParams(p, [1, 0, 0]));
    }
    case 'wall-window': {
      const wallId = optNum(p, 'WallId');
      if (!wallId) fatal('wall-window requires --wall-id (expressId of the host wall)');
      return creator.addIfcWallWindow(wallId, windowParams(p, [1, 0, 1]));
    }
    case 'ramp':
      return creator.addIfcRamp(storey, {
        ...posAttrs(p, 'Ramp'),
        Width: numOr(p, 'Width', 1.5),
        Length: numOr(p, 'Length', 5),
        Thickness: numOr(p, 'Thickness', 0.2),
        Rise: optNum(p, 'Rise'),
      });
    case 'railing':
      return creator.addIfcRailing(storey, {
        ...spanAttrs(p, 'Railing', [0, 0, 0], [5, 0, 0]),
        Height: numOr(p, 'Height', 1.0),
        Width: optNum(p, 'Width'),
      });
    case 'plate':
      return creator.addIfcPlate(storey, {
        ...posAttrs(p, 'Plate'),
        Width: numOr(p, 'Width', 2),
        Depth: numOr(p, 'Depth', 1),
        Thickness: numOr(p, 'Thickness', 0.01),
        Profile: optPoint2List(p, 'Profile'),
      });
    case 'member':
      return creator.addIfcMember(storey, {
        ...spanAttrs(p, 'Member', [0, 0, 0], [3, 0, 3]),
        Width: numOr(p, 'Width', 0.1),
        Height: numOr(p, 'Height', 0.1),
      });
    case 'footing':
      return creator.addIfcFooting(storey, {
        ...posAttrs(p, 'Footing'),
        Width: numOr(p, 'Width', 2),
        Depth: numOr(p, 'Depth', 2),
        Height: numOr(p, 'Height', 0.5),
        PredefinedType: optEnumOf(p, 'PredefinedType', FOOTING_PREDEFINED),
      });
    case 'pile':
      return creator.addIfcPile(storey, {
        ...posAttrs(p, 'Pile'),
        Length: numOr(p, 'Length', 10),
        Diameter: numOr(p, 'Diameter', 0.6),
        IsRectangular: optBool(p, 'IsRectangular'),
        RectangularDepth: optNum(p, 'RectangularDepth'),
      });
    case 'space':
      return creator.addIfcSpace(storey, {
        ...posAttrs(p, 'Space'),
        Width: numOr(p, 'Width', 5),
        Depth: numOr(p, 'Depth', 4),
        Height: numOr(p, 'Height', 3),
        LongName: optStr(p, 'LongName'),
        Profile: optPoint2List(p, 'Profile'),
        PredefinedType: optStr(p, 'PredefinedType'),
      });
    case 'curtain-wall':
      return creator.addIfcCurtainWall(storey, {
        ...spanAttrs(p, 'Curtain Wall', [0, 0, 0], [10, 0, 0]),
        Height: numOr(p, 'Height', 3),
        Thickness: optNum(p, 'Thickness'),
      });
    case 'furnishing':
      return creator.addIfcFurnishingElement(storey, {
        ...posAttrs(p, 'Furnishing'),
        Width: numOr(p, 'Width', 1),
        Depth: numOr(p, 'Depth', 0.6),
        Height: numOr(p, 'Height', 0.8),
        Direction: optNum(p, 'Direction'),
      });
    case 'proxy':
      return creator.addIfcBuildingElementProxy(storey, {
        ...posAttrs(p, 'Proxy'),
        Width: numOr(p, 'Width', 1),
        Depth: numOr(p, 'Depth', 1),
        Height: numOr(p, 'Height', 1),
        Profile: optPoint2List(p, 'Profile'),
        ProxyType: optStr(p, 'ProxyType'),
      });
    case 'circular-column':
      return creator.addIfcCircularColumn(storey, {
        ...posAttrs(p, 'Circular Column'),
        Radius: numOr(p, 'Radius', 0.15),
        Height: numOr(p, 'Height', 3),
      });
    case 'hollow-circular-column':
      return creator.addIfcHollowCircularColumn(storey, {
        ...posAttrs(p, 'Hollow Circular Column'),
        Radius: numOr(p, 'Radius', 0.3),
        WallThickness: numOr(p, 'WallThickness', 0.02),
        Height: numOr(p, 'Height', 3),
      });
    case 'i-shape-beam':
      return creator.addIfcIShapeBeam(storey, {
        ...spanAttrs(p, 'I-Shape Beam', [0, 0, 3], [5, 0, 3]),
        OverallWidth: numOr(p, 'OverallWidth', 0.2),
        OverallDepth: numOr(p, 'OverallDepth', 0.4),
        WebThickness: numOr(p, 'WebThickness', 0.01),
        FlangeThickness: numOr(p, 'FlangeThickness', 0.015),
        FilletRadius: optNum(p, 'FilletRadius'),
      });
    case 'l-shape-member':
      return creator.addIfcLShapeMember(storey, {
        ...spanAttrs(p, 'L-Shape Member', [0, 0, 0], [3, 0, 3]),
        Depth: numOr(p, 'Depth', 0.1),
        Width: numOr(p, 'Width', 0.1),
        Thickness: numOr(p, 'Thickness', 0.01),
        FilletRadius: optNum(p, 'FilletRadius'),
      });
    case 't-shape-member':
      return creator.addIfcTShapeMember(storey, {
        ...spanAttrs(p, 'T-Shape Member', [0, 0, 0], [3, 0, 3]),
        FlangeWidth: numOr(p, 'FlangeWidth', 0.15),
        Depth: numOr(p, 'Depth', 0.15),
        WebThickness: numOr(p, 'WebThickness', 0.008),
        FlangeThickness: numOr(p, 'FlangeThickness', 0.012),
        FilletRadius: optNum(p, 'FilletRadius'),
      });
    case 'u-shape-member':
      return creator.addIfcUShapeMember(storey, {
        ...spanAttrs(p, 'U-Shape Member', [0, 0, 0], [3, 0, 3]),
        Depth: numOr(p, 'Depth', 0.15),
        FlangeWidth: numOr(p, 'FlangeWidth', 0.08),
        WebThickness: numOr(p, 'WebThickness', 0.008),
        FlangeThickness: numOr(p, 'FlangeThickness', 0.01),
        FilletRadius: optNum(p, 'FilletRadius'),
      });
    case 'rectangle-hollow-beam':
      return creator.addIfcRectangleHollowBeam(storey, {
        ...spanAttrs(p, 'Rectangle Hollow Beam', [0, 0, 3], [5, 0, 3]),
        XDim: numOr(p, 'XDim', 0.1),
        YDim: numOr(p, 'YDim', 0.2),
        WallThickness: numOr(p, 'WallThickness', 0.005),
        InnerFilletRadius: optNum(p, 'InnerFilletRadius'),
        OuterFilletRadius: optNum(p, 'OuterFilletRadius'),
      });
    case 'storey':
      return storey;
    default:
      fatal(`Unknown element type: ${elementType}\n\nSupported: ${ELEMENT_TYPES.join(', ')}`);
  }
}
