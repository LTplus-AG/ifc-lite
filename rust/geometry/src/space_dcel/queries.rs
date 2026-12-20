// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Read-only geometric and topological queries on a [`SpacePlate`]: room
//! iteration, outline/area extraction, wall-thickness offset outlines, hit
//! testing, and vertical plane height setters.

use super::arrangement::ENDPOINT_TOLERANCE;
use super::geom2d::{
    edges_inside, is_simple_polygon, line_intersection, no_new_contacts, point_in_or_on_polygon,
    point_in_polygon, polygon_area, representative_point,
};
use super::{FaceId, FacePatch, HalfEdgeId, SpacePlate, VertexId, EPS};

impl SpacePlate {
    /// The face on the far side of `edge` — its twin's face. O(1). This is
    /// the "who's my neighbour across this wall" query the UX leans on.
    pub fn neighbor_across(&self, edge: HalfEdgeId) -> Option<FaceId> {
        let he = self.half_edges.get(edge.0 as usize)?;
        if !he.alive {
            return None;
        }
        Some(self.half_edges[he.twin.0 as usize].face)
    }

    /// Every live interior (room) face. In the FACE-BASED build (`wall_rects`
    /// non-empty) a bounded face is a room only if it's a gap between walls — its
    /// centroid lies outside every wall rectangle, so wall interiors and junction
    /// overlaps are excluded.
    pub fn rooms(&self) -> impl Iterator<Item = FaceId> + '_ {
        (0..self.faces.len())
            .map(|i| FaceId(i as u32))
            .filter(move |f| {
                let face = &self.faces[f.0 as usize];
                face.alive && face.is_room
            })
    }

    /// Geometric gap test used ONCE at build to classify face-based rooms: a
    /// bounded face is a gap (room) when its representative interior point is
    /// not inside any wall rectangle. True for the centreline build (no
    /// `wall_rects`). Not used after build — `Face::is_room` is the
    /// carried-through source of truth.
    pub(super) fn is_gap_face(&self, face: FaceId) -> bool {
        if self.wall_rects.is_empty() {
            return true;
        }
        let outline = self.face_outline(face);
        if outline.len() < 3 {
            return false;
        }
        let Some(inside) = representative_point(&outline) else {
            return false;
        };
        !self.wall_rects.iter().any(|r| point_in_polygon(inside, r))
    }

    /// CCW outline of a face (no repeated closing vertex).
    pub fn face_outline(&self, face: FaceId) -> Vec<[f64; 2]> {
        self.face_half_edges(face)
            .map(|h| self.vertices[self.half_edges[h.0 as usize].origin.0 as usize].pos)
            .collect()
    }

    /// Absolute area of a face.
    pub fn face_area(&self, face: FaceId) -> f64 {
        self.signed_area_of_cycle(&self.face_half_edges(face).collect::<Vec<_>>()).abs()
    }

    /// The room's outline offset to a wall **boundary face** rather than the
    /// centreline: each boundary edge is moved perpendicular by its own wall's
    /// half-thickness — inward for the net (inner) face, outward for the gross
    /// (outer) face — then adjacent offset lines are re-intersected for the
    /// corners.
    ///
    /// An edge shared with another room is pinned to the centreline in
    /// **outward** mode so it can't push into the neighbour. Falls back to the
    /// unchanged centreline outline when no offset applies, a corner is
    /// degenerate, or an inset would invert, cross itself or leave the room.
    pub fn net_outline(&self, face: FaceId, inset: bool) -> Vec<[f64; 2]> {
        let centre = self.face_outline(face);
        let n = centre.len();
        if n < 3 {
            return centre;
        }
        let cycle: Vec<HalfEdgeId> = self.face_half_edges(face).collect();
        if cycle.len() != n {
            return centre;
        }
        let sign = if inset { 1.0 } else { -1.0 };
        let mut lines: Vec<Line> = Vec::with_capacity(n);
        for i in 0..n {
            let mut half = self.half_edges[cycle[i].0 as usize].half_thickness;
            // Outward: a shared (room↔room) edge would overlap the neighbour, so pin it.
            if !inset {
                if let Some(nbr) = self.neighbor_across(cycle[i]) {
                    if !self.faces[nbr.0 as usize].is_outer {
                        half = 0.0;
                    }
                }
            }
            // Inward normal of a CCW outline is to the left of a→b.
            let Some(line) = shifted_line(centre[i], centre[(i + 1) % n], sign * half) else {
                return centre;
            };
            lines.push(line);
        }
        /// Foot of the perpendicular from `q` onto the line `(p, d)` (`d` unit).
        fn project(q: [f64; 2], p: [f64; 2], d: [f64; 2]) -> [f64; 2] {
            let t = (q[0] - p[0]) * d[0] + (q[1] - p[1]) * d[1];
            [p[0] + t * d[0], p[1] + t * d[1]]
        }
        let mut verts: Vec<[f64; 2]> = Vec::with_capacity(n + 2);
        let mut caps = Vec::new();
        for i in 0..n {
            let pj = (i + n - 1) % n;
            let (pp, pd) = lines[pj];
            let (cp, cd) = lines[i];
            // A wall ending free inside a room is a spur: two antiparallel twin
            // half-edges meeting at the tip need a two-vertex square end cap.
            let is_spur = self.half_edges[cycle[pj].0 as usize].twin == cycle[i];
            if is_spur {
                let half = self.half_edges[cycle[pj].0 as usize]
                    .half_thickness
                    .max(self.half_edges[cycle[i].0 as usize].half_thickness);
                let tip = [
                    centre[i][0] + sign * half * pd[0],
                    centre[i][1] + sign * half * pd[1],
                ];
                verts.push(project(tip, pp, pd));
                // Both vertices came from the same centreline tip.
                caps.push(verts.len());
                verts.push(project(tip, cp, cd));
                continue;
            }
            verts.push(meet(lines[pj], lines[i]).unwrap_or_else(|| project(centre[i], cp, cd)));
        }
        if verts.iter().any(|v| !v[0].is_finite() || !v[1].is_finite()) {
            return centre;
        }
        // An inset deeper than the room's half-width turns it inside out
        // (#14048): mirrored on one axis it winds the other way, on both it
        // keeps its winding but every wall runs backwards. A single reversed
        // edge is no inversion: a jog between walls of different thickness
        // legitimately runs back between the two faces.
        let (got, want) = (polygon_area(&verts), polygon_area(&centre));
        if got.abs() <= EPS || got * want < 0.0 {
            return centre;
        }
        if inset && got.abs() > want.abs() + 1e-6 {
            return centre;
        }
        if inset && !inset_fits(&centre, &verts, &lines, &caps) {
            return centre;
        }
        if !is_simple_polygon(&verts) {
            return centre;
        }
        verts
    }

    /// FACE-BASED boundary of a gap room: pushes every edge OUTWARD by
    /// `factor × the source wall's half-thickness`, then re-intersects corners.
    /// `factor = 0` → net; `1` → wall axis / centre line; `2` → gross outer face.
    ///
    /// Falls back to the un-offset net ring when the offset cannot be built;
    /// `try_gap_boundary` is the same computation with that case as `None`.
    pub fn gap_boundary(&self, face: FaceId, factor: f64) -> Vec<[f64; 2]> {
        self.try_gap_boundary(face, factor).unwrap_or_else(|| self.face_outline(face))
    }

    /// `gap_boundary` with failure as `None`.
    pub(super) fn try_gap_boundary(&self, face: FaceId, factor: f64) -> Option<Vec<[f64; 2]>> {
        let centre = self.face_outline(face);
        let n = centre.len();
        if n < 3 {
            return None;
        }
        if factor.abs() < EPS {
            return Some(centre);
        }
        let cycle: Vec<HalfEdgeId> = self.face_half_edges(face).collect();
        if cycle.len() != n {
            return None;
        }
        let mut lines: Vec<Line> = Vec::with_capacity(n);
        let mut disp: Vec<[f64; 2]> = Vec::with_capacity(n);
        let mut off_mag: Vec<f64> = Vec::with_capacity(n);
        for i in 0..n {
            let off = factor * self.half_edges[cycle[i].0 as usize].half_thickness;
            // Outward: to the right of a CCW edge.
            let line = shifted_line(centre[i], centre[(i + 1) % n], -off)?;
            let [ux, uy] = line.1;
            lines.push(line);
            disp.push([uy * off, -ux * off]);
            off_mag.push(off.abs());
        }
        const MITER_LIMIT: f64 = 4.0;
        let mut verts: Vec<[f64; 2]> = Vec::with_capacity(n);
        for i in 0..n {
            let pj = (i + n - 1) % n;
            let bevel = [
                centre[i][0] + 0.5 * (disp[pj][0] + disp[i][0]),
                centre[i][1] + 0.5 * (disp[pj][1] + disp[i][1]),
            ];
            let limit = MITER_LIMIT * off_mag[i].max(off_mag[pj]) + EPS;
            let pt = match meet(lines[pj], lines[i]) {
                Some(m) => {
                    let (ddx, ddy) = (m[0] - centre[i][0], m[1] - centre[i][1]);
                    if (ddx * ddx + ddy * ddy).sqrt() <= limit { m } else { bevel }
                }
                None => bevel,
            };
            verts.push(pt);
        }
        let net_area = polygon_area(&centre);
        let off_area = polygon_area(&verts);
        // A negative factor insets, and an inset past the half-width turns
        // the ring inside out: that is no boundary either (#14048).
        if verts.iter().any(|v| !v[0].is_finite() || !v[1].is_finite())
            || off_area.abs() <= EPS
            || off_area * net_area < 0.0
            || off_area.abs() > 4.0 * net_area.abs() + 25.0
            || (factor < 0.0
                && (!inset_fits(&centre, &verts, &lines, &[]) || !is_simple_polygon(&verts)))
        {
            return None;
        }
        Some(verts)
    }

    /// The bounding half-edges of a face paired with the IFC element each
    /// came from — the raw material for `IfcRelSpaceBoundary` at bake.
    pub fn bounding_elements(&self, face: FaceId) -> Vec<(HalfEdgeId, Option<u32>)> {
        self.face_half_edges(face)
            .map(|h| (h, self.half_edges[h.0 as usize].source_element))
            .collect()
    }

    /// Set the floor / ceiling planes of a face (the vertical dimension that
    /// turns a 2D face into a prismatic space at bake).
    pub fn set_face_height(
        &mut self,
        face: FaceId,
        floor_z: f64,
        ceiling_z: f64,
        non_planar_ceiling: bool,
    ) {
        if let Some(f) = self.faces.get_mut(face.0 as usize) {
            f.floor_z = floor_z;
            f.ceiling_z = ceiling_z;
            f.non_planar_ceiling = non_planar_ceiling;
        }
    }

    pub fn vertex_position(&self, v: VertexId) -> Option<[f64; 2]> {
        self.vertices.get(v.0 as usize).filter(|v| v.alive).map(|v| v.pos)
    }

    /// Count of live rooms — handy for tests / UI summaries.
    pub fn room_count(&self) -> usize {
        self.rooms().count()
    }

    /// Nearest live vertex to `(x, y)` within `tol`, for hit-testing a drag
    /// target from the TS side. Linear scan — a floor plate is small.
    pub fn find_vertex_near(&self, x: f64, y: f64, tol: f64) -> Option<VertexId> {
        // Squaring would turn a negative tolerance into a positive radius.
        if tol.is_nan() || tol < 0.0 {
            return None;
        }
        let tol2 = tol * tol;
        let mut best: Option<(VertexId, f64)> = None;
        for (i, vtx) in self.vertices.iter().enumerate() {
            if !vtx.alive {
                continue;
            }
            let (dx, dy) = (vtx.pos[0] - x, vtx.pos[1] - y);
            let d2 = dx * dx + dy * dy;
            if d2 <= tol2 && best.map(|(_, b)| d2 < b).unwrap_or(true) {
                best = Some((VertexId(i as u32), d2));
            }
        }
        best.map(|(v, _)| v)
    }

    /// Snapshot every live room as a patch (outline + area + simple flag) —
    /// for bulk render or seeding a fresh TS mirror after a rebuild.
    pub fn room_patches(&self) -> Vec<FacePatch> {
        self.rooms().map(|f| self.face_patch(f)).collect()
    }
}

/// A line as (point, unit direction).
type Line = ([f64; 2], [f64; 2]);

/// The line through `a`→`b` moved `left` to its left (negative: right);
/// `None` for a degenerate edge.
fn shifted_line(a: [f64; 2], b: [f64; 2], left: f64) -> Option<Line> {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let l = (dx * dx + dy * dy).sqrt();
    if l < EPS {
        return None;
    }
    let (ux, uy) = (dx / l, dy / l);
    Some(([a[0] - uy * left, a[1] + ux * left], [ux, uy]))
}

/// Spur caps add extra vertices, so only compare directions when each
/// line still maps to one edge. Containment and contact checks apply to both.
fn inset_fits(centre: &[[f64; 2]], verts: &[[f64; 2]], lines: &[Line], caps: &[usize]) -> bool {
    (!caps.is_empty() || !all_runs_reversed(verts, lines))
        && verts.iter().all(|&p| point_in_or_on_polygon(p, centre))
        && no_new_contacts(centre, verts, caps)
        && edges_inside(centre, verts)
}

/// Compare the ends of each straight wall, including runs across the ring
/// seam. A split at a thickness change can leave a forward fragment even
/// when both corners have passed one another. A short jog may still reverse
/// as long as another wall makes genuine forward progress.
fn all_runs_reversed(verts: &[[f64; 2]], lines: &[Line]) -> bool {
    let n = verts.len();
    let turn = |i: usize| {
        let a = lines[(i + n - 1) % n].1;
        let b = lines[i].1;
        (a[0] - b[0]).hypot(a[1] - b[1]) > EPS
    };
    let Some(first) = (0..n).find(|&i| turn(i)) else {
        return true;
    };
    let mut start = first;
    for step in 1..=n {
        let end = (first + step) % n;
        if !turn(end) {
            continue;
        }
        let (p, q, d) = (verts[start], verts[end], lines[start].1);
        let along = (q[0] - p[0]) * d[0] + (q[1] - p[1]) * d[1];
        // Ignore forward motion inside the adjoining edges' endpoint windows.
        let prev = verts[(start + n - 1) % n];
        let next = verts[(end + 1) % n];
        let before = (p[0] - prev[0]).hypot(p[1] - prev[1]);
        let after = (q[0] - next[0]).hypot(q[1] - next[1]);
        if along > ENDPOINT_TOLERANCE * before.max(after) {
            return false;
        }
        start = end;
    }
    true
}

/// Where two lines cross; `None` when parallel.
fn meet((pp, pd): Line, (cp, cd): Line) -> Option<[f64; 2]> {
    line_intersection(pp, [pp[0] + pd[0], pp[1] + pd[1]], cp, [cp[0] + cd[0], cp[1] + cd[1]])
}
