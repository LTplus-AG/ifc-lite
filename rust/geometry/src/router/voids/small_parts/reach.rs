// SPDX-License-Identifier: MPL-2.0
//! Decide which small components can safely bypass void cutting (#14427).

use super::{corners, corners_v3, mesh_point, shell, vertex_sets, CutterKind, VoidContext, SNAP_GRID};
use crate::kernel::broadphase::{tri_aabb, Bvh};
use crate::kernel::tritri::{tri_tri_intersection, TriTri};
use crate::math::geom2d::orientation;
use crate::router::voids::geom::point_outside_mesh_agreed;
use crate::router::voids::malformed_opening_repair::cutter_is_closed_manifold;
use crate::router::voids::strategy::triangle_intersects_inset_box;
use crate::{Mesh, Point3};

type Triangle = [[f64; 3]; 3];
type Bounds = ([f64; 3], [f64; 3]);

/// Component AABB in the host's local frame, using only its own vertices.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn bounds(mesh: &Mesh, part: &[u32]) -> Option<Bounds> {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for &index in part {
        let p = mesh_point(mesh, index)?;
        let coords = [p.x, p.y, p.z];
        for k in 0..3 {
            let v = coords[k];
            if !v.is_finite() {
                return None;
            }
            if v < lo[k] {
                lo[k] = v;
            }
            if v > hi[k] {
                hi[k] = v;
            }
        }
    }
    Some((lo, hi))
}

/// Lazily caches per-cutter manifold validation across components of one host,
/// and per-component triangle BVH across cutters.
pub(super) struct ReachChecker<'a> {
    context: &'a VoidContext,
    /// `0` = unchecked, `1` = invalid, `2` = valid closed manifold.
    solid_valid: Vec<u8>,
}

struct PartTarget<'b> {
    mesh: &'b Mesh,
    part: &'b [u32],
    extent: Bounds,
    tris: Vec<Triangle>,
    bvh: Option<Bvh>,
}

impl<'a> ReachChecker<'a> {
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn new(context: &'a VoidContext) -> Self {
        Self {
            context,
            solid_valid: vec![0; context.openings.len() + context.merged_openings.len()],
        }
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn misses_all(&mut self, mesh: &Mesh, part: &[u32]) -> bool {
        let Some(extent) = bounds(mesh, part) else {
            return false;
        };
        let mut target = PartTarget { mesh, part, extent, tris: Vec::new(), bvh: None };
        let context = self.context;
        let mut idx = 0usize;
        for slice in [context.openings.as_slice(), context.merged_openings.as_slice()] {
            for opening in slice {
                if self.reaches(idx, opening, &mut target) {
                    return false;
                }
                idx += 1;
            }
        }
        true
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn solid_is_valid(&mut self, idx: usize, solid: &Mesh) -> bool {
        match self.solid_valid[idx] {
            1 => return false,
            2 => return true,
            _ => {}
        }
        let valid = is_valid_solid(solid);
        self.solid_valid[idx] = if valid { 2 } else { 1 };
        valid
    }

    /// The inset bounds can rule out side contact. Overlap alone does not
    /// establish a cut. Parts thinner than two grid steps keep the start-face
    /// contact band.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn reaches(&mut self, idx: usize, opening: &CutterKind, target: &mut PartTarget<'_>) -> bool {
        let (lo, hi) = target.extent;
        let cutter = opening.cutter();
        let (wmin, wmax) = cutter.world_bounds();
        let mut min = [0.0; 3];
        let mut max = [0.0; 3];
        let mut band = [0.0; 3];
        for k in 0..3 {
            min[k] = wmin[k] - target.mesh.origin[k];
            max[k] = wmax[k] - target.mesh.origin[k];
            if !min[k].is_finite() || !max[k].is_finite() || min[k] >= max[k] {
                return true;
            }
            let step = if hi[k] - lo[k] > 2.0 * SNAP_GRID {
                SNAP_GRID
            } else {
                band[k] = SNAP_GRID;
                -SNAP_GRID
            };
            if hi[k] - step <= min[k] || lo[k] + step >= max[k] {
                return false;
            }
        }
        match cutter.mesh() {
            None => !misses_box(
                target.mesh,
                target.part,
                target.extent,
                (
                    [min[0] - band[0], min[1] - band[1], min[2] - band[2]],
                    [max[0] + band[0], max[1] + band[1], max[2] + band[2]],
                ),
            ),
            Some(solid) => !self.misses_solid(idx, target, solid, band),
        }
    }

    /// Intersect the actual surfaces in the host component's local frame,
    /// reusing the component's BVH across cutters.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn misses_solid(
        &mut self,
        idx: usize,
        target: &mut PartTarget<'_>,
        solid: &Mesh,
        band: [f64; 3],
    ) -> bool {
        if !self.solid_is_valid(idx, solid) {
            return false;
        }
        let inv_shift = [
            solid.origin[0] - target.mesh.origin[0],
            solid.origin[1] - target.mesh.origin[1],
            solid.origin[2] - target.mesh.origin[2],
        ];
        if !inv_shift[0].is_finite() || !inv_shift[1].is_finite() || !inv_shift[2].is_finite() {
            return false;
        }
        if target.bvh.is_none() {
            let Some(built) = build_part_bvh(target.mesh, target.part, &mut target.tris) else {
                return false;
            };
            target.bvh = Some(built);
        }
        let Some(tree) = target.bvh.as_ref() else {
            return false;
        };
        let triangles = &target.tris;
        let Some(first) = triangles.first() else {
            return false;
        };
        let probe_in_solid = Point3::new(
            first[0][0] - inv_shift[0], first[0][1] - inv_shift[1], first[0][2] - inv_shift[2],
        );
        if !point_outside_mesh_agreed(solid, probe_in_solid) {
            return false;
        }
        let mut hits = Vec::new();
        let mut may_enclose = false;
        for t in solid.indices.chunks_exact(3) {
            let Some([a, b, c]) = corners_v3(solid, t) else { return false };
            let face = [
                [a[0] + inv_shift[0], a[1] + inv_shift[1], a[2] + inv_shift[2]],
                [b[0] + inv_shift[0], b[1] + inv_shift[1], b[2] + inv_shift[2]],
                [c[0] + inv_shift[0], c[1] + inv_shift[1], c[2] + inv_shift[2]],
            ];
            let (mut lo, mut hi) = tri_aabb(&face);
            for k in 0..3 {
                lo[k] -= band[k];
                hi[k] += band[k];
            }
            hits.clear();
            tree.query(&(lo, hi), &mut hits);
            for &i in &hits {
                let tri = &triangles[i as usize];
                match tri_tri_intersection(tri, &face) {
                    TriTri::None if !near_flat_face(tri, &face, band) => {}
                    TriTri::Coplanar if separated_in_projection(tri, &face) => {}
                    _ => return false,
                }
            }
            may_enclose |= contains(target.extent, face[0]);
        }
        !may_enclose
            || outside_component(
                target.mesh, target.part, target.extent, solid,
                [-inv_shift[0], -inv_shift[1], -inv_shift[2]],
            )
    }
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn is_valid_solid(solid: &Mesh) -> bool {
    if solid.indices.is_empty() || !solid.indices.len().is_multiple_of(3) { return false; }
    for &v in &solid.positions { if !v.is_finite() { return false; } }
    let count = solid.vertex_count();
    for &i in &solid.indices { if i as usize >= count { return false; } }
    cutter_is_closed_manifold(solid)
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn build_part_bvh(mesh: &Mesh, part: &[u32], out: &mut Vec<Triangle>) -> Option<Bvh> {
    out.clear();
    out.reserve(part.len() / 3);
    for t in part.chunks_exact(3) { out.push(corners_v3(mesh, t)?); }
    (!out.is_empty()).then(|| Bvh::build(out))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn contains((lo, hi): Bounds, p: [f64; 3]) -> bool {
    lo[0] <= p[0] && p[0] <= hi[0]
        && lo[1] <= p[1] && p[1] <= hi[1]
        && lo[2] <= p[2] && p[2] <= hi[2]
}

/// The box may clip only empty space in a corner of the component's bounds.
/// Clipping actual triangles also detects a component wholly inside the box.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn misses_box(mesh: &Mesh, part: &[u32], extent: Bounds, (min, max): Bounds) -> bool {
    let (lower, upper) = (Point3::from(min), Point3::from(max));
    for t in part.chunks_exact(3) {
        let Some(points) = corners(mesh, t) else { return false };
        let mut outside = false;
        for k in 0..3 {
            let (p0, p1, p2) = (points[0][k], points[1][k], points[2][k]);
            if p0.max(p1).max(p2) < min[k] || p0.min(p1).min(p2) > max[k] {
                outside = true;
                break;
            }
        }
        if !outside && triangle_intersects_inset_box(points, lower, upper) {
            return false;
        }
    }
    if !contains(extent, min) || !contains(extent, max) { return true; }
    let mid = Point3::new(0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2]));
    point_outside_mesh_agreed(&shell(mesh, part), mid)
}

/// A multi-body cutter can have one disconnected shell inside the part. Probe
/// each shell separately, and count rays only against this component.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn outside_component(mesh: &Mesh, part: &[u32], extent: Bounds, solid: &Mesh, shift: [f64; 3]) -> bool {
    let mut bodies = vertex_sets(solid);
    let mut seen = vec![false; solid.vertex_count()];
    let component = shell(mesh, part);
    for &index in &solid.indices {
        let root = bodies.find(index) as usize;
        if seen[root] { continue; }
        seen[root] = true;
        let Some(point) = mesh_point(solid, index) else { return false };
        let probe = [point.x - shift[0], point.y - shift[1], point.z - shift[2]];
        if contains(extent, probe) && !point_outside_mesh_agreed(&component, Point3::from(probe)) {
            return false;
        }
    }
    true
}

/// The thin-axis allowance also applies to a cap of a mesh cutter. Project
/// only the portion of `tri` within `band[k]` of an axis-aligned cutter face.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn near_flat_face(tri: &Triangle, face: &Triangle, band: [f64; 3]) -> bool {
    for k in 0..3 {
        let limit = band[k];
        let plane = face[0][k];
        if limit == 0.0 || face[1][k] != plane || face[2][k] != plane {
            continue;
        }
        if (tri[0][k] - plane).abs() > limit
            && (tri[1][k] - plane).abs() > limit
            && (tri[2][k] - plane).abs() > limit
        {
            continue;
        }
        // The part spans at most two steps on this axis, so clipping by
        // `|p[k] - plane| <= limit` yields at most four vertices.
        let mut poly = [[0.0; 3]; 4];
        let mut len = 0usize;
        let mut prev = tri[2];
        for &p in tri {
            let a = prev[k] - plane;
            let b = p[k] - plane;
            let a_in = a.abs() <= limit;
            let b_in = b.abs() <= limit;
            if a_in != b_in && len < 4 {
                let bound = limit.copysign(if !a_in { a } else { b });
                let t = (bound - a) / (b - a);
                poly[len] = [
                    prev[0] + (p[0] - prev[0]) * t,
                    prev[1] + (p[1] - prev[1]) * t,
                    prev[2] + (p[2] - prev[2]) * t,
                ];
                poly[len][k] = plane;
                len += 1;
            }
            if b_in && len < 4 {
                let mut q = p;
                q[k] = plane;
                poly[len] = q;
                len += 1;
            }
            prev = p;
        }
        for i in 2..len {
            if !separated_in_projection(&[poly[0], poly[i - 1], poly[i]], face) {
                return true;
            }
        }
    }
    false
}

/// Strict separating-edge test in any coordinate plane projection.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn separated_in_projection(a: &Triangle, b: &Triangle) -> bool {
    separated_in_2d(a, b, 0, 1) || separated_in_2d(a, b, 1, 2) || separated_in_2d(a, b, 2, 0)
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn separated_in_2d(a: &Triangle, b: &Triangle, x: usize, y: usize) -> bool {
    let a2 = [[a[0][x], a[0][y]], [a[1][x], a[1][y]], [a[2][x], a[2][y]]];
    let b2 = [[b[0][x], b[0][y]], [b[1][x], b[1][y]], [b[2][x], b[2][y]]];
    has_separating_edge(&a2, &b2) || has_separating_edge(&b2, &a2)
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn has_separating_edge(left: &[[f64; 2]; 3], right: &[[f64; 2]; 3]) -> bool {
    for i in 0..3 {
        let p0 = left[i];
        let p1 = left[(i + 1) % 3];
        let inside = orientation(p0, p1, left[(i + 2) % 3]);
        if inside != 0
            && orientation(p0, p1, right[0]) == -inside
            && orientation(p0, p1, right[1]) == -inside
            && orientation(p0, p1, right[2]) == -inside
        {
            return true;
        }
    }
    false
}
