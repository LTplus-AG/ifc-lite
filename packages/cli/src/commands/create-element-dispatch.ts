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
  if (value == null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${key} must be a finite number`);
  return value;
}
function optStr(p: Record<string, unknown>, key: string): string | undefined { return typeof p[key] === 'string' ? p[key] : undefined; }
function optBool(p: Record<string, unknown>, key: string): boolean | undefined { return typeof p[key] === 'boolean' ? p[key] : undefined; }

function point3Or(p: Record<string, unknown>, key: string, fallback: Point3D): Point3D {
  const value = p[key];
  if (value == null) return fallback;
  if (!Array.isArray(value) || value.length < 3 || !value.every(Number.isFinite)) throw new Error(`${key} must contain finite X, Y, and Z coordinates`);
  return [value[0], value[1], value[2]];
}

function optPoint2List(p: Record<string, unknown>, key: string): Point2D[] | undefined {
  const value = p[key];
  if (value == null) return undefined;
  if (!Array.isArray(value)) throw new Error(`${key} must be an array of [x, y] coordinates`);
  const out: Point2D[] = [];
  for (const item of value) {
    if (!Array.isArray(item) || item.length < 2 || typeof item[0] !== 'number' || !Number.isFinite(item[0]) || typeof item[1] !== 'number' || !Number.isFinite(item[1])) {
      throw new Error(`${key} must contain finite [x, y] coordinates`);
    }
    out.push([item[0], item[1]]);
  }
  return out.length > 0 ? out : undefined;
}

function optOpenings(p: Record<string, unknown>): RectangularOpening[] | undefined {
  const value = p.Openings;
  if (value == null) return undefined;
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
  return {
    Name: optStr(p, 'Name') ?? defaultName,
    Description: optStr(p, 'Description'),
    ObjectType: optStr(p, 'ObjectType'),
    Tag: optStr(p, 'Tag'),
  };
}

function optEnumOf<T extends string>(p: Record<string, unknown>, key: string, allowed: readonly T[]): T | undefined {
  const value = p[key];
  if (value == null) return undefined;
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
        ...baseAttrs(p, 'Wall'),
        Start: point3Or(p, 'Start', [0, 0, 0]),
        End: point3Or(p, 'End', [5, 0, 0]),
        Height: numOr(p, 'Height', 3),
        Thickness: numOr(p, 'Thickness', 0.2),
        Openings: optOpenings(p),
        PredefinedType: optEnumOf(p, 'PredefinedType', WALL_PREDEFINED),
      });
    case 'slab':
      return creator.addIfcSlab(storey, {
        ...baseAttrs(p, 'Slab'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Width: numOr(p, 'Width', 10),
        Depth: numOr(p, 'Depth', 8),
        Thickness: numOr(p, 'Thickness', 0.3),
        Profile: optPoint2List(p, 'Profile'),
        Openings: optOpenings(p),
        PredefinedType: optStr(p, 'PredefinedType'),
      });
    case 'column':
      return creator.addIfcColumn(storey, {
        ...baseAttrs(p, 'Column'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Height: numOr(p, 'Height', 3),
        Width: numOr(p, 'Width', 0.3),
        Depth: numOr(p, 'Depth', 0.3),
        PredefinedType: optStr(p, 'PredefinedType'),
      });
    case 'beam':
      return creator.addIfcBeam(storey, {
        ...baseAttrs(p, 'Beam'),
        Start: point3Or(p, 'Start', [0, 0, 3]),
        End: point3Or(p, 'End', [5, 0, 3]),
        Width: numOr(p, 'Width', 0.2),
        Height: numOr(p, 'Height', 0.4),
        PredefinedType: optStr(p, 'PredefinedType'),
      });
    case 'stair':
      return creator.addIfcStair(storey, {
        ...baseAttrs(p, 'Stair'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        NumberOfRisers: numOr(p, 'NumberOfRisers', 12),
        RiserHeight: numOr(p, 'RiserHeight', 0.175),
        TreadLength: numOr(p, 'TreadLength', 0.28),
        Width: numOr(p, 'Width', 1.2),
        Direction: optNum(p, 'Direction'),
      });
    case 'roof':
      return creator.addIfcRoof(storey, {
        ...baseAttrs(p, 'Roof'),
        Position: point3Or(p, 'Position', [0, 0, 3]),
        Width: numOr(p, 'Width', 10),
        Depth: numOr(p, 'Depth', 8),
        Thickness: numOr(p, 'Thickness', 0.25),
        Slope: optNum(p, 'Slope'),
      });
    case 'gable-roof':
      return creator.addIfcGableRoof(storey, {
        ...baseAttrs(p, 'Gable Roof'),
        Position: point3Or(p, 'Position', [0, 0, 3]),
        Width: numOr(p, 'Width', 10),
        Depth: numOr(p, 'Depth', 8),
        Thickness: numOr(p, 'Thickness', 0.25),
        Slope: numOr(p, 'Slope', 0.5),
        Overhang: optNum(p, 'Overhang'),
      });
    case 'door':
      return creator.addIfcDoor(storey, {
        ...baseAttrs(p, 'Door'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Width: numOr(p, 'Width', 0.9),
        Height: numOr(p, 'Height', 2.1),
        Thickness: optNum(p, 'Thickness'),
        PredefinedType: optEnumOf(p, 'PredefinedType', DOOR_PREDEFINED),
        OperationType: optEnumOf(p, 'OperationType', DOOR_OPERATION),
      });
    case 'window':
      return creator.addIfcWindow(storey, {
        ...baseAttrs(p, 'Window'),
        Position: point3Or(p, 'Position', [0, 0, 1]),
        Width: numOr(p, 'Width', 1.2),
        Height: numOr(p, 'Height', 1.5),
        Thickness: optNum(p, 'Thickness'),
        PartitioningType: optEnumOf(p, 'PartitioningType', WINDOW_PARTITIONING),
      });
    case 'wall-door': {
      const wallId = optNum(p, 'WallId');
      if (!wallId) fatal('wall-door requires --wall-id (expressId of the host wall)');
      return creator.addIfcWallDoor(wallId, {
        ...baseAttrs(p, 'Door'),
        Position: point3Or(p, 'Position', [1, 0, 0]),
        Width: numOr(p, 'Width', 0.9),
        Height: numOr(p, 'Height', 2.1),
        Thickness: optNum(p, 'Thickness'),
        PredefinedType: optEnumOf(p, 'PredefinedType', DOOR_PREDEFINED),
        OperationType: optEnumOf(p, 'OperationType', DOOR_OPERATION),
      });
    }
    case 'wall-window': {
      const wallId = optNum(p, 'WallId');
      if (!wallId) fatal('wall-window requires --wall-id (expressId of the host wall)');
      return creator.addIfcWallWindow(wallId, {
        ...baseAttrs(p, 'Window'),
        Position: point3Or(p, 'Position', [1, 0, 1]),
        Width: numOr(p, 'Width', 1.2),
        Height: numOr(p, 'Height', 1.5),
        Thickness: optNum(p, 'Thickness'),
        PartitioningType: optEnumOf(p, 'PartitioningType', WINDOW_PARTITIONING),
      });
    }
    case 'ramp':
      return creator.addIfcRamp(storey, {
        ...baseAttrs(p, 'Ramp'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Width: numOr(p, 'Width', 1.5),
        Length: numOr(p, 'Length', 5),
        Thickness: numOr(p, 'Thickness', 0.2),
        Rise: optNum(p, 'Rise'),
      });
    case 'railing':
      return creator.addIfcRailing(storey, {
        ...baseAttrs(p, 'Railing'),
        Start: point3Or(p, 'Start', [0, 0, 0]),
        End: point3Or(p, 'End', [5, 0, 0]),
        Height: numOr(p, 'Height', 1.0),
        Width: optNum(p, 'Width'),
      });
    case 'plate':
      return creator.addIfcPlate(storey, {
        ...baseAttrs(p, 'Plate'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Width: numOr(p, 'Width', 2),
        Depth: numOr(p, 'Depth', 1),
        Thickness: numOr(p, 'Thickness', 0.01),
        Profile: optPoint2List(p, 'Profile'),
      });
    case 'member':
      return creator.addIfcMember(storey, {
        ...baseAttrs(p, 'Member'),
        Start: point3Or(p, 'Start', [0, 0, 0]),
        End: point3Or(p, 'End', [3, 0, 3]),
        Width: numOr(p, 'Width', 0.1),
        Height: numOr(p, 'Height', 0.1),
      });
    case 'footing':
      return creator.addIfcFooting(storey, {
        ...baseAttrs(p, 'Footing'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Width: numOr(p, 'Width', 2),
        Depth: numOr(p, 'Depth', 2),
        Height: numOr(p, 'Height', 0.5),
        PredefinedType: optEnumOf(p, 'PredefinedType', FOOTING_PREDEFINED),
      });
    case 'pile':
      return creator.addIfcPile(storey, {
        ...baseAttrs(p, 'Pile'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Length: numOr(p, 'Length', 10),
        Diameter: numOr(p, 'Diameter', 0.6),
        IsRectangular: optBool(p, 'IsRectangular'),
        RectangularDepth: optNum(p, 'RectangularDepth'),
      });
    case 'space':
      return creator.addIfcSpace(storey, {
        ...baseAttrs(p, 'Space'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Width: numOr(p, 'Width', 5),
        Depth: numOr(p, 'Depth', 4),
        Height: numOr(p, 'Height', 3),
        LongName: optStr(p, 'LongName'),
        Profile: optPoint2List(p, 'Profile'),
        PredefinedType: optStr(p, 'PredefinedType'),
      });
    case 'curtain-wall':
      return creator.addIfcCurtainWall(storey, {
        ...baseAttrs(p, 'Curtain Wall'),
        Start: point3Or(p, 'Start', [0, 0, 0]),
        End: point3Or(p, 'End', [10, 0, 0]),
        Height: numOr(p, 'Height', 3),
        Thickness: optNum(p, 'Thickness'),
      });
    case 'furnishing':
      return creator.addIfcFurnishingElement(storey, {
        ...baseAttrs(p, 'Furnishing'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Width: numOr(p, 'Width', 1),
        Depth: numOr(p, 'Depth', 0.6),
        Height: numOr(p, 'Height', 0.8),
        Direction: optNum(p, 'Direction'),
      });
    case 'proxy':
      return creator.addIfcBuildingElementProxy(storey, {
        ...baseAttrs(p, 'Proxy'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Width: numOr(p, 'Width', 1),
        Depth: numOr(p, 'Depth', 1),
        Height: numOr(p, 'Height', 1),
        Profile: optPoint2List(p, 'Profile'),
        ProxyType: optStr(p, 'ProxyType'),
      });
    case 'circular-column':
      return creator.addIfcCircularColumn(storey, {
        ...baseAttrs(p, 'Circular Column'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Radius: numOr(p, 'Radius', 0.15),
        Height: numOr(p, 'Height', 3),
      });
    case 'hollow-circular-column':
      return creator.addIfcHollowCircularColumn(storey, {
        ...baseAttrs(p, 'Hollow Circular Column'),
        Position: point3Or(p, 'Position', [0, 0, 0]),
        Radius: numOr(p, 'Radius', 0.3),
        WallThickness: numOr(p, 'WallThickness', 0.02),
        Height: numOr(p, 'Height', 3),
      });
    case 'i-shape-beam':
      return creator.addIfcIShapeBeam(storey, {
        ...baseAttrs(p, 'I-Shape Beam'),
        Start: point3Or(p, 'Start', [0, 0, 3]),
        End: point3Or(p, 'End', [5, 0, 3]),
        OverallWidth: numOr(p, 'OverallWidth', 0.2),
        OverallDepth: numOr(p, 'OverallDepth', 0.4),
        WebThickness: numOr(p, 'WebThickness', 0.01),
        FlangeThickness: numOr(p, 'FlangeThickness', 0.015),
        FilletRadius: optNum(p, 'FilletRadius'),
      });
    case 'l-shape-member':
      return creator.addIfcLShapeMember(storey, {
        ...baseAttrs(p, 'L-Shape Member'),
        Start: point3Or(p, 'Start', [0, 0, 0]),
        End: point3Or(p, 'End', [3, 0, 3]),
        Depth: numOr(p, 'Depth', 0.1),
        Width: numOr(p, 'Width', 0.1),
        Thickness: numOr(p, 'Thickness', 0.01),
        FilletRadius: optNum(p, 'FilletRadius'),
      });
    case 't-shape-member':
      return creator.addIfcTShapeMember(storey, {
        ...baseAttrs(p, 'T-Shape Member'),
        Start: point3Or(p, 'Start', [0, 0, 0]),
        End: point3Or(p, 'End', [3, 0, 3]),
        FlangeWidth: numOr(p, 'FlangeWidth', 0.15),
        Depth: numOr(p, 'Depth', 0.15),
        WebThickness: numOr(p, 'WebThickness', 0.008),
        FlangeThickness: numOr(p, 'FlangeThickness', 0.012),
        FilletRadius: optNum(p, 'FilletRadius'),
      });
    case 'u-shape-member':
      return creator.addIfcUShapeMember(storey, {
        ...baseAttrs(p, 'U-Shape Member'),
        Start: point3Or(p, 'Start', [0, 0, 0]),
        End: point3Or(p, 'End', [3, 0, 3]),
        Depth: numOr(p, 'Depth', 0.15),
        FlangeWidth: numOr(p, 'FlangeWidth', 0.08),
        WebThickness: numOr(p, 'WebThickness', 0.008),
        FlangeThickness: numOr(p, 'FlangeThickness', 0.01),
        FilletRadius: optNum(p, 'FilletRadius'),
      });
    case 'rectangle-hollow-beam':
      return creator.addIfcRectangleHollowBeam(storey, {
        ...baseAttrs(p, 'Rectangle Hollow Beam'),
        Start: point3Or(p, 'Start', [0, 0, 3]),
        End: point3Or(p, 'End', [5, 0, 3]),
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
