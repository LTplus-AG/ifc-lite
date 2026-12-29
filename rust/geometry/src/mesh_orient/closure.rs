// SPDX-License-Identifier: MPL-2.0

//! Volume evaluation for ordinary closed components and closure validation for
//! boundary-joined components (#15035). Joining the rims of two facing or
//! touching open sheets can pair every edge without enclosing a real solid;
//! require a newly joined component to enclose volume beyond source `f32`
//! rounding and weld displacement.

use crate::kernel::arrangement::Tri;
use crate::kernel::signed_volume::{centre, joined_volume6_of, tetra_volume6};
use crate::Mesh;
use super::weld::WeldTris;

#[inline]
fn sub3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[cold]
#[inline(never)]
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
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn closed_volume(
    vertices: &[[f64; 3]],
    tv: WeldTris<'_>,
    comp: &[usize],
    flip: &[bool],
) -> f64 {
    if comp.is_empty() {
        return 0.0;
    }
    let mut lo = [f64::MAX; 3];
    let mut hi = [f64::MIN; 3];
    if comp.len() == flip.len() {
        if vertices.is_empty() {
            return 0.0;
        }
        for p in vertices {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
    } else {
        for &t in comp {
            for p in &tv.corners(vertices, t, false) {
                for k in 0..3 {
                    lo[k] = lo[k].min(p[k]);
                    hi[k] = hi[k].max(p[k]);
                }
            }
        }
    }
    let o = centre(lo, hi);
    let mut total = 0.0;
    for &t in comp {
        let [a, b, c] = tv.corners(vertices, t, flip[t]);
        total += tetra_volume6(&a, &b, &c, &o);
    }
    total
}

/// For a component in the boundary-joined pass that includes `pieces > 0`
/// originally open pieces, return its signed sixfold volume, or `None` if
/// the join does not establish a real solid.
#[cold]
#[inline(never)]
pub(super) fn joined_component_volume(
    mesh: &Mesh,
    vertices: &[[f64; 3]],
    tv: WeldTris<'_>,
    comp: &[usize],
    pieces: usize,
    flip: &[bool],
) -> Option<f64> {
    let tri = |i: usize| {
        let t = comp[i];
        tv.corners(vertices, t, flip[t])
    };
    let vol6 = joined_volume6_of(comp.len(), &tri);
    if vol6 == 0.0 {
        return None;
    }
    let positions = mesh.positions.as_chunks::<3>().0;
    let faces = mesh.indices.as_chunks::<3>().0;
    let mut envelope = JoinEnvelope::default();
    for &t in comp {
        let face = faces[t];
        let pts = tv.corners(vertices, t, false);
        for k in 0..3 {
            envelope.include(positions[face[k] as usize], pts[k]);
        }
    }
    let mut steps = [0.0; 3];
    for k in 0..3 {
        let x = envelope.extent[k];
        steps[k] = f64::from(x.next_up()) - f64::from(x);
    }
    let mut uncertainty = 0.0;
    for &t in comp {
        let [a, b, c] = tv.corners(vertices, t, false);
        let normal = cross3(sub3(b, a), sub3(c, a));
        uncertainty += abs_dot3(&normal, &steps) + envelope.project(&normal);
    }
    // Each cross product has length 2A, so 1.5 * uncertainty bounds |6V| <= 1.5 * sum(2A * h).
    if vol6.abs() <= 1.5 * uncertainty
        && (comp.len() != 4
            || pieces != 1
            || !one_corner_split(mesh, vertices, tv, comp, flip, &steps, vol6))
    {
        return None;
    }
    Some(vol6)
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
    #[cold]
    #[inline(never)]
    fn include(&mut self, source: [f32; 3], point: [f64; 3]) {
        let shift = [
            point[0] - f64::from(source[0]),
            point[1] - f64::from(source[1]),
            point[2] - f64::from(source[2]),
        ];
        for axis in 0..3 {
            self.extent[axis] = self.extent[axis].max(source[axis].abs());
            self.max_shift[axis] = self.max_shift[axis].max(shift[axis].abs());
        }
        if shift == [0.0; 3] || self.overflow || self.shifts[..self.count].contains(&shift) {
            return;
        }
        if self.count == SHIFT_CAP {
            self.overflow = true;
        } else {
            self.shifts[self.count] = shift;
            self.count += 1;
        }
    }

    #[cold]
    #[inline(never)]
    fn project(&self, normal: &[f64; 3]) -> f64 {
        if self.overflow {
            return abs_dot3(normal, &self.max_shift);
        }
        let mut best = 0.0_f64;
        for shift in &self.shifts[..self.count] {
            best = best.max(dot3(normal, shift).abs());
        }
        best
    }
}

/// A four-face shell with a single split corner on one original piece can have
/// volume below one source ULP (e.g. a needle tetrahedron). Accept it only when
/// both weld endpoints enclose same-sign nonzero volume and every vertex
/// separates from its opposite face beyond one source rounding step.
#[cold]
#[inline(never)]
fn one_corner_split(
    mesh: &Mesh,
    vertices: &[[f64; 3]],
    tv: WeldTris<'_>,
    comp: &[usize],
    flip: &[bool],
    steps: &[f64; 3],
    vol6: f64,
) -> bool {
    let positions = mesh.positions.as_chunks::<3>().0;
    let faces = mesh.indices.as_chunks::<3>().0;
    let mut split = None;
    let mut moved = 0usize;
    for &t in comp {
        let face = faces[t];
        let pts = tv.corners(vertices, t, false);
        for k in 0..3 {
            let source = positions[face[k] as usize].map(f64::from);
            let point = pts[k];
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
    if moved != 1 {
        let mut rep_count = 0usize;
        for &t in comp {
            for p in tv.corners(vertices, t, false) {
                if p == representative {
                    rep_count += 1;
                }
            }
        }
        if rep_count != moved + 1 {
            return false;
        }
    }
    let alternate = |i: usize| {
        let t = comp[i];
        tv.corners(vertices, t, flip[t])
            .map(|p| if p == representative { source } else { p })
    };
    let alt_vol6 = joined_volume6_of(comp.len(), &alternate);
    if alt_vol6 == 0.0 || (alt_vol6 > 0.0) != (vol6 > 0.0) {
        return false;
    }

    let mut opposite = None;
    for &t in comp {
        let face = tv.corners(vertices, t, false);
        if !face.contains(&representative) {
            if opposite.is_some() {
                return false;
            }
            opposite = Some(face);
        }
    }
    let Some([b, c, d]) = opposite else {
        return false;
    };
    for a in [representative, source] {
        let verts = [a, b, c, d];
        for omit in 0..4 {
            let rim = [
                verts[(omit + 1) & 3],
                verts[(omit + 2) & 3],
                verts[(omit + 3) & 3],
            ];
            if !outside_rounded_fan(rim, verts[omit], steps) {
                return false;
            }
        }
    }
    true
}

#[cold]
#[inline(never)]
fn separated_along(points: &Tri, steps: &[f64; 3], axis: [f64; 3]) -> bool {
    let radius = abs_dot3(&axis, steps) * (1.0 + f64::from(f32::EPSILON));
    let mut all_pos = true;
    let mut all_neg = true;
    for p in points {
        let d = dot3(&axis, p);
        all_pos &= d > radius;
        all_neg &= d < -radius;
    }
    all_pos || all_neg
}

/// Separating-axis check between a triangle `rim` and a rounding box of radius
/// `steps` around `centre`. Rejects planar fans that only gain volume from f32
/// rounding while preserving genuine thin tetrahedra.
#[cold]
#[inline(never)]
fn outside_rounded_fan(rim: Tri, centre: [f64; 3], steps: &[f64; 3]) -> bool {
    let points = [
        sub3(rim[0], centre),
        sub3(rim[1], centre),
        sub3(rim[2], centre),
    ];
    let [a, b, c] = rim;
    let edges = [sub3(b, a), sub3(c, b), sub3(a, c)];
    if separated_along(&points, steps, cross3(edges[0], sub3(c, a))) {
        return true;
    }
    for k in 0..3 {
        let mut axis = [0.0; 3];
        axis[k] = 1.0;
        if separated_along(&points, steps, axis) {
            return true;
        }
        for edge in edges {
            if separated_along(&points, steps, cross3(edge, axis)) {
                return true;
            }
        }
    }
    false
}
