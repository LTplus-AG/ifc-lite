// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Project a planar face and its holes onto a common basis.

use super::{safe_earcut, triangulate_polygon, triangulate_polygon_with_holes};
use crate::{Error, Point2, Point3, Result, Vector3};

/// Triangulate one planar 3D face, the single home for every planar-face
/// consumer (faceted breps, surface models, planar `IfcAdvancedFace`).
///
/// Returns indices into `outer ++ holes` (the vertex order the callers emit).
/// The ring is projected on its Newell plane, holes onto the SAME basis, and
/// triangulated once, so the triangles wind with the outer ring.
///
/// Fails closed with holes (#7686 PROC-S5): when the holed triangulation
/// fails, a fan of the outer ring would silently close the authored openings,
/// so the face is an `Err` the caller refuses and counts. Without holes the
/// historical fan of the outer ring remains the fallback.
pub fn triangulate_planar_face(
    outer: &[Point3<f64>],
    holes: &[Vec<Point3<f64>>],
) -> Result<Vec<u32>> {
    if outer.len() < 3 {
        return Err(Error::TriangulationError(
            "Need at least 3 points in a planar face".to_string(),
        ));
    }
    let normal = calculate_polygon_normal(outer);
    let (outer_2d, u_axis, v_axis, origin) = project_to_2d(outer, &normal);
    let holes_2d: Vec<Vec<Point2<f64>>> = holes
        .iter()
        .map(|hole| project_to_2d_with_basis(hole, &u_axis, &v_axis, &origin))
        .collect();
    // Hole-free rings of five or more corners keep the
    // exact dominant-axis projection every polygonal face used before the planar home: it never
    // perturbs exactly collinear or axis-aligned corners, so the triangulation
    // (and the booleans downstream of it) does not shift with Newell-basis
    // rounding, and a convex ring with a collinear corner is never fanned
    // through a degenerate zero-area triangle (which opens the edges its
    // neighbour shares through that corner).
    // Ear-clipping on either projection can still cut a zero-area ear at a
    // collinear corner; the Newell result is kept where it has strictly fewer
    // of them (duplex IfcSpace surface models tore on the axis ears).
    let held = if holes_2d.is_empty() && outer.len() >= 5 {
        match axis_earcut(outer, &normal) {
            Ok(axis) if zero_area_triangles(outer, &axis) > 0 => match triangulate_polygon(&outer_2d) {
                Ok(newell) if zero_area_triangles(outer, &newell) < zero_area_triangles(outer, &axis) => Ok(newell),
                _ => Ok(axis),
            },
            held => held,
        }
    } else {
        triangulate_polygon_with_holes(&outer_2d, &holes_2d)
    };
    match held {
        Ok(idx) => Ok(idx.into_iter().map(|i| i as u32).collect()),
        Err(_) if holes.is_empty() => {
            let mut idx = Vec::with_capacity((outer.len() - 2) * 3);
            for i in 1..outer.len() as u32 - 1 {
                idx.extend_from_slice(&[0, i, i + 1]);
            }
            Ok(idx)
        }
        Err(error) => Err(Error::TriangulationError(format!(
            "planar face triangulation with holes failed: {error}"
        ))),
    }
}

/// Corners of a hole-free planar `ring` at which the exact-axis ear-clip of
/// [`triangulate_planar_face`] loses a ring edge: no triangle of real area
/// (`> 1e-9` of the ring's own) carries the edge, which is what downstream
/// hygiene keeps, because the clipper filtered a collinear corner out or cut it
/// as a zero-area ear. Rings under five corners are not ear-clipped.
pub(crate) fn corners_losing_an_edge(ring: &[Point3<f64>]) -> Vec<bool> {
    let n = ring.len();
    let mut lost = vec![false; n];
    if n < 5 {
        return lost;
    }
    let Ok(idx) = axis_earcut(ring, &calculate_polygon_normal(ring)) else {
        return lost;
    };
    let twice_area = (0..n)
        .fold(Vector3::zeros(), |acc, i| acc + ring[i].coords.cross(&ring[(i + 1) % n].coords))
        .norm();
    let mut carried = vec![false; n];
    for t in idx.chunks_exact(3) {
        if (ring[t[1]] - ring[t[0]]).cross(&(ring[t[2]] - ring[t[0]])).norm() <= 1e-9 * twice_area {
            continue;
        }
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            if (a + 1) % n == b {
                carried[a] = true;
            } else if (b + 1) % n == a {
                carried[b] = true;
            }
        }
    }
    for i in 0..n {
        if !carried[i] {
            lost[i] = true;
            lost[(i + 1) % n] = true;
        }
    }
    lost
}

/// Triangles of `idx` over the planar `ring` whose area is zero relative to
/// the ring's own (`1e-9`): the ears a collinear corner yields.
pub(super) fn zero_area_triangles(ring: &[Point3<f64>], idx: &[usize]) -> usize {
    let n = ring.len();
    let twice_area = (0..n)
        .fold(Vector3::zeros(), |acc, i| acc + ring[i].coords.cross(&ring[(i + 1) % n].coords))
        .norm();
    idx.chunks_exact(3)
        .filter(|t| (ring[t[1]] - ring[t[0]]).cross(&(ring[t[2]] - ring[t[0]])).norm() <= 1e-9 * twice_area)
        .count()
}

/// Earcut a hole-free planar ring on the plane its dominant normal axis drops,
/// winding the triangles with the ring (earcut itself re-winds counter-clockwise
/// in the projected frame, which mirrors for a ring that runs clockwise there).
pub(super) fn axis_earcut(ring: &[Point3<f64>], normal: &Vector3<f64>) -> Result<Vec<usize>> {
    let (a, b) = if normal.z.abs() >= normal.x.abs() && normal.z.abs() >= normal.y.abs() {
        (0, 1)
    } else if normal.y.abs() >= normal.x.abs() {
        (0, 2)
    } else {
        (1, 2)
    };
    let flat: Vec<f64> = ring.iter().flat_map(|p| [p[a], p[b]]).collect();
    let n = ring.len();
    let area2: f64 = (0..n)
        .map(|i| {
            let (p, q) = (&ring[i], &ring[(i + 1) % n]);
            p[a] * q[b] - q[a] * p[b]
        })
        .sum();
    let mut idx = safe_earcut(&flat, &[], 2).map_err(Error::TriangulationError)?;
    if area2 < 0.0 {
        for tri in idx.chunks_exact_mut(3) {
            tri.swap(1, 2);
        }
    }
    Ok(idx)
}

/// Project 3D points onto a 2D plane defined by a normal
/// Returns 2D points and the coordinate system (u_axis, v_axis, origin)
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn project_to_2d(
    points_3d: &[Point3<f64>],
    normal: &Vector3<f64>,
) -> (Vec<Point2<f64>>, Vector3<f64>, Vector3<f64>, Point3<f64>) {
    if points_3d.is_empty() {
        return (
            Vec::new(),
            Vector3::zeros(),
            Vector3::zeros(),
            Point3::origin(),
        );
    }

    // Use first point as origin
    let origin = points_3d[0];

    // Create orthonormal basis on the plane
    // Find the axis least parallel to the normal for stable cross product
    let abs_x = normal.x.abs();
    let abs_y = normal.y.abs();
    let abs_z = normal.z.abs();

    let reference = if abs_x <= abs_y && abs_x <= abs_z {
        Vector3::new(1.0, 0.0, 0.0)
    } else if abs_y <= abs_z {
        Vector3::new(0.0, 1.0, 0.0)
    } else {
        Vector3::new(0.0, 0.0, 1.0)
    };

    let u_axis = normal.cross(&reference).normalize();
    let v_axis = normal.cross(&u_axis).normalize();

    // Project all points to 2D
    let points_2d = points_3d
        .iter()
        .map(|p| {
            let v = p - origin;
            Point2::new(v.dot(&u_axis), v.dot(&v_axis))
        })
        .collect();

    (points_2d, u_axis, v_axis, origin)
}

/// Project 3D points using an existing coordinate system
/// This ensures multiple sets of points use the same 2D space
#[inline]
pub fn project_to_2d_with_basis(
    points_3d: &[Point3<f64>],
    u_axis: &Vector3<f64>,
    v_axis: &Vector3<f64>,
    origin: &Point3<f64>,
) -> Vec<Point2<f64>> {
    points_3d
        .iter()
        .map(|p| {
            let v = p - origin;
            Point2::new(v.dot(u_axis), v.dot(v_axis))
        })
        .collect()
}

/// Calculate the normal of a polygon from its vertices.
///
/// A triangle's cross product is its normal, and so is a convex quad's. A quad
/// reflex at vertex 1 or 3 (the dart `[(0,0), (2,2), (4,0), (2,10)]`) gets
/// Newell's method like every larger ring: the cross product of its first two
/// edges points AGAINST the ring there (-Z for a CCW dart, #7686 GEOM-3) and
/// mirrored the projection and the winding built on it.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn calculate_polygon_normal(points: &[Point3<f64>]) -> Vector3<f64> {
    let n = points.len();

    if n < 3 {
        return Vector3::new(0.0, 0.0, 1.0);
    }

    // FAST PATH: Triangle or quad - use simple cross product
    if n <= 4 {
        let v1 = points[1] - points[0];
        let v2 = points[2] - points[0];
        let normal = v1.cross(&v2);
        let len = normal.norm();
        // `quad_split_3d`'s test: turns at 1 and 3 disagreeing means a reflex
        // vertex there and `normal` may be reversed; Newell below.
        let reflex = n == 4
            && normal.dot(&(points[3] - points[2]).cross(&(points[0] - points[3]))) < 0.0;
        if len > 1e-10 && !reflex {
            return normal / len;
        }
        if !reflex {
            // Fallback for degenerate triangles
            if n == 4 {
                // Try different edges for quad
                let v3 = points[3] - points[0];
                let normal = v2.cross(&v3);
                let len = normal.norm();
                if len > 1e-10 {
                    return normal / len;
                }
            }
            return Vector3::new(0.0, 0.0, 1.0);
        }
    }

    // Use Newell's method for robust normal calculation on complex polygons
    let mut normal = Vector3::<f64>::zeros();

    for i in 0..n {
        let current = &points[i];
        let next = &points[(i + 1) % n];

        normal.x += (current.y - next.y) * (current.z + next.z);
        normal.y += (current.z - next.z) * (current.x + next.x);
        normal.z += (current.x - next.x) * (current.y + next.y);
    }

    let len = normal.norm();
    if len > 1e-10 {
        normal.normalize()
    } else {
        Vector3::new(0.0, 0.0, 1.0)
    }
}
