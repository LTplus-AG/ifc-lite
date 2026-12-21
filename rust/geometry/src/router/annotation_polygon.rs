// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded planar polygon validation before the canonical triangulator (#4406).
use super::annotation::invalid;
use crate::math::geom2d;
use crate::{Mesh, Result};
use nalgebra::{Point2, Point3};

type P = Point2<f64>;

pub(super) fn triangulate(rings: &[Vec<Point3<f64>>]) -> Result<Mesh> {
    let outer = &rings[0];
    let origin = outer[0];
    let extent = rings
        .iter()
        .flatten()
        .map(|p| (p - origin).norm())
        .fold(0., f64::max);
    if !extent.is_finite() || extent <= 0. {
        return Err(invalid("degenerate extent"));
    }
    let tolerance = extent * 1e-10;
    let edge = outer[1] - origin;
    if edge.norm() <= tolerance {
        return Err(invalid("duplicate boundary vertex"));
    }
    let u = edge.normalize();
    let mut normal = outer
        .iter()
        .skip(2)
        .map(|p| u.cross(&(p - origin)))
        .max_by(|a, b| a.norm_squared().total_cmp(&b.norm_squared()))
        .filter(|n| n.norm() > tolerance)
        .ok_or_else(|| invalid("collinear boundary"))?
        .normalize();
    let v = normal.cross(&u);
    let mut projected = Vec::with_capacity(rings.len());
    for ring in rings {
        let mut pts = Vec::with_capacity(ring.len());
        for p in ring {
            let local = p - origin;
            if local.dot(&normal).abs() > tolerance {
                return Err(invalid("nonplanar boundaries"));
            }
            pts.push(P::new(local.dot(&u), local.dot(&v)));
        }
        projected.push(pts);
    }
    // The farthest vertex fixes the plane, not its side: a concave outer ring
    // can put that vertex on its reflex side, leaving the projection clockwise
    // while the ring-order triangulation keeps the authored winding. Face the
    // normal along the ring's own signed area so triangles and normals agree.
    if signed_area(&projected[0]) < 0. {
        normal = -normal;
        for p in projected.iter_mut().flatten() {
            p.y = -p.y;
        }
    }
    validate(&projected)?;
    let indices =
        crate::triangulation::triangulate_polygon_with_holes(&projected[0], &projected[1..])?;
    let mut mesh = Mesh::new();
    // Match the existing processor contract: file-unit local coordinates;
    // canonical router scaling and placement own the world/RTC conversion.
    for ring in rings {
        for p in ring {
            mesh.add_vertex(*p, normal);
        }
    }
    mesh.indices = indices.into_iter().map(|i| i as u32).collect();
    Ok(mesh)
}

/// Twice the shoelace area; positive for a counter-clockwise ring.
fn signed_area(ring: &[P]) -> f64 {
    (0..ring.len())
        .map(|i| {
            let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
            a.x * b.y - b.x * a.y
        })
        .sum()
}
fn orient(a: P, b: P, c: P) -> f64 {
    geometry_predicates::orient2d([a.x, a.y], [b.x, b.y], [c.x, c.y])
}
fn intersects(a: P, b: P, c: P, d: P) -> bool {
    geom2d::segments_intersect([a.x, a.y], [b.x, b.y], [c.x, c.y], [d.x, d.y])
}
fn inside(p: P, ring: &[P]) -> bool {
    let mut winding = 0i32;
    for i in 0..ring.len() {
        let a = ring[i];
        let b = ring[(i + 1) % ring.len()];
        if a.y <= p.y && b.y > p.y && orient(a, b, p) > 0. {
            winding += 1;
        }
        if a.y > p.y && b.y <= p.y && orient(a, b, p) < 0. {
            winding -= 1;
        }
    }
    winding != 0
}
fn validate(rings: &[Vec<P>]) -> Result<()> {
    // At most 2048 input vertices => bounded O(n²) exact orientation work.
    for (ri, ring) in rings.iter().enumerate() {
        for i in 0..ring.len() {
            let a = ring[i];
            let b = ring[(i + 1) % ring.len()];
            let next = ring[(i + 2) % ring.len()];
            if orient(a, b, next) == 0. && (next - b).dot(&(a - b)) > 0. {
                return Err(invalid("backtracking adjacent boundary edges"));
            }
            if a == b {
                return Err(invalid("duplicate boundary vertex"));
            }
            for (rj, other) in rings.iter().enumerate().skip(ri) {
                for j in 0..other.len() {
                    if ri == rj && (j <= i || j == i + 1 || (i == 0 && j + 1 == ring.len())) {
                        continue;
                    }
                    if intersects(a, b, other[j], other[(j + 1) % other.len()]) {
                        return Err(invalid("intersecting or touching boundaries"));
                    }
                }
            }
        }
    }
    for (i, hole) in rings.iter().enumerate().skip(1) {
        if !inside(hole[0], &rings[0]) {
            return Err(invalid("hole lies outside outer boundary"));
        }
        for other in rings.iter().skip(i + 1) {
            if inside(hole[0], other) || inside(other[0], hole) {
                return Err(invalid("nested holes"));
            }
        }
    }
    Ok(())
}
