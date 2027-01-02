/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The body of an element as its IFC records describe it, in the frame the model
 * is drawn in (#14903). A model rebuilt from a shared room has the records of
 * what was added in the room, but no IFC file for the wasm mesher.
 *
 * Reads what the in-store builders write: extrusions and pipes along a
 * polyline, also inside mapped items. Anything else has no body here, so an
 * element is drawn whole or not at all.
 */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { Vec2 } from '@/lib/snap/types';
import { signedArea2, triangulateOutline } from '@/lib/commands/modeling/ghost-shapes.js';
import {
  applyFrame, axis2d, axis3d, composeFrame, IDENTITY_FRAME3, num, placementRelativeTo, pointOf, refId, unit, vec3,
  type Frame3, type GeometryEntityReader, type Vec3,
} from '../../../../../packages/create/src/in-store/host-geometry-frame.js';
import { AnchorEntityReader } from '../../../../../packages/create/src/in-store/resolve-anchor.js';
import { mappedItemFrame } from '../../../../../packages/create/src/in-store/resolve-host.js';
import type { CutBox } from './cut-mesh.js';
import { storeyAuthoringFrame, storeyLocalToModelPlan } from './storey-authoring-frame.js';

/** A triangle and a direction that points out of the body there. */
export interface BodyFace { tri: Vec3[]; out: Vec3 }

/** `ring` in the XY plane of `frame`, moved along `along` (both in that frame, native units). */
interface Prism { frame: Frame3; ring: Vec2[]; along: Vec3; rectangle: boolean; /** Not a simpler stand-in for a round, hollow or rolled section. */ exact: boolean }

const CIRCLE_POINTS = 16;
/** More items than this is not something a tool here writes. */
const MAX_ITEMS = 2_000;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const circle = (radius: number): Vec2[] => Array.from({ length: CIRCLE_POINTS }, (_, i) => {
  const angle = (2 * Math.PI * i) / CIRCLE_POINTS;
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
});

const rectangle = (x: number | null, y: number | null): Vec2[] | null => x !== null && y !== null && x > 0 && y > 0
  ? [[-x / 2, -y / 2], [x / 2, -y / 2], [x / 2, y / 2], [-x / 2, y / 2]] : null;

export class RecordBodies {
  private readonly reader: AnchorEntityReader;

  constructor(
    private readonly store: IfcDataStore,
    private readonly view: MutablePropertyView,
    private readonly coordinateInfo: CoordinateInfo | undefined,
  ) {
    this.reader = new AnchorEntityReader(store, view);
  }

  /** Its class, or null when it was deleted or has no record. */
  typeOf(productId: number): string | null {
    return this.reader.entity(productId)?.type ?? null;
  }

  /** The surface of `productId`, which stands on `storeyId`, or null when it has no body that is read here. */
  faces(productId: number, storeyId: number): BodyFace[] | null {
    const prisms = this.prisms(productId), at = prisms && this.toRender(productId, storeyId);
    if (!prisms || !at) return null;
    const faces = prisms.flatMap((prism) => prismFaces(prism, at));
    return faces.length > 0 ? faces : null;
  }

  /** Whether `faces` is the body itself, not a simpler stand-in for it. */
  isExact(productId: number): boolean {
    return this.prisms(productId)?.every(({ exact }) => exact) ?? false;
  }

  /** Where its placement stands, or null when that is not read. */
  originOf(productId: number, storeyId: number): Vec3 | null {
    return this.toRender(productId, storeyId)?.([0, 0, 0]) ?? null;
  }

  /** Compare the local placement with the original records. A half turn of
   * a centred wall leaves even its exact footprint unchanged. */
  recordedPlacement(productId: number, storeyId: number): { yaw: number; unchangedId: number | null } | null {
    const storey = this.reader.storeyPlacementId(storeyId);
    if (storey === null) return null;
    const original: GeometryEntityReader = { entity: id => this.view.readNewEntity(id) ?? this.store.sharedFile?.records.get(id) ?? null };
    const id = refId(original.entity(productId)?.attributes[5]), current = refId(this.reader.entity(productId)?.attributes[5]);
    if (id === null || current === null) return null;
    const before = placementRelativeTo(original, id, storey), now = placementRelativeTo(this.reader, current, storey);
    if (!before || !now || Math.abs(before.x[2]) > 1e-6 || Math.abs(now.x[2]) > 1e-6) return null;
    const yaw = Math.atan2(before.x[0] * now.x[1] - before.x[1] * now.x[0], before.x[0] * now.x[0] + before.x[1] * now.x[1]);
    return { yaw, unchangedId: id === current && yaw === 0 && before.o.every((n, i) => n === now.o[i]) ? id : null };
  }

  /** The element that `productId` is a part of. */
  wholeOf(productId: number): number | null {
    for (const id of this.reader.ids('IFCRELAGGREGATES')) {
      const attributes = this.reader.entity(id)?.attributes;
      if (Array.isArray(attributes?.[5]) && attributes[5].some((ref) => refId(ref) === productId)) return refId(attributes[4]);
    }
    return null;
  }

  /** The box that the opening `productId` cuts, or null when it is not one box. */
  box(productId: number, storeyId: number): CutBox | null {
    const prisms = this.prisms(productId), at = prisms && this.toRender(productId, storeyId);
    if (!at || prisms?.length !== 1 || !prisms[0].rectangle) return null;
    const { frame, ring, along } = prisms[0];
    if (Math.hypot(along[0], along[1]) > 1e-6 * Math.abs(along[2])) return null;
    const point = ([x, y]: Vec2, z = 0) => at(applyFrame(frame, [x, y, z]));
    const corner = point(ring[0]);
    return { corner, edges: [sub(point(ring[1]), corner), sub(point(ring[3]), corner), sub(point(ring[0], along[2]), corner)] };
  }

  /** The openings that cut `hostId`. */
  openingsOf(hostId: number): number[] {
    const openings: number[] = [];
    for (const id of this.reader.ids('IFCRELVOIDSELEMENT')) {
      const relation = this.reader.entity(id), opening = relation && refId(relation.attributes[5]);
      if (relation && opening && refId(relation.attributes[4]) === hostId && this.reader.entity(opening)) openings.push(opening);
    }
    return openings;
  }

  /** From the frame of the product, in native units, to where the model is drawn. */
  private toRender(productId: number, storeyId: number): ((point: Vec3) => Vec3) | null {
    const placement = refId(this.reader.entity(productId)?.attributes[5]), storey = this.reader.storeyPlacementId(storeyId);
    const own = placement !== null && storey !== null ? placementRelativeTo(this.reader, placement, storey) : null;
    const frame = storeyAuthoringFrame(this.store, storeyId, this.coordinateInfo, this.view);
    const { elevation } = frame, scale = this.store.lengthUnitScale ?? 1;
    if (!own || frame.unavailable || elevation === undefined) return null;
    return (point) => {
      const [x, y, z] = applyFrame(own, point);
      const plan = storeyLocalToModelPlan(frame, [x * scale, y * scale]);
      return [plan[0], elevation + z * scale, -plan[1]];
    };
  }

  private prisms(productId: number): Prism[] | null {
    const shape = refId(this.reader.entity(productId)?.attributes[6]);
    const representations = shape === null ? null : this.reader.entity(shape)?.attributes[2];
    if (!Array.isArray(representations)) return null;
    const items: { id: number | null; frame: Frame3 }[] = [];
    for (const ref of representations) {
      const id = refId(ref), representation = id === null ? null : this.reader.entity(id);
      if (!representation) return null;
      if (String(representation.attributes[1]).toLowerCase() !== 'body') continue;
      if (!Array.isArray(representation.attributes[3])) return null;
      for (const item of representation.attributes[3]) items.push({ id: refId(item), frame: IDENTITY_FRAME3 });
    }
    const prisms: Prism[] = [];
    // Mapped items add to the list while it is read.
    for (let i = 0; i < items.length; i++) {
      const { id, frame } = items[i], item = id === null ? null : this.reader.entity(id);
      if (!item || i >= MAX_ITEMS) return null;
      const type = item.type.toUpperCase();
      if (type === 'IFCMAPPEDITEM') {
        const mapped = mappedItemFrame(this.reader, item.attributes);
        if (!mapped) return null;
        for (const inner of mapped.items) items.push({ id: inner, frame: composeFrame(frame, mapped.frame) });
        continue;
      }
      const read = type === 'IFCEXTRUDEDAREASOLID' ? this.extrusion(item.attributes, frame)
        : type === 'IFCSWEPTDISKSOLID' ? this.pipe(item.attributes, frame) : null;
      if (!read) return null;
      prisms.push(...read);
    }
    return prisms;
  }

  private extrusion(attributes: readonly unknown[], outer: Frame3): Prism[] | null {
    const profile = refId(attributes[0]), section = profile === null ? null : this.section(profile);
    const position = axis3d(this.reader, attributes[1]), depth = num(attributes[3]);
    const direction = pointOf(this.reader, attributes[2], 'IFCDIRECTION'), along = direction && unit(direction);
    if (!section || !position || !along || depth === null || !(depth > 0)) return null;
    return [{ ...section, frame: composeFrame(outer, position), along: [along[0] * depth, along[1] * depth, along[2] * depth] }];
  }

  /** One straight piece per part of the line that the disk follows. */
  private pipe(attributes: readonly unknown[], outer: Frame3): Prism[] | null {
    const line = refId(attributes[0]), directrix = line === null ? null : this.reader.entity(line), radius = num(attributes[1]);
    if (directrix?.type.toUpperCase() !== 'IFCPOLYLINE' || !Array.isArray(directrix.attributes[0]) || radius === null || !(radius > 0)) return null;
    const points = directrix.attributes[0].map((ref) => pointOf(this.reader, ref)), pieces: Prism[] = [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (!a || !b) return null;
      const length = Math.hypot(...sub(b, a)), z = unit(sub(b, a));
      if (!z) continue;
      const x = unit(cross(Math.abs(z[2]) < 0.99 ? [0, 0, 1] : [1, 0, 0], z));
      if (!x) return null;
      pieces.push({ frame: composeFrame(outer, { o: a, x, y: cross(z, x), z }), ring: circle(radius), along: [0, 0, length], rectangle: false, exact: false });
    }
    return pieces;
  }

  /** The outer line of a profile. Rolled and hollow sections are drawn as their bounding box or full circle. */
  private section(profileId: number): Pick<Prism, 'ring' | 'rectangle' | 'exact'> | null {
    const profile = this.reader.entity(profileId);
    if (!profile) return null;
    const { attributes } = profile, type = profile.type.toUpperCase();
    if (type === 'IFCARBITRARYCLOSEDPROFILEDEF') {
      const ring = this.closedLine(attributes[2]);
      return ring && { ring, rectangle: false, exact: true };
    }
    const position = axis2d(this.reader, attributes[2]), a = num(attributes[3]), b = num(attributes[4]);
    let ring: Vec2[] | null = null;
    if (type === 'IFCCIRCLEPROFILEDEF' || type === 'IFCCIRCLEHOLLOWPROFILEDEF') ring = a !== null && a > 0 ? circle(a) : null;
    else if (type === 'IFCRECTANGLEPROFILEDEF' || type === 'IFCRECTANGLEHOLLOWPROFILEDEF' || type === 'IFCISHAPEPROFILEDEF') ring = rectangle(a, b);
    else if (/^IFC[LTUC]SHAPEPROFILEDEF$/.test(type)) ring = rectangle(b ?? a, a);
    if (!ring || !position) return null;
    const { o, x } = position;
    return {
      ring: ring.map(([u, v]) => [o[0] + x[0] * u - x[1] * v, o[1] + x[1] * u + x[0] * v]),
      rectangle: type === 'IFCRECTANGLEPROFILEDEF', exact: type === 'IFCRECTANGLEPROFILEDEF',
    };
  }

  /** The points of a closed polyline, each once. */
  private closedLine(ref: unknown): Vec2[] | null {
    const id = refId(ref), curve = id === null ? null : this.reader.entity(id), type = curve?.type.toUpperCase();
    let points: (Vec3 | null)[];
    if (curve && type === 'IFCPOLYLINE' && Array.isArray(curve.attributes[0])) {
      points = curve.attributes[0].map((point) => pointOf(this.reader, point, 'IFCCARTESIANPOINT', 2));
    } else if (curve && type === 'IFCINDEXEDPOLYCURVE' && (curve.attributes[1] === null || curve.attributes[1] === undefined)) {
      const list = refId(curve.attributes[0]), coordinates = list === null ? null : this.reader.entity(list)?.attributes[0];
      if (!Array.isArray(coordinates)) return null;
      points = coordinates.map((point) => vec3(point, 2));
    } else return null;
    const ring: Vec2[] = [];
    for (const point of points) {
      if (!point) return null;
      ring.push([point[0], point[1]]);
    }
    const first = ring[0], last = ring[ring.length - 1];
    if (ring.length > 1 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-9) ring.pop();
    return ring.length >= 3 ? ring : null;
  }
}

function prismFaces({ frame, ring, along }: Prism, at: (point: Vec3) => Vec3): BodyFace[] {
  const place = (point: Vec3) => at(applyFrame(frame, point)), zero = place([0, 0, 0]);
  const direction = (d: Vec3) => sub(place(d), zero);
  const bottom = ring.map(([x, y]) => place([x, y, 0])), top = ring.map(([x, y]) => place(add([x, y, 0], along)));
  const up = direction(along), down = direction([-along[0], -along[1], -along[2]]);
  const turn = signedArea2(ring) > 0 ? 1 : -1;
  const caps = triangulateOutline(ring);
  return [
    ...caps.map(([a, b, c]) => ({ tri: [bottom[a], bottom[b], bottom[c]], out: down })),
    ...caps.map(([a, b, c]) => ({ tri: [top[a], top[b], top[c]], out: up })),
    ...ring.flatMap((a, i) => {
      const j = (i + 1) % ring.length, b = ring[j];
      const out = direction([turn * (b[1] - a[1]), -turn * (b[0] - a[0]), 0]);
      return [{ tri: [bottom[i], bottom[j], top[j]], out }, { tri: [bottom[i], top[j], top[i]], out }];
    }),
  ];
}
