// SPDX-License-Identifier: MPL-2.0

//! Volume evaluation for ordinary closed components and closure validation for
//! boundary-joined components (#15035). Joining the rims of two facing or
//! touching open sheets can pair every edge without enclosing a real solid;
//! require a newly joined component to enclose volume beyond source `f32`
//! rounding and weld displacement.

use crate::kernel::arrangement::Tri;
use crate::kernel::signed_volume::{
    aabb_centre, joined_volume6_of, signed_volume6_of, sum_about,
};
use crate::{Mesh, Vector3};

/// Signed sixfold volume of a component that closed without joining corners,
/// about its AABB centre as in [`signed_volume6_of`]. Every welded vertex is
/// referenced by at least one triangle, so a single-component mesh reads its
/// AABB directly from `vertices` without looking up every triangle corner twice.
pub(super) fn closed_volume(
    vertices: &[[f64; 3]],
    comp: &[usize],
    flip: &[bool],
    corners: &impl Fn(usize, bool) -> Tri,
) -> f64 {
    let centre = if comp.len() == flip.len() {
        aabb_centre(vertices.iter().map(|&p| [p]))
    } else {
        aabb_centre(comp.iter().map(|&t| corners(t, false)))
    };
    centre.map_or(0.0, |o| sum_about(comp.iter().map(|&t| corners(t, flip[t])), &o))
}

/// For a component in the boundary-joined pass, return its signed sixfold
/// volume, or `Err(pieces)` with the count of original open pieces to restore
/// if the join does not establish a real solid.
#[cold]
#[inline(never)]
pub(super) fn component_volume(
    mesh: &Mesh,
    comp: &[usize],
    open_seeds: &[bool],
    flip: &[bool],
    corners: &dyn Fn(usize, bool) -> Tri,
) -> Result<f64, usize> {
    let triangles = comp.iter().map(|&t| corners(t, flip[t]));
    let pieces = if open_seeds.is_empty() {
        0
    } else {
        comp.iter().filter(|&&t| open_seeds[t]).count()
    };
    if pieces == 0 {
        return Ok(signed_volume6_of(triangles));
    }

    let vol6 = joined_volume6_of(triangles);
    if vol6 == 0.0 {
        return Err(pieces);
    }
    let positions = mesh.positions.as_chunks::<3>().0;
    let faces = mesh.indices.as_chunks::<3>().0;
    let mut envelope = JoinEnvelope::default();
    for &t in comp {
        for (i, point) in faces[t].into_iter().zip(corners(t, false)) {
            envelope.include(positions[i as usize], point);
        }
    }
    let steps = envelope
        .extent
        .map(|x| f64::from(x.next_up()) - f64::from(x));
    let uncertainty: f64 = comp
        .iter()
        .map(|&t| {
            let [a, b, c] = corners(t, false).map(Vector3::from);
            let normal = (b - a).cross(&(c - a));
            normal.abs().dot(&steps) + envelope.project(&normal)
        })
        .sum();
    // Each cross product has length 2A, so 1.5 * uncertainty bounds |6V| <= 1.5 * sum(2A * h).
    if vol6.abs() <= 1.5 * uncertainty
        && (comp.len() != 4 || pieces != 1 || !one_corner_split(mesh, comp, flip, corners, &steps))
    {
        return Err(pieces);
    }
    Ok(vol6)
}

// Keep bounded work even when triangle soup shifts many corners differently.
const SHIFT_CAP: usize = 8;

#[derive(Default)]
struct JoinEnvelope {
    extent: Vector3<f32>,
    shifts: [Vector3<f64>; SHIFT_CAP],
    count: usize,
    overflow: bool,
    max_shift: Vector3<f64>,
}

impl JoinEnvelope {
    fn include(&mut self, source: [f32; 3], point: [f64; 3]) {
        let shift = Vector3::from(point) - Vector3::from(source.map(f64::from));
        for (axis, value) in source.into_iter().enumerate() {
            self.extent[axis] = self.extent[axis].max(value.abs());
            self.max_shift[axis] = self.max_shift[axis].max(shift[axis].abs());
        }
        if shift == Vector3::zeros() {
            return;
        }
        if self.overflow || self.shifts[..self.count].contains(&shift) {
            return;
        }
        if self.count == SHIFT_CAP {
            self.overflow = true;
        } else {
            self.shifts[self.count] = shift;
            self.count += 1;
        }
    }

    fn project(&self, normal: &Vector3<f64>) -> f64 {
        if self.overflow {
            return normal.abs().dot(&self.max_shift);
        }
        self.shifts[..self.count]
            .iter()
            .map(|shift| normal.dot(shift).abs())
            .fold(0.0, f64::max)
    }
}

/// A four-face shell with a single split corner on one original piece can have
/// volume below one source ULP (e.g. a needle tetrahedron). Accept it only when
/// both weld endpoints enclose nonzero volume and every vertex separates from
/// its opposite face beyond one source rounding step.
fn one_corner_split(
    mesh: &Mesh,
    comp: &[usize],
    flip: &[bool],
    corners: &dyn Fn(usize, bool) -> Tri,
    steps: &Vector3<f64>,
) -> bool {
    let positions = mesh.positions.as_chunks::<3>().0;
    let faces = mesh.indices.as_chunks::<3>().0;
    let mut split = None;
    let mut moved = 0usize;
    for &t in comp {
        for (i, point) in faces[t].into_iter().zip(corners(t, false)) {
            let source = positions[i as usize].map(f64::from);
            if source == point {
                continue;
            }
            if *split.get_or_insert((source, point)) != (source, point) {
                return false;
            }
            moved += 1;
        }
    }
    let Some((source, representative)) = split else {
        return false;
    };
    if moved != 1
        && comp
            .iter()
            .flat_map(|&t| corners(t, false))
            .filter(|&p| p == representative)
            .count()
            != moved + 1
    {
        return false;
    }
    let alternate = comp
        .iter()
        .map(|&t| corners(t, flip[t]).map(|p| if p == representative { source } else { p }));
    if joined_volume6_of(alternate) == 0.0 {
        return false;
    }

    let mut opposite = comp
        .iter()
        .map(|&t| corners(t, false))
        .filter(|face| !face.contains(&representative));
    let Some([b, c, d]) = opposite.next() else {
        return false;
    };
    if opposite.next().is_some() {
        return false;
    }
    [representative, source].into_iter().all(|a| {
        outside_rounded_fan([b, c, d], a, steps)
            && outside_rounded_fan([a, c, d], b, steps)
            && outside_rounded_fan([a, b, d], c, steps)
            && outside_rounded_fan([a, b, c], d, steps)
    })
}

/// Separating-axis check between a triangle `rim` and a rounding box of radius
/// `steps` around `centre`. Rejects planar fans that only gain volume from f32
/// rounding while preserving genuine thin tetrahedra.
fn outside_rounded_fan(rim: Tri, centre: [f64; 3], steps: &Vector3<f64>) -> bool {
    let centre = Vector3::from(centre);
    let points = rim.map(|p| Vector3::from(p) - centre);
    let separated = |axis: Vector3<f64>| {
        let radius = axis.abs().dot(steps) * (1.0 + f64::from(f32::EPSILON));
        let dots = points.map(|p| axis.dot(&p));
        dots.iter().all(|&d| d > radius) || dots.iter().all(|&d| d < -radius)
    };
    let [a, b, c] = rim.map(Vector3::from);
    let edges = [b - a, c - b, a - c];
    separated((b - a).cross(&(c - a)))
        || [Vector3::x(), Vector3::y(), Vector3::z()]
            .into_iter()
            .any(|axis| separated(axis) || edges.iter().any(|edge| separated(edge.cross(&axis))))
}
