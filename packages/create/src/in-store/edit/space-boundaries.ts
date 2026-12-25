/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities } from '@ifc-lite/data';
import type { StoreEditor } from '@ifc-lite/mutations';
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { readRelationAttributes } from './placement-core.js';
import { getModelLengthUnitScale } from './length-unit-scale.js';
import { connectionCorners, moveConnection } from './connection-surface.js';
import { refToken } from '../copy-frame.js';
import { extractWallAxisFromSource } from '../extract-walls-footprint.js';
import { applyFrame, IDENTITY_FRAME3, placementRelativeTo, refId, type Frame3, type Vec3 } from '../host-geometry-frame.js';
import { storeyPlacementChain } from '../placement-frame.js';
import { pointInPolygon } from '../polygon-2d.js';
import { AnchorEntityReader } from '../resolve-anchor.js';
import { asRef } from '../style-entity-reader.js';
import type { Pt } from '../room-layout-core.js';

/** The rooms that became one, on the plan of their storey in metres, by the axes of their walls. */
export interface MergedArea { storeyId: number; into: number; before: readonly (readonly Pt[])[]; after: readonly Pt[] }

const NAME = 2, DESCRIPTION = 3, SPACE = 4, ELEMENT = 5, GEOMETRY = 6, KIND = 7, SIDE = 8, PARENT = 9, CORRESPONDING = 10, PLACEMENT = 5;
const BOUNDARIES = ['IFCRELSPACEBOUNDARY', 'IFCRELSPACEBOUNDARY1STLEVEL', 'IFCRELSPACEBOUNDARY2NDLEVEL'];
const WALLS = new Set(['IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCWALLELEMENTEDCASE']);
/** What only the merged rooms have is between them if it is inside the building: it can also be in an outer wall of both. */
const PASSAGES = new Set(['IFCDOOR', 'IFCDOORSTANDARDCASE', 'IFCWINDOW', 'IFCWINDOWSTANDARDCASE', 'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVIRTUALELEMENT']);
/** What stands between two rooms, so its surface where the edge was is enough. The face of a column can be there too. */
const DIVIDERS = new Set([...WALLS, ...PASSAGES, 'IFCCURTAINWALL']);
/** In metres: how far a wall axis may be from the edge of the layout made from it, and a wall face from that edge. */
const AXIS_REACH = 0.2, FACE_REACH = 0.5;

type Edge = readonly [Pt, Pt];
interface Boundary { id: number; type: string; attrs: unknown[]; space: number; element: number | null; group: MergedArea | undefined }

const edgesOf = (ring: readonly Pt[]): Edge[] => ring.map((point, i) => [point, ring[(i + 1) % ring.length]]);
const between = ([a, b]: Edge, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const lengthOf = ([a, b]: Edge) => Math.hypot(b[0] - a[0], b[1] - a[1]);
function distanceTo(edges: readonly Edge[], [x, y]: Pt): number {
  return Math.min(Infinity, ...edges.map(edge => {
    const [[ax, ay], [bx, by]] = edge, length = lengthOf(edge) || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length ** 2));
    const [px, py] = between(edge, t);
    return Math.hypot(x - px, y - py);
  }));
}
/** `edge` cut at each of the `corners` that lies on it. */
function cutAt(edge: Edge, corners: readonly Pt[]): Edge[] {
  const [[ax, ay], [bx, by]] = edge, length = lengthOf(edge);
  if (length < 1e-6) return [];
  const stops = corners.filter(corner => distanceTo([edge], corner) < 1e-3)
    .map(([x, y]) => ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length).filter(at => at > 1e-3 && at < length - 1e-3);
  const all = [0, ...stops.sort((a, b) => a - b), length].map(at => between(edge, at / length));
  return all.slice(1).map((end, i): Edge => [all[i], end]);
}
/** What the merge took away of the edges: it was an outline and is inside the new one. An edge can stay in part. */
function removedEdges({ before, after }: MergedArea): Edge[] {
  const outline = edgesOf(after);
  return before.flatMap(edgesOf).flatMap(edge => cutAt(edge, after)).filter(edge => {
    const middle = between(edge, 0.5);
    return pointInPolygon(middle[0], middle[1], after) && distanceTo(outline, middle) > 1e-3;
  });
}
/** Whether a wall and one of the edges are on one line, beside each other for more than `reach`. */
function runsAlong(wall: Edge, edges: readonly Edge[], reach = AXIS_REACH): boolean {
  const length = lengthOf(wall);
  if (length < 1e-6) return false;
  const [x, y] = [(wall[1][0] - wall[0][0]) / length, (wall[1][1] - wall[0][1]) / length];
  return edges.some(edge => {
    const [from, to] = edge.map(p => ({ along: (p[0] - wall[0][0]) * x + (p[1] - wall[0][1]) * y, off: Math.abs((p[1] - wall[0][1]) * x - (p[0] - wall[0][0]) * y) }));
    const overlap = Math.min(length, Math.max(from.along, to.along)) - Math.max(0, Math.min(from.along, to.along));
    return Math.max(from.off, to.off) <= AXIS_REACH && overlap > Math.min(reach, lengthOf(edge) / 2, length / 2);
  });
}
/** The line of a standing surface on the plan; null for a floor or a ceiling. */
function lineOf(points: readonly Vec3[]): Edge | null {
  let line: Edge | null = null;
  for (const a of points) for (const b of points) {
    const edge: Edge = [[a[0], a[1]], [b[0], b[1]]];
    if (!line || lengthOf(edge) > lengthOf(line)) line = edge;
  }
  if (!line || lengthOf(line) < 1e-3) return null;
  const [[ax, ay], [bx, by]] = line, length = lengthOf(line);
  return points.every(([px, py]) => Math.abs((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / length < 0.01) ? line : null;
}

/**
 * Before merged rooms are removed, give their space boundaries to the room that takes over their area (#14972). A
 * boundary between the rooms that became one goes, on both sides. Where the file does not show that it is between
 * them, it stays: the room then names an element that stands in it, which loses nothing.
 *
 * It is between them when its counterpart belongs to the other room, when its surface or the axis of its wall lies
 * where the layout lost an edge and has none now, or when it is an internal door, window or opening of these rooms only.
 */
export function moveSpaceBoundaries(dataStore: IfcDataStore, editor: StoreEditor, merged: ReadonlyMap<number, MergedArea>): void {
  if (merged.size === 0) return;
  const view = editor.getMutationView(), reader = new AnchorEntityReader(dataStore, view);
  const groups = new Map([...merged.values()].map(area => [area.into, area]));
  const all = new Map([...iterateEffectiveEntities(dataStore, view, BOUNDARIES)].flatMap(({ expressId: id, type }): [number, Boundary][] => {
    const attrs = readRelationAttributes(dataStore, view, editor, id), space = asRef(attrs?.[SPACE]);
    // A deleted room can leave its boundaries behind. They say nothing about what is between the others.
    return attrs && space !== null && !view.isDeleted(space) ? [[id, { id, type: type.toUpperCase(), attrs, space, element: asRef(attrs[ELEMENT]), group: merged.get(space) ?? groups.get(space) }]] : [];
  }));
  const touched = [...all.values()].filter(({ group }) => group);
  if (touched.length === 0) return;

  const spacesAt = new Map<number, Set<number>>(), pairs: [Boundary, Boundary][] = [];
  for (const boundary of all.values()) {
    const { element, space, attrs } = boundary, other = all.get(asRef(attrs[CORRESPONDING]) ?? 0);
    if (element !== null) spacesAt.set(element, (spacesAt.get(element) ?? new Set()).add(space));
    if (other) pairs.push([boundary, other]);
  }
  const placementOf = (space: number) => refId(reader.entity(space)?.attributes[PLACEMENT]);
  const frameIn = (space: number, reference: number | null): Frame3 | null => {
    const placement = placementOf(space);
    if (placement === reference) return IDENTITY_FRAME3;
    return placement === null || reference === null ? null : placementRelativeTo(reader, placement, reference);
  };
  const scale = getModelLengthUnitScale(dataStore), extractor = new EntityExtractor(dataStore.source);
  const axes = new Map<number, Edge | null>();
  const axisOf = (wall: number, storeyId: number): Edge | null => {
    let axis = axes.get(wall);
    if (axis === undefined) {
      const { segment } = WALLS.has(reader.entity(wall)?.type.toUpperCase() ?? '')
        ? extractWallAxisFromSource(dataStore, extractor, view, wall, storeyPlacementChain(dataStore, extractor, view, storeyId), () => {}) : { segment: null };
      axes.set(wall, axis = segment && [[segment.a[0] * scale, segment.a[1] * scale], [segment.b[0] * scale, segment.b[1] * scale]]);
    }
    return axis;
  };
  const removed = new Map([...groups.values()].map(area => [area, removedEdges(area)]));
  const isBetween = ({ attrs, space, element, group }: Boundary): boolean => {
    const area = group!, lost = removed.get(area)!, kept = edgesOf(area.after);
    const at = element === null ? [] : [...spacesAt.get(element)!], ours = at.filter(id => id === area.into || merged.get(id) === area);
    const axis = element === null ? null : axisOf(element, area.storeyId), onAxis = axis !== null && runsAlong(axis, lost);
    // A wall no part of which is on an edge the room still has is between the rooms, however far its face is from the axis.
    if (axis && onAxis && !runsAlong(axis, kept, 1e-3)) return true;
    const connection = asRef(attrs[GEOMETRY]), points = connection === null ? null : connectionCorners(reader, connection);
    const frame = points && frameIn(space, reader.storeyPlacementId(area.storeyId));
    const divides = element === null || (axis === null && DIVIDERS.has(reader.entity(element)?.type.toUpperCase() ?? ''));
    if (points && frame && (divides || ours.length > 1 || onAxis)) {
      const line = lineOf(points.map(point => applyFrame(frame, point).map(value => value * scale) as Vec3));
      return line !== null && [0.1, 0.5, 0.9].map(t => between(line, t)).every(point => {
        const distance = distanceTo(lost, point);
        return distance <= FACE_REACH && distance < distanceTo(kept, point);
      });
    }
    if (axis) return onAxis && !runsAlong(axis, kept);
    return ours.length > 1 && ours.length === at.length && PASSAGES.has(reader.entity(element!)?.type.toUpperCase() ?? '')
      && String(attrs[SIDE]).includes('INTERNAL');
  };

  const gone = new Set(touched.filter(isBetween).map(({ id }) => id));
  for (const [a, b] of pairs) if (a.group && a.group === b.group && a.space !== b.space) { gone.add(a.id); gone.add(b.id); }

  // Without a surface, two records that agree in everything else say the same, and what refers to the one that goes
  // means the other. A different counterpart or parent makes them different parts.
  const same = new Map<number, number>();
  const meant = (reference: unknown): number | null => {
    let id = asRef(reference);
    while (id !== null && same.has(id)) id = same.get(id)!;
    return id === null || gone.has(id) ? null : id;
  };
  const facing = new Map<number, number[]>();
  for (const [from, to] of pairs) for (const [a, b] of [[from, to], [to, from]]) facing.set(a.id, [...facing.get(a.id) ?? [], b.id]);
  const keyOf = ({ id, type, attrs, element, group }: Boundary) => JSON.stringify([group!.into, type, attrs[NAME] ?? null, attrs[DESCRIPTION] ?? null, element,
    attrs[KIND], attrs[SIDE], meant(attrs[PARENT]), [...new Set((facing.get(id) ?? []).map(meant))].filter(other => other !== null).sort()]);
  // Those of the remaining room come first, so they are the ones that stay.
  const plain = touched.filter(({ id, attrs }) => !gone.has(id) && asRef(attrs[GEOMETRY]) === null)
    .sort((a, b) => Number(merged.has(a.space)) - Number(merged.has(b.space)));
  for (let found = true; found;) {
    found = false;
    const listed = new Map<string, number>();
    for (const boundary of plain) if (!same.has(boundary.id)) {
      const key = keyOf(boundary), first = listed.get(key);
      if (first === undefined) listed.set(key, boundary.id);
      else if (merged.has(boundary.space)) { same.set(boundary.id, first); found = true; }
    }
  }

  const dropped = (id: number) => gone.has(id) || same.has(id);
  for (const { id, attrs } of all.values()) if (!dropped(id)) for (const slot of [PARENT, CORRESPONDING]) {
    const named = asRef(attrs[slot]), now = meant(named);
    if (named !== now) editor.setPositionalAttribute(id, slot, now === null ? null : refToken(now));
  }
  for (const id of [...gone, ...same.keys()]) editor.removeEntity(id);
  for (const { id, attrs, space, group } of touched) {
    if (dropped(id) || !merged.has(space)) continue;
    editor.setPositionalAttribute(id, SPACE, refToken(group!.into));
    const connection = asRef(attrs[GEOMETRY]);
    if (connection === null) continue;
    const frame = frameIn(space, placementOf(group!.into));
    if (frame && isIdentity(frame)) continue;
    editor.setPositionalAttribute(id, GEOMETRY, frame && moveConnection(reader, editor, connection, frame));
  }
}

const isIdentity = (frame: Frame3) => (['o', 'x', 'y', 'z'] as const).every(axis => frame[axis].every((value, i) => Math.abs(value - IDENTITY_FRAME3[axis][i]) < 1e-9));
