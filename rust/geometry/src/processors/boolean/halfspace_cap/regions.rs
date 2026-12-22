// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Project the section into a shared plane and fill its nested regions.

use crate::bool2d::{compute_signed_area, point_in_contour};
use crate::triangulation::{
    project_to_2d, triangulate_polygon_with_holes_refined_bounded, EARCUT_FALLBACK_MAX_VERTICES,
};
use crate::{Mesh, Point2, Point3, Vector3};

struct SectionPlane {
    origin: Point3<f64>,
    u: Vector3<f64>,
    v: Vector3<f64>,
    outward: Vector3<f64>,
}

impl SectionPlane {
    fn project(
        positions: &[Point3<f64>],
        loops: &[Vec<u32>],
        outward: Vector3<f64>,
    ) -> (Self, Vec<Vec<Point2<f64>>>) {
        let mut points = Vec::new();
        let mut ranges = Vec::new();
        for ring in loops {
            let start = points.len();
            points.extend(ring.iter().map(|&i| positions[i as usize]));
            ranges.push(start..points.len());
        }
        let (projected, u, v, origin) = project_to_2d(&points, &outward);
        let rings = ranges.into_iter().map(|r| projected[r].to_vec()).collect();
        (
            Self {
                origin,
                u,
                v,
                outward,
            },
            rings,
        )
    }

    fn append(&self, mesh: &mut Mesh, vertices: &[Point2<f64>], indices: &[usize]) {
        let normal = [
            self.outward.x as f32,
            self.outward.y as f32,
            self.outward.z as f32,
        ];
        let lifted: Vec<_> = vertices
            .iter()
            .map(|p| self.origin + self.u * p.x + self.v * p.y)
            .collect();
        let base = (mesh.positions.len() / 3) as u32;
        // A mesh without normals stays without them: one cap's worth of
        // normals on it left them ragged against the positions.
        let with_normals = mesh.normals.len() == mesh.positions.len();
        for p in &lifted {
            mesh.positions
                .extend_from_slice(&[p.x as f32, p.y as f32, p.z as f32]);
            if with_normals {
                mesh.normals.extend_from_slice(&normal);
            }
        }
        for &[i, j, k] in indices.as_chunks::<3>().0 {
            let (a, b, c) = (lifted[i], lifted[j], lifted[k]);
            // Face outward regardless of the triangulator's convention.
            let geo_n = (b - a).cross(&(c - a));
            let (j, k) = if geo_n.dot(&self.outward) >= 0.0 {
                (j, k)
            } else {
                (k, j)
            };
            mesh.indices
                .extend_from_slice(&[base + i as u32, base + j as u32, base + k as u32]);
        }
    }
}

fn nesting_depths(rings: &[Vec<Point2<f64>>]) -> Vec<usize> {
    rings
        .iter()
        .enumerate()
        .map(|(i, ring)| {
            rings
                .iter()
                .enumerate()
                .filter(|(j, other)| i != *j && point_in_contour(&ring[0], other))
                .count()
        })
        .collect()
}

/// Same-depth siblings can have their own holes. A deeper descendant
/// belongs to an island inside this region's hole.
fn immediate_holes(
    rings: &[Vec<Point2<f64>>],
    depth: &[usize],
    outer: usize,
) -> Vec<Vec<Point2<f64>>> {
    let mut holes = Vec::new();
    for (i, ring) in rings.iter().enumerate() {
        if depth[i] != depth[outer] + 1 || !point_in_contour(&ring[0], &rings[outer]) {
            continue;
        }
        let mut hole = ring.clone();
        if compute_signed_area(&hole) > 0.0 {
            hole.reverse();
        }
        holes.push(hole);
    }
    holes
}

/// What [`fill`] made of the outer rings of one section.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Fill {
    /// A triangulation failed, or no ring received triangles.
    Open,
    /// Some rings received triangles. The others are flat: they have no area,
    /// or their triangulation succeeded without a triangle.
    BesideFlatRing,
    /// Every outer ring received triangles.
    Whole,
}

/// Triangulate all even-depth rings. Keep successful regions even if another
/// fails, but report [`Fill::Whole`] only if every outer ring received
/// triangles.
pub(super) fn fill(
    mesh: &mut Mesh,
    positions: &[Point3<f64>],
    loops: &[Vec<u32>],
    outward: Vector3<f64>,
) -> Fill {
    let (plane, rings) = SectionPlane::project(positions, loops, outward);
    let depth = nesting_depths(&rings);
    let mut attempted = 0usize;
    let mut filled = 0usize;
    let mut flat = 0usize;
    for (i, ring) in rings.iter().enumerate() {
        if !depth[i].is_multiple_of(2) {
            continue;
        }
        // The three-vertex fast path returns indices even for a straight
        // line. Count the attempt, but never append a zero-area region.
        let area = compute_signed_area(ring);
        if area == 0.0 || !area.is_finite() {
            attempted += 1;
            flat += usize::from(area == 0.0);
            continue;
        }
        let mut outer = ring.clone();
        if area < 0.0 {
            outer.reverse();
        }
        let holes = immediate_holes(&rings, &depth, i);
        #[cfg(test)]
        let forced_fail = super::FORCE_CDT_FAIL_ON_RING.with(|ring| ring.get() == Some(attempted));
        #[cfg(not(test))]
        let forced_fail = false;
        attempted += 1;
        let result = if forced_fail {
            Err(crate::Error::TriangulationError(
                "forced CDT failure (test seam)".to_string(),
            ))
        } else {
            // Bounded like every other caller: a degenerate section the
            // quality CDT declines would otherwise reach a quadratic earcut.
            triangulate_polygon_with_holes_refined_bounded(&outer, &holes, EARCUT_FALLBACK_MAX_VERTICES)
        };
        // No triangles is no cap: appended, its vertices were orphans and the
        // ring counted as filled.
        match result {
            Ok((_, indices)) if indices.is_empty() => flat += 1,
            Ok((vertices, indices)) => {
                plane.append(mesh, &vertices, &indices);
                filled += 1;
            }
            Err(_) => {}
        }
    }
    if filled == 0 || filled + flat < attempted {
        Fill::Open
    } else if flat > 0 {
        Fill::BesideFlatRing
    } else {
        Fill::Whole
    }
}
