// SPDX-License-Identifier: MPL-2.0

//! Volume evaluation for ordinary closed components and closure validation for
//! boundary-joined components (#15035). Joining the rims of two facing or
//! touching open sheets can pair every edge without enclosing a real solid;
//! require a newly joined component to enclose volume beyond source `f32`
//! rounding and weld displacement.

use crate::kernel::arrangement::Tri;
use crate::kernel::signed_volume::{
    aabb_centre, joined_volume6_of, signed_volume6_dyn, sum_about,
};
use crate::Mesh;

#[inline]
fn sub3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline]
fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn dot3(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn abs_dot3(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    a[0].abs() * b[0] + a[1].abs() * b[1] + a[2].abs() * b[2]
}

/// Signed sixfold volume of a component that closed without joining corners,
/// about its AABB centre as in `signed_volume6_of`. Every welded vertex is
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
    let tri = |i: usize| {
        let t = comp[i];
        corners(t, flip[t])
    };
    let pieces = if open_seeds.is_empty() {
        0
    } else {
        comp.iter().filter(|&&t| open_seeds[t]).count()
    };
    if pieces == 0 {
        return Ok(signed_volume6_dyn(comp.len(), &tri));
    }

    let vol6 = joined_volume6_of(comp.len(), &tri);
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
            let [a, b, c] = corners(t, false);
            let normal = cross3(sub3(b, a), sub3(c, a));
            abs_dot3(&normal, &steps) + envelope.project(&normal)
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
    extent: [f32; 3],
    shifts: [[f64; 3]; SHIFT_CAP],
    count: usize,
    overflow: bool,
    max_shift: [f64; 3],
}

impl JoinEnvelope {
    fn include(&mut self, source: [f32; 3], point: [f64; 3]) {
        let shift = sub3(point, source.map(f64::from));
        for (axis, value) in source.into_iter().enumerate() {
            self.extent[axis] = self.extent[axis].max(value.abs());
            self.max_shift[axis] = self.max_shift[axis].max(shift[axis].abs());
        }
        if shift == [0.0; 3] {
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

    fn project(&self, normal: &[f64; 3]) -> f64 {
        if self.overflow {
            return abs_dot3(normal, &self.max_shift);
        }
        self.shifts[..self.count]
            .iter()
            .map(|shift| dot3(normal, shift).abs())
            .fold(0.0, f64::max)
    }
}

/// A four-face shell with a single split corner on one original piece can have
/// volume below one source ULP (e.g. a needle tetrahedron). Accept it only when
/// both weld endpoints enclose nonzero volume and every vertex separates from
/// its opposite face beyond one source rounding step.
#[cold]
#[inline(never)]
fn one_corner_split(
    mesh: &Mesh,
    comp: &[usize],
    flip: &[bool],
    corners: &dyn Fn(usize, bool) -> Tri,
    steps: &[f64; 3],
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
    let alternate = |i: usize| {
        let t = comp[i];
        corners(t, flip[t]).map(|p| if p == representative { source } else { p })
    };
    if joined_volume6_of(comp.len(), &alternate) == 0.0 {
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
    for a in [representative, source] {
        for (rim, apex) in [([b, c, d], a), ([a, c, d], b), ([a, b, d], c), ([a, b, c], d)] {
            if !outside_rounded_fan(rim, apex, steps) {
                return false;
            }
        }
    }
    true
}

/// Separating-axis check between a triangle `rim` and a rounding box of radius
/// `steps` around `centre`. Rejects planar fans that only gain volume from f32
/// rounding while preserving genuine thin tetrahedra.
#[cold]
#[inline(never)]
fn outside_rounded_fan(rim: Tri, centre: [f64; 3], steps: &[f64; 3]) -> bool {
    let points = rim.map(|p| sub3(p, centre));
    let separated = |axis: [f64; 3]| {
        let radius = abs_dot3(&axis, steps) * (1.0 + f64::from(f32::EPSILON));
        let dots = points.map(|p| dot3(&axis, &p));
        dots.iter().all(|&d| d > radius) || dots.iter().all(|&d| d < -radius)
    };
    let [a, b, c] = rim;
    let edges = [sub3(b, a), sub3(c, b), sub3(a, c)];
    if separated(cross3(edges[0], sub3(c, a))) {
        return true;
    }
    for axis in [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]] {
        if separated(axis) {
            return true;
        }
        for edge in edges {
            if separated(cross3(edge, axis)) {
                return true;
            }
        }
    }
    false
}
