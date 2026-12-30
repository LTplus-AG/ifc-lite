// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Profile helpers generic over the scalar.
//!
//! `Profile2D::triangulate` and `create_rectangle` are the `f64`
//! instantiations of the functions here. Split out of `profile.rs` to keep it
//! inside the module-size ratchet.

use crate::error::{Error, Result};
use crate::scalar::GeomScalar;
use nalgebra::Point2;
use std::borrow::Cow;

#[path = "profile_cap.rs"]
mod cap;

/// The body of [`Profile2D::triangulate`], generic over the scalar.
///
/// Ear clipping is a **discrete** map: its output is a list of integer indices,
/// constant on an open neighbourhood of almost every input. It is therefore run
/// on the primal values, and the returned `points` are the ring vertices
/// verbatim (`safe_earcut` adds no Steiner points, it only reorders and remaps
/// indices). The derivative that flows on from here is the derivative of the
/// branch the triangulator selected, which is the only thing a derivative
/// of a piecewise-smooth map can mean.
pub(crate) fn triangulate_rings<S: GeomScalar>(
    outer: &[Point2<S>],
    holes: &[Vec<Point2<S>>],
) -> Result<TriangulationOf<S>> {
    let indices = cap_indices(outer, holes)?.into_owned();
    let mut points = Vec::with_capacity(outer.len() + holes.iter().map(Vec::len).sum::<usize>());
    points.extend_from_slice(outer);
    for hole in holes {
        points.extend_from_slice(hole);
    }
    Ok(TriangulationOf { points, indices })
}

/// Indices address the original outer ring followed by the holes. Extrusions
/// can emit both caps directly from those slices without owning another copy.
pub(crate) fn cap_indices<S: GeomScalar>(
    outer: &[Point2<S>],
    holes: &[Vec<Point2<S>>],
) -> Result<Cow<'static, [usize]>> {
    if outer.len() < 3 {
        return Err(Error::InvalidProfile(
            "Profile must have at least 3 vertices".to_string(),
        ));
    }

    // Let the differential oracle substitute its own diagonal on every call.
    #[cfg(not(feature = "triangulation-alt"))]
    if let ([a, b, c, d], []) = (outer, holes) {
        let quad = [a, b, c, d].map(|p| [p.x.value(), p.y.value()]);
        if let Some(indices) = quad_ears(quad) {
            return Ok(Cow::Borrowed(indices));
        }
    }

    let count = outer.len() + holes.iter().map(Vec::len).sum::<usize>();
    let mut vertices = Vec::with_capacity(count * 2);
    let mut hole_indices = Vec::with_capacity(holes.len());
    for p in outer {
        vertices.extend([p.x.value(), p.y.value()]);
    }
    for hole in holes {
        hole_indices.push(vertices.len() / 2);
        for p in hole {
            vertices.extend([p.x.value(), p.y.value()]);
        }
    }

    let mut indices = crate::triangulation::safe_earcut(&vertices, &hole_indices, 2)
        .map_err(Error::TriangulationError)?;

    // #7631 (from #6940): a multi-hole earcut can omit profile edges at a nearly collinear
    // hole bridge. Its cap then cannot close against the unchanged side walls.
    // The constrained retry returns only ORIGINAL point indices; scalar values
    // (including their derivatives) and the ordinary successful earcut stay intact.
    if let Some(constrained) = cap::recover_missing_boundaries(&vertices, &hole_indices, &indices) {
        indices = constrained;
    }

    Ok(Cow::Owned(indices))
}

/// Certify the first two clips of earcutr 0.5.0's unhashed loop. Keep the
/// exact operand order of Vertices::signed_area and NodeTriangle::area, even
/// for translated profiles where the winding sum can lose precision.
#[cfg(not(feature = "triangulation-alt"))]
fn quad_ears(mut p: [[f64; 2]; 4]) -> Option<&'static [usize]> {
    // Direct profile callers can exceed the extrusion range. Stay within
    // it so even the ear clipper's final two-node turn cannot overflow.
    if !p.iter().flatten().all(|v| v.abs() <= f64::from(f32::MAX)) {
        return None;
    }
    let winding = (0..4).fold(0.0, |sum, i| {
        let [x, y] = p[i];
        let [px, py] = p[(i + 3) % 4];
        sum + (px - x) * (y + py)
    });
    let forward = winding > 0.0;
    if !forward {
        p.reverse();
    }
    let [a, b, c, d] = p;
    let ear = |[px, py]: [f64; 2], [qx, qy]: [f64; 2], [rx, ry]: [f64; 2]| {
        (qy - py) * (rx - qx) - (qx - px) * (ry - qy) < 0.0
    };

    // The last inserted node d is tested first. Only b can veto it, and
    // only if b is reflex or flat. These strict turns also rule out every
    // adjacent or closing duplicate that safe_earcut would have remapped.
    // After removing d, earcut skips a and clips b. Its circular iterator
    // visits all three remaining nodes, so check each cyclic evaluation.
    if ear(c, d, a) && ear(a, b, c) && ear(b, c, a) && ear(c, a, b) {
        Some(if forward {
            &[2, 3, 0, 0, 1, 2]
        } else {
            &[1, 0, 3, 3, 2, 1]
        })
    } else {
        None
    }
}

/// Rectangle ring builder shared by [`create_rectangle`] and the
/// `IfcRectangleProfileDef` processor, generic over the scalar.
#[inline]
pub(crate) fn rectangle_ring<S: GeomScalar>(width: S, height: S) -> Vec<Point2<S>> {
    let two = S::from_f64(2.0);
    let half_w = width / two;
    let half_h = height / two;

    vec![
        Point2::new(-half_w, -half_h),
        Point2::new(half_w, -half_h),
        Point2::new(half_w, half_h),
        Point2::new(-half_w, half_h),
    ]
}

/// Triangulated profile result
#[derive(Debug, Clone)]
pub struct TriangulationOf<S: nalgebra::Scalar> {
    /// All vertices (outer + holes)
    pub points: Vec<Point2<S>>,
    /// Triangle indices
    pub indices: Vec<usize>,
}

/// Triangulated profile result over `f64` (the production instantiation).
pub type Triangulation = TriangulationOf<f64>;

#[cfg(test)]
#[path = "profile_cap_tests.rs"]
pub(crate) mod tests;
