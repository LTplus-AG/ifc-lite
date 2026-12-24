// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Ray intersections, crossing parity and cutter containment.

use super::mesh_point;
use super::NORMALIZE_EPSILON;
use crate::kernel::arrangement::exact_ray_hits_tri;
use crate::math::aabb::Aabb3f32;
use crate::math::v3::{self, V3};
use crate::{Mesh, Point3, Vector3};

/// Möller–Trumbore ray/triangle intersection returning the signed ray
/// parameter `t` (signed distance along `dir` from `origin`), or `None` when
/// the ray misses the triangle or runs parallel to it. `dir` must be
/// normalized.
///
/// The one ray/triangle test of the void path (ROUTER-8). `det_eps` is the
/// parallel-ray floor on the determinant and `bary_eps` the slack on the
/// barycentric bounds; the host-already-open probes use `1e-9` for both, the
/// prism path's crossing parity a tighter determinant floor (`1e-12`). Written
/// out over [`v3`] with no fused operations, so it is bit-equal to the
/// `nalgebra` spelling it replaced (see the C2-5b bit-equality sweeps).
#[inline]
pub(crate) fn ray_triangle_param(
    origin: V3,
    dir: V3,
    a: V3,
    b: V3,
    c: V3,
    det_eps: f64,
    bary_eps: f64,
) -> Option<f64> {
    let e1 = v3::sub(b, a);
    let e2 = v3::sub(c, a);
    let pvec = v3::cross(dir, e2);
    let det = v3::dot(e1, pvec);
    if det.abs() < det_eps {
        return None; // ray parallel to the triangle plane
    }
    let inv_det = 1.0 / det;
    let tvec = v3::sub(origin, a);
    let u = v3::dot(tvec, pvec) * inv_det;
    if !(-bary_eps..=1.0 + bary_eps).contains(&u) {
        return None;
    }
    let qvec = v3::cross(tvec, e1);
    let v = v3::dot(dir, qvec) * inv_det;
    if v < -bary_eps || u + v > 1.0 + bary_eps {
        return None;
    }
    Some(v3::dot(e2, qvec) * inv_det)
}

/// The forward ray whose crossings are counted, with everything that is the same for
/// each triangle. The slack of [`ray_triangle_param`] accepts a shared edge from both
/// sides, which counts one crossing twice, so within the slack of an edge the exact
/// side decides.
/// [`PARITY_RAY_DIR`] is a decimal fraction, so real coordinates can get there.
/// The slack is a share of the triangle, and rounding is a larger share of a thin
/// one: it grows as the determinant shrinks. That covers the rounding while an edge
/// length times the distance from `origin` to a corner stays below about 5e5 m²; beyond
/// that the quick test may differ from the exact one. Below `det_eps`, and at zero,
/// the quotients are noise and the exact test decides alone.
///
/// The distance to the hit is a length, not a share, and has its own bound. Its numerator is
/// `(c-a) . ((origin-a) x (b-a))`, and all its roundings together stay below 48 units of
/// 2^-53, or 5.4e-15, times the lengths of the three. Below 1e-14 times that product,
/// the exact test decides whether the hit is ahead of the origin or behind it.
///
/// The ray starts [`Self::SKIN`] ahead of the point it is asked for. A probe on a face of the
/// solid is off it by its own rounding, and the sign of that must not decide.
pub(crate) struct ParityRay {
    origin: V3,
    far: V3,
    dir: V3,
    det_min: f64,
}

impl ParityRay {
    /// In metres. Moving the start keeps the quick and the exact test on one rule.
    const SKIN: f64 = 1e-9;

    pub(crate) fn new(point: V3, dir: V3, det_eps: f64) -> Self {
        let origin = v3::add(point, v3::scale(dir, Self::SKIN));
        // The exact test takes the line through `far`, which is rounded. Both must see one line.
        let far = v3::add(origin, dir);
        Self { origin, far, dir: v3::sub(far, origin), det_min: det_eps.max(f64::MIN_POSITIVE) }
    }

    /// Whether the ray crosses `t`. The steps are those of [`ray_triangle_param`].
    #[inline]
    pub(crate) fn crosses(&self, t: &[V3; 3]) -> bool {
        const SLACK: f64 = 1e-9;
        let [a, b, c] = *t;
        let (e1, e2) = (v3::sub(b, a), v3::sub(c, a));
        let pvec = v3::cross(self.dir, e2);
        let det = v3::dot(e1, pvec);
        if det.abs() >= self.det_min {
            // From 1 on, the quotient is not above `SLACK`.
            let slack = if det.abs() >= 1.0 { SLACK } else { SLACK / det.abs() };
            let inv_det = 1.0 / det;
            let tvec = v3::sub(self.origin, a);
            let u = v3::dot(tvec, pvec) * inv_det;
            if !(-slack..=1.0 + slack).contains(&u) {
                return false;
            }
            let qvec = v3::cross(tvec, e1);
            let v = v3::dot(self.dir, qvec) * inv_det;
            if v < -slack || u + v > 1.0 + slack {
                return false;
            }
            if u.min(v).min(1.0 - u - v) > slack {
                let dist = v3::dot(e2, qvec) * inv_det;
                let size = v3::norm(e1) * v3::norm(e2) * v3::norm(tvec);
                if dist.abs() * det.abs() > 1e-14 * size {
                    return dist > 0.0;
                }
            }
        }
        self.crosses_exactly(t)
    }

    #[cold]
    fn crosses_exactly(&self, t: &[V3; 3]) -> bool {
        let [a, b, c] = *t;
        // Two equal corners span no area, so no line passes all three edges on one side.
        a != b && b != c && c != a && exact_ray_hits_tri(self.origin, self.far, t)
    }
}

/// Whether the infinite line through `point` along `axis` crosses any
/// triangle of `mesh`.
pub(in crate::router::voids) fn axis_line_crosses_mesh(
    mesh: &Mesh,
    point: Point3<f64>,
    axis: &Vector3<f64>,
) -> bool {
    axis_mesh_intersections(mesh, point, *axis).next().is_some()
}

/// Whether the forward half of the line intersects any face.
pub(in crate::router::voids) fn axis_ray_crosses_mesh(
    mesh: &Mesh,
    point: Point3<f64>,
    axis: Vector3<f64>,
) -> bool {
    axis_mesh_intersections(mesh, point, axis).any(|t| t >= 0.0)
}

fn axis_mesh_intersections(
    mesh: &Mesh,
    point: Point3<f64>,
    axis: Vector3<f64>,
) -> impl Iterator<Item = f64> + '_ {
    mesh.indices.chunks_exact(3).filter_map(move |tri| {
        ray_triangle_param(
            point.into(),
            axis.into(),
            mesh_point(mesh, tri[0])?.into(),
            mesh_point(mesh, tri[1])?.into(),
            mesh_point(mesh, tri[2])?.into(),
            1e-9,
            1e-9,
        )
    })
}

/// Whether `opening` is a redundant cutter — every column through its footprint
/// (along `axis`) is *already* open in `host`, so subtracting it would remove
/// nothing.
///
/// Issue #964: some exporters (Revit) double-encode a void — once baked into
/// the host's `IfcArbitraryProfileDefWithVoids` profile and again as a
/// redundant `IfcOpeningElement`. The body geometry already carries the
/// (correct, possibly round/polygonal) hole, so when the redundant opening's
/// CSG subtraction finds nothing to remove the AABB fallback must NOT fire:
/// cutting the opening's bounding box would carve a rectangle over the
/// already-correct hole.
///
/// Clearance is probed across the *whole* footprint, not just the centroid:
/// the centroid plus every cutter vertex pulled slightly inward toward the
/// centroid (so the samples stay strictly inside the real round/polygonal
/// footprint rather than its bounding box). The opening is redundant only when
/// a ray along `axis` through *every* sample hits zero host triangles. If any
/// sample still finds host material — e.g. a circular opening centred inside an
/// already-cut rectangle but spilling out into solid host beyond it — the
/// cutter has real work left and the fallback proceeds. A genuinely solid host
/// (the issue #635 round window in an un-voided wall) is rejected at the very
/// first sample, so the fallback still fires there. No regression.
pub(in crate::router::voids) fn opening_redundant_with_host(
    host: &Mesh,
    opening: &Mesh,
    axis: &Vector3<f64>,
) -> bool {
    let Some(axis) = axis.try_normalize(NORMALIZE_EPSILON) else {
        return false;
    };
    let Some(centroid) = mesh_vertex_centroid(opening) else {
        return false;
    };
    // Pull each footprint sample 10% toward the centroid so a sample sitting
    // exactly on a hole boundary that coincides with the cutter wall lands
    // strictly inside the existing void.
    const PULL_TO_CENTROID: f64 = 0.1;
    if axis_line_crosses_mesh(host, centroid, &axis) {
        return false;
    }
    for v in opening.positions.chunks_exact(3) {
        let vertex = Point3::new(v[0] as f64, v[1] as f64, v[2] as f64);
        let sample = vertex + (centroid - vertex) * PULL_TO_CENTROID;
        if axis_line_crosses_mesh(host, sample, &axis) {
            return false;
        }
    }
    true
}

/// Ray parity from two independent directions, or `None` when they disagree.
///
/// Disagreement means the surface around `point` is not closed to a ray, so the
/// crossing count is not evidence of anything. Callers that would ACT on
/// "inside" need to tell that apart from "inside", because a torn shell answers
/// this question differently depending on where the ray goes.
///
/// Deliberately not a topology check: an edge-pairing test reads a closed
/// solid whose faces carry T-junctions (an annulus around a hole, which is
/// how IFC breps and pre-cut wall layers are built) as open. This asks about
/// the point, not the topology.
pub(in crate::router::voids) fn point_inside_mesh_agreed(
    mesh: &Mesh,
    point: Point3<f64>,
) -> Option<bool> {
    let a = parity_along(mesh, point, PARITY_DIR_A);
    let b = parity_along(mesh, point, PARITY_DIR_B);
    (a == b).then_some(a)
}

/// Whether both rays read `point` as outside: the same answer as
/// `point_inside_mesh_agreed(..) == Some(false)`, but the second ray is cast
/// only when the first says outside, so an interior probe costs one ray.
pub(in crate::router::voids) fn point_outside_mesh_agreed(mesh: &Mesh, point: Point3<f64>) -> bool {
    !parity_along(mesh, point, PARITY_DIR_A) && !parity_along(mesh, point, PARITY_DIR_B)
}

/// Irrational-ish, non-axis-aligned: avoids exact edge and vertex grazes on the
/// axis-aligned faces that dominate IFC opening boxes. ONE definition, shared by
/// both callers, so the single-ray and two-ray answers cannot drift apart.
pub(in crate::router::voids) const PARITY_RAY_DIR: V3 = [0.573_257_1, 0.665_412_3, 0.477_889_5];
const PARITY_DIR_A: Vector3<f64> =
    Vector3::new(PARITY_RAY_DIR[0], PARITY_RAY_DIR[1], PARITY_RAY_DIR[2]);

/// Shares no plane with [`PARITY_DIR_A`] and no axis with those same facets.
const PARITY_DIR_B: Vector3<f64> = Vector3::new(-0.412_889_7, 0.734_115_3, -0.538_662_1);

fn parity_along(mesh: &Mesh, point: Point3<f64>, dir: Vector3<f64>) -> bool {
    let ray = ParityRay::new(point.into(), dir.into(), 1e-9);
    let mut crossings = 0usize;
    for tri in mesh.indices.chunks_exact(3) {
        let (Some(a), Some(b), Some(c)) = (
            mesh_point(mesh, tri[0]),
            mesh_point(mesh, tri[1]),
            mesh_point(mesh, tri[2]),
        ) else {
            continue;
        };
        let tri = [a.into(), b.into(), c.into()];
        crossings += usize::from(ray.crosses(&tri));
    }
    crossings % 2 == 1
}

/// Forward-ray crossing parity: `true` when `point` lies inside the closed
/// `mesh`. Casts a ray in a fixed off-axis direction and counts triangle
/// crossings ahead of the origin — an odd count means inside.
pub(in crate::router::voids) fn point_inside_mesh(mesh: &Mesh, point: Point3<f64>) -> bool {
    parity_along(mesh, point, PARITY_DIR_A)
}

/// `true` when the opening's real solid CONTAINS the host: the host centroid
/// and every host vertex (each pulled slightly inward toward the host centroid
/// so a vertex lying on a face coincident with the cutter still samples
/// strictly inside) lie inside the opening mesh.
///
/// This is the signature of a void that fully consumes its host: the correct
/// boolean result is empty. The exact subtract instead no-ops on the
/// coincident shared faces and returns the host re-triangulated at unchanged
/// volume, so detect containment directly and drop the host.
///
/// Tests the opening's REAL solid, not just its AABB, so it does NOT fire when
/// the opening's bounding box engulfs the host but its actual profile excludes
/// it — there the host vertices fall outside the opening solid and it is kept.
pub(in crate::router::voids) fn opening_engulfs_host_solid(host: &Mesh, opening: &Mesh) -> bool {
    if host.indices.is_empty() || opening.indices.is_empty() {
        return false;
    }
    let Some(host_centroid) = mesh_vertex_centroid(host) else {
        return false;
    };
    if !point_inside_mesh(opening, host_centroid) {
        return false;
    }
    // Inset each host vertex by a fixed absolute distance toward the centroid
    // before testing containment. Vertices on a face coincident with the
    // opening boundary must land strictly inside; for a truly engulfing opening
    // even sub-millimetre distances suffice. Using 0.1 % of the host's smallest
    // extent (clamped to [1e-5, 1e-3] model units) keeps the inset smaller than
    // any real gap between a non-engulfing opening and the host, preventing
    // false positives on near-complete openings that leave a narrow border.
    let inset = {
        let bounds = Aabb3f32::from_positions(&host.positions);
        let (mn, mx) = (bounds.min, bounds.max);
        let min_extent = (0..3)
            .map(|i| (mx[i] - mn[i]) as f64)
            .fold(f64::INFINITY, f64::min);
        (min_extent * 0.001).clamp(1e-5, 1e-3)
    };
    for v in host.positions.chunks_exact(3) {
        let vertex = Point3::new(v[0] as f64, v[1] as f64, v[2] as f64);
        let to_centroid = host_centroid - vertex;
        let dist = to_centroid.norm();
        let sample = if dist > inset {
            vertex + to_centroid * (inset / dist)
        } else {
            host_centroid
        };
        if !point_inside_mesh(opening, sample) {
            // #14414: on a thin panel the radial inset can move less than a micron
            // along its thickness, while snapping moved the host face up to half a
            // kernel cell off the unsnapped opening's, and the two can round to
            // neighbouring f32 (#14594). Retry with half a cell plus one and a half
            // f32 steps on each axis, never past the centroid, and stay half a step
            // short of a whole cell: faces that far apart leave a real strip.
            let mut retry = sample;
            for axis in 0..3 {
                let step = f64::from((vertex[axis].abs() as f32).next_up()) - vertex[axis].abs();
                let half_cell = crate::kernel::mesh_bridge::SNAP_GRID * 0.5;
                let least = half_cell + (1.5 * step).min(half_cell - 0.5 * step).max(0.0);
                if (sample[axis] - vertex[axis]).abs() < least {
                    retry[axis] = vertex[axis] + to_centroid[axis].clamp(-least, least);
                }
            }
            if retry == sample || !point_inside_mesh(opening, retry) {
                return false;
            }
        }
    }
    true
}

/// Centroid (vertex average) of a mesh, or `None` when it has no vertices.
pub(in crate::router::voids) fn mesh_vertex_centroid(mesh: &Mesh) -> Option<Point3<f64>> {
    let n = mesh.positions.len() / 3;
    if n == 0 {
        return None;
    }
    let (mut sx, mut sy, mut sz) = (0.0f64, 0.0f64, 0.0f64);
    for chunk in mesh.positions.chunks_exact(3) {
        sx += chunk[0] as f64;
        sy += chunk[1] as f64;
        sz += chunk[2] as f64;
    }
    let inv = 1.0 / n as f64;
    Some(Point3::new(sx * inv, sy * inv, sz * inv))
}

#[cfg(test)]
#[path = "parity_tests.rs"]
mod tests;

#[cfg(test)]
mod two_ray_tests {
    use super::*;

    /// Two rays must agree before a point is outside. The unit box has no +x
    /// face: the first ray leaves through the gap and misreads the point
    /// inside, the second one meets the bottom face. No ray comes near an edge,
    /// so this does not depend on how a hit there counts.
    #[test]
    fn a_point_is_outside_only_when_both_rays_say_so() {
        let mut torn = Mesh::new();
        for (x, y) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
            torn.positions.extend_from_slice(&[x, y, 0.0, x, y, 1.0]);
        }
        // Even vertices are the bottom corners, each followed by its top one.
        for [a, b, c, d] in [[0, 6, 4, 2], [1, 3, 5, 7], [0, 2, 3, 1], [4, 6, 7, 5], [0, 1, 7, 6]] {
            torn.indices.extend_from_slice(&[a, b, c, a, c, d]);
        }
        let inside = Point3::new(0.5, 0.2, 0.2);
        assert!(!point_inside_mesh(&torn, inside), "premise: the first ray misreads the point");
        assert!(!point_outside_mesh_agreed(&torn, inside), "the second ray disagrees");
        assert!(point_outside_mesh_agreed(&torn, Point3::new(2.0, 2.0, 2.0)), "both rays agree");
    }
}
