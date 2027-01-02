/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The part of a wall's body that a join changes (#14903).
 *
 * A join moves the ends of a wall along its axis: the solid gets another profile and the shape another Axis. The faces
 * that a door is in stay, and so does the frame it is placed in. So a door of the room is still right in the wall when
 * nothing but the ends changed and it is still between them. That is read from the room, never written to it: a join, its
 * undo, and a door that someone adds at the same moment give everyone the same answer, in whatever order they arrive.
 *
 * Read are the shapes that the wall tool and a join write: one extrusion in the frame of the wall, of a rectangle or of
 * four points on two lines. Any other body gives null, and the door then needs the exact body it was placed in.
 */

import type { CollabSession } from '@ifc-lite/collab';
import { remoteEntityDefinition } from './remote-entity-definition';

export const PROP = 'bsi::ifc::prop::';
export type RoomEntities = ReturnType<CollabSession['doc']['getMap']>;
type Span = readonly [from: number, to: number];
type Read = (value: unknown, type: string) => ((name: string) => unknown) | null;

/** How much the two faces of a wall may differ after a join wrote them again, as a part of its thickness. */
const FACE_ROUNDING = 1 / 1000;
/** A join allows one millimetre at either end, regardless of the opening width. */
const END_TOLERANCE_METRES = 0.001;

export interface WallEnds {
  /** The profile and Axis records that a join replaces. */
  replaced: ReadonlySet<string>;
  /** The faces of the wall, across its axis. */
  across: Span;
  /** The stretch along the axis where the wall has its full thickness. */
  along: Span;
}

/** The room path that an attribute value refers to. */
export function ref(value: unknown): string | null {
  const path = (value as Record<string, unknown> | null)?.['ifc-lite::entityPath'];
  return typeof path === 'string' ? path : null;
}

/** Reads a record that has to be of one class, and notes it in `observed`, so that a change to it is looked at. */
function reader(entities: RoomEntities, observed?: Set<string>): Read {
  return (value, type) => {
    const path = typeof value === 'string' ? value : ref(value);
    if (path === null) return null;
    observed?.add(path);
    const row = remoteEntityDefinition(entities.get(path));
    return row?.ifcClass.toUpperCase() === type ? (name) => row.attributes[PROP + name] : null;
  };
}

const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const absent = (value: unknown) => value === undefined || value === null || value === '$';
const number = (value: unknown): number =>
  typeof value === 'number' ? value : Number((value as { real?: unknown } | null | undefined)?.real ?? NaN);

function numbers(value: unknown, count: number): number[] | null {
  const values = list(value).map(number);
  return values.length >= count && values.every(Number.isFinite) ? values : null;
}

const point = (read: Read, value: unknown, count: number) => numbers(read(value, 'IFCCARTESIANPOINT')?.('Coordinates'), count);

/** Whether an optional direction is the one that leaving it out means. */
function isDefault(read: Read, value: unknown, usual: readonly number[]): boolean {
  if (absent(value)) return true;
  const ratios = numbers(read(value, 'IFCDIRECTION')?.('DirectionRatios'), usual.length);
  return !!ratios && usual.every((ratio, i) => ratios[i] === ratio);
}

/** The outline as two edges along the axis: where each starts and ends, and how far across it is. */
function edges(read: Read, value: unknown): [Span, Span, Span] | null {
  const rectangle = read(value, 'IFCRECTANGLEPROFILEDEF'), outline = read(value, 'IFCARBITRARYCLOSEDPROFILEDEF');
  if (!/^\.?AREA\.?$/i.test(String((rectangle ?? outline)?.('ProfileType')))) return null;
  if (rectangle) {
    const position = rectangle('Position'), at = read(position, 'IFCAXIS2PLACEMENT2D');
    const centre = absent(position) ? [0, 0] : at && isDefault(read, at('RefDirection'), [1, 0]) && point(read, at('Location'), 2);
    const x = number(rectangle('XDim')) / 2, y = number(rectangle('YDim')) / 2;
    if (!centre || !(x > 0) || !(y > 0)) return null;
    const along: Span = [centre[0] - x, centre[0] + x];
    return [along, along, [centre[1] - y, centre[1] + y]];
  }
  const corners = list(read(outline?.('OuterCurve'), 'IFCPOLYLINE')?.('Points')).map(corner => point(read, corner, 2));
  if (corners.length !== 5 || String(corners[0]) !== String(corners[4])) return null;
  const heights = [...new Set(corners.map(corner => corner?.[1] ?? NaN))].sort((a, b) => a - b);
  if (heights.length !== 2 || !heights.every(Number.isFinite)) return null;
  const [low, high] = heights.map(height => corners.slice(1).flatMap(corner => corner?.[1] === height ? [corner[0]] : []));
  if (low.length !== 2 || high.length !== 2) return null;
  return [[Math.min(...low), Math.max(...low)], [Math.min(...high), Math.max(...high)], [heights[0], heights[1]]];
}

/** The ends of the wall with this shape, or null when it is not one that a join writes. */
export function wallEnds(entities: RoomEntities, shape: string, observed?: Set<string>): WallEnds | null {
  const read = reader(entities, observed), replaced = new Set<string>(), bodies: unknown[] = [];
  for (const item of list(read(shape, 'IFCPRODUCTDEFINITIONSHAPE')?.('Representations'))) {
    const path = ref(item), representation = read(path, 'IFCSHAPEREPRESENTATION');
    if (path === null || !representation) return null;
    const identifier = representation('RepresentationIdentifier');
    if (identifier === 'Axis') replaced.add(path);
    else if (identifier === 'Body') bodies.push(...list(representation('Items')));
  }
  const solid = bodies.length === 1 ? read(bodies[0], 'IFCEXTRUDEDAREASOLID') : null;
  if (!solid) return null;
  const position = solid('Position'), at = read(position, 'IFCAXIS2PLACEMENT3D');
  const inFrame = absent(position) || (!!at && !!point(read, at('Location'), 3)?.every(value => value === 0)
    && isDefault(read, at('Axis'), [0, 0, 1]) && isDefault(read, at('RefDirection'), [1, 0, 0]));
  const profile = ref(solid('SweptArea')), outline = inFrame && edges(read, profile);
  if (!profile || !outline) return null;
  const [low, high, across] = outline;
  replaced.add(profile);
  return { replaced, across, along: [Math.max(low[0], high[0]), Math.min(low[1], high[1])] };
}

/** Whether the wall still has the faces it had, and `opening`, placed in the wall at `placement`, is between its ends. */
export function fitsBetweenEnds(
  entities: RoomEntities, ends: WallEnds, faces: Span, opening: string, placement: string, observed: Set<string>,
  lengthUnitScale: unknown,
): boolean {
  const thickness = faces[1] - faces[0];
  if (!faces.every((face, i) => Math.abs(face - ends.across[i]) <= thickness * FACE_ROUNDING)) return false;
  const read = reader(entities, observed), element = read(opening, 'IFCOPENINGELEMENT');
  const local = read(element?.('ObjectPlacement'), 'IFCLOCALPLACEMENT');
  const shape = ref(element?.('Representation')), at = read(local?.('RelativePlacement'), 'IFCAXIS2PLACEMENT3D');
  if (!shape || !at || ref(local?.('PlacementRelTo')) !== placement || !isDefault(read, at('RefDirection'), [1, 0, 0])) return false;
  const start = point(read, at('Location'), 3)?.[0], cut = wallEnds(entities, shape, observed)?.along;
  if (start === undefined || !cut) return false;
  // With no reliable metres-per-unit scale, require a fit without any allowance.
  const slack = typeof lengthUnitScale === 'number' && Number.isFinite(lengthUnitScale) && lengthUnitScale > 0
    ? END_TOLERANCE_METRES / lengthUnitScale : 0;
  // Adding the allowance to a rounded end can land one floating-point step short of the opening.
  const roundoff = Number.EPSILON * Math.max(Math.abs(start), Math.abs(cut[0]), Math.abs(cut[1]));
  return start + cut[0] >= ends.along[0] - slack - roundoff && start + cut[1] <= ends.along[1] + slack + roundoff;
}
