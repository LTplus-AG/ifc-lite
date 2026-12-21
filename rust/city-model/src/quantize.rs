// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one rule for what may be lost when f64 source geometry becomes f32
//! feature-local vertices, shared by surfaces, height grids and grid seams.
//! Every check is made on the vertices as they are emitted.

use crate::plan_check::{bounds, first_overlap, rings_hold, units, TooLarge, P2};
use crate::CityError;
use ifc_lite_geometry::cmp_f64_nan_last;
use ifc_lite_geometry::math::v3::{add, cross, dot, norm, normalize, sub, tri_normal, V3};

/// Narrowest grid triangle that rounding leaves true, in units of the movement.
const MIN_HEIGHT: f64 = 50.0;

/// How far rounding may move a vertex up or down. Heights are lengths even where
/// the horizontal axes are degrees, so this is a millimetre (for metres) and no
/// height is ever compared with a horizontal size.
const VERTICAL_TOLERANCE: f64 = 1e-3;

/// How far triangles of one surface may reach into each other, in units of the
/// movement. Nearly straight corners turn over by less than this.
const OVERLAP_TOLERANCE: f64 = 4.0;

/// How much of its area a surface may gain, lose or turn out of its plane.
const AREA_TOLERANCE: f64 = 5e-2;

/// The largest movement of a shape's vertices by rounding, along each axis. The
/// axes stay apart: one of them may round exactly, or have another unit.
#[derive(Clone, Copy, Default)]
pub(crate) struct Movement([f64; 3]);
impl Movement {
    pub(crate) fn include(&mut self, other: Self) {
        self.0 = std::array::from_fn(|k| self.0[k].max(other.0[k]));
    }
    pub(crate) fn between(from: V3, to: V3) -> Self {
        Self(sub(to, from).map(f64::abs))
    }
}

fn invalid(message: String) -> CityError {
    CityError::Invalid(message)
}

/// `point` relative to `frame` as f32, plus how far rounding moved it.
pub(crate) fn localize(point: V3, frame: V3) -> Result<([f32; 3], Movement), CityError> {
    let exact = sub(point, frame);
    let local = exact.map(|v| v as f32);
    if local.iter().any(|v| !v.is_finite()) {
        return Err(invalid("feature span exceeds f32 coordinates".into()));
    }
    Ok((local, Movement::between(exact, local.map(f64::from))))
}

/// Where `point` is once a feature with this `frame` has been emitted.
pub(crate) fn emitted(point: V3, frame: V3) -> Result<V3, CityError> {
    Ok(add(frame, localize(point, frame)?.0.map(f64::from)))
}

pub(crate) fn too_large(_: TooLarge) -> CityError {
    CityError::Limit("shape is too large to check for overlaps".into())
}

/// Metres in one degree along a meridian. Only the order of magnitude matters:
/// it separates what is steep from what is flat.
const METRES_PER_DEGREE: f64 = 111_320.0;

/// A surface that extends less far along x and y could be one in degrees, where
/// this is two kilometres. In metres it is a piece of two centimetres.
const SMALL_IN_DEGREES: f64 = 2e-2;

/// Refuse a planar surface that rounding changed visibly. `rings` are open source
/// rings, `rounded` their emitted vertices around `frame` in the same order,
/// `triangles` the emitted ones and `normal` the source normal.
///
/// What a slanted surface shows depends on the unit of its horizontal axes. The
/// source may not say which it is, so a surface that could be in degrees has to
/// hold both in metres and in degrees.
pub(crate) fn check_surface(
    rings: &[Vec<V3>],
    rounded: &[V3],
    triangles: &[[usize; 3]],
    normal: V3,
    frame: V3,
    moved: Movement,
    max_bytes: usize,
) -> Result<(), CityError> {
    let distorted = || invalid("f32 coordinate quantization distorted tessellated surface".into());
    if moved.0[2] > VERTICAL_TOLERANCE || triangles.is_empty() {
        return Err(distorted());
    }
    let anchor = rings[0][0];
    let [x0, y0, x1, y1] = bounds(rings.iter().flatten().map(|p| [p[0], p[1]]));
    let degrees = [x0, y0, x1, y1].iter().all(|v| v.abs() <= 360.0) && (x1 - x0).max(y1 - y0) < SMALL_IN_DEGREES;
    for scale in [Some(1.0), degrees.then_some(METRES_PER_DEGREE)].into_iter().flatten() {
        let metres = |p: V3| [p[0] * scale, p[1] * scale, p[2]];
        let source: Vec<Vec<V3>> = rings.iter().map(|r| r.iter().map(|&p| metres(sub(p, anchor))).collect()).collect();
        let drawn: Vec<V3> = rounded.iter().map(|&p| metres(p)).collect();
        if !areas_hold(&source, &drawn, triangles) {
            return Err(distorted());
        }
        let plane = Plane::new([normal[0], normal[1], normal[2] * scale]).ok_or_else(distorted)?;
        let shift = |p: V3, r: V3| plane.shift(metres(sub(r, sub(p, frame))));
        let mut rest = rounded;
        let mut moved: P2 = [0.0; 2];
        let mut off = [f64::INFINITY, f64::NEG_INFINITY];
        let mut after = Vec::with_capacity(rings.len());
        for (ring, flat) in rings.iter().zip(&source) {
            let (drawn, tail) = rest.split_at(ring.len());
            rest = tail;
            let mut seen = Vec::with_capacity(ring.len());
            for ((&p, &r), &at) in ring.iter().zip(drawn).zip(flat) {
                let (at, (by, out)) = (plane.flat(at), shift(p, r));
                off = [off[0].min(out), off[1].max(out)];
                moved = [0, 1].map(|k| moved[k].max(by[k].abs()));
                seen.push([at[0] + by[0], at[1] + by[1]]);
            }
            after.push(seen);
        }
        // Vertices that left the plane together are still flat. Apart, they bend it.
        moved = moved.map(|k| k.max(off[1] - off[0]));
        let before: Vec<Vec<P2>> = source.iter().map(|r| r.iter().map(|&p| plane.flat(p)).collect()).collect();
        if !rings_hold(&before, &after, moved, max_bytes).map_err(too_large)? {
            return Err(distorted());
        }
    }
    // Overlaps are looked for in the view that the triangles were cut in: a source
    // that is not quite flat may fold a sliver in any other.
    let axes = widest_view(normal);
    let moved: P2 = axes.map(|k| moved.0[k]);
    // In units of the movement, because the two axes may have different units.
    let unit = units(rings.iter().flatten().map(|&p| sub(p, anchor)).map(|p| axes.map(|k| p[k])), moved);
    let corner = |i: usize| [0, 1].map(|k| rounded[i][axes[k]] / unit[k]);
    let tolerance = if moved != [0.0; 2] { OVERLAP_TOLERANCE } else { 0.0 };
    match first_overlap(triangles.len(), |t| triangles[t].map(corner), tolerance, max_bytes) {
        Ok(None) => Ok(()),
        Ok(Some(_)) => Err(invalid("surface lies on top of itself".into())),
        Err(error) => Err(too_large(error)),
    }
}

/// The two axes, in right-handed order, that show most of a surface.
pub(crate) fn widest_view(normal: V3) -> [usize; 2] {
    let axis = (0..3)
        .max_by(|&a, &b| cmp_f64_nan_last(normal[a].abs(), normal[b].abs()))
        .unwrap_or(2);
    [[1, 2], [2, 0], [0, 1]][axis]
}

/// The plane of a surface, seen straight on. Only here is a gap as wide as it is
/// in space, whichever axis moves its edges.
struct Plane {
    normal: V3,
    /// Level if the surface is steep, along x if it is flat; then up the slope.
    axes: [V3; 2],
}

impl Plane {
    fn new(normal: V3) -> Option<Self> {
        let n = normalize(normal, f64::MIN_POSITIVE)?;
        let level = n[2].abs() >= n[0].abs().max(n[1].abs());
        let first = if level { sub([1.0, 0.0, 0.0], n.map(|v| v * n[0])) } else { [-n[1], n[0], 0.0] };
        let first = normalize(first, f64::MIN_POSITIVE)?;
        Some(Self { normal: n, axes: [first, cross(n, first)] })
    }

    fn flat(&self, p: V3) -> P2 {
        self.axes.map(|axis| dot(p, axis))
    }

    /// How far a vertex that rounding moved by `by` went within the plane, and
    /// out of it sideways. `VERTICAL_TOLERANCE` limits how far heights bend it.
    fn shift(&self, by: V3) -> (P2, f64) {
        (self.flat(by), dot([by[0], by[1], 0.0], self.normal))
    }
}

/// Whether the triangles and every ring keep their size as emitted, heights
/// included. No ring may be turned by sideways movement either; turning by a
/// height is limited by `VERTICAL_TOLERANCE` alone.
fn areas_hold(rings: &[Vec<V3>], rounded: &[V3], triangles: &[[usize; 3]]) -> bool {
    let same = |was: f64, is: f64| (is - was).abs() <= AREA_TOLERANCE * was;
    let source: Vec<V3> = rings.iter().flatten().copied().collect();
    let total = |p: &[V3]| triangles.iter().map(|t| norm(tri_normal(p[t[0]], p[t[1]], p[t[2]]))).sum();
    if !same(total(&source), total(rounded)) {
        return false;
    }
    let area = |count: usize, at: &dyn Fn(usize) -> V3| {
        (2..count).fold([0.0; 3], |sum, i| add(sum, tri_normal(at(0), at(i - 1), at(i))))
    };
    let mut rest = rounded;
    rings.iter().all(|ring| {
        let (after, tail) = rest.split_at(ring.len());
        rest = tail;
        let was = area(ring.len(), &|i| ring[i]);
        let emitted = area(ring.len(), &|i| after[i]);
        let turned = sub(area(ring.len(), &|i| [after[i][0], after[i][1], ring[i][2]]), was);
        // A hole without an area has none to lose; `rings_hold` checks its gaps.
        let reach = ring.iter().map(|&p| sub(p, ring[0])).map(|p| dot(p, p)).fold(0.0, f64::max);
        norm(was) <= reach * 1e-12 || (same(norm(was), norm(emitted)) && norm(turned) <= AREA_TOLERANCE * norm(was))
    })
}

/// Order a terrain triangle so it faces source +Z. Also returns the upward
/// normal (twice the area long) and whether the given order already faced up.
pub(crate) fn upward(points: [V3; 3], what: &str) -> Result<([usize; 3], V3, bool), CityError> {
    let n = tri_normal(points[0], points[1], points[2]);
    if n.iter().any(|v| !v.is_finite()) || n[2] == 0.0 {
        return Err(invalid(format!("{what} has nonfinite/zero projected area")));
    }
    Ok(if n[2] < 0.0 {
        ([0, 2, 1], n.map(|v| -v), false)
    } else {
        ([0, 1, 2], n, true)
    })
}

/// The f32 form of an upward terrain triangle, refused if it collapsed, turned
/// over or lost its shape.
pub(crate) fn localize_upward(
    points: [V3; 3],
    frame: V3,
    normal: V3,
    what: &str,
) -> Result<[[f32; 3]; 3], CityError> {
    let mut local = [[0.0f32; 3]; 3];
    for (slot, point) in local.iter_mut().zip(points) {
        *slot = localize(point, frame)?.0;
    }
    check_upward(points.map(|p| sub(p, frame)), local.map(|p| p.map(f64::from)), normal, what)?;
    Ok(local)
}

/// Refuse an upward terrain triangle that is not `drawn` as it was.
pub(crate) fn check_upward(points: [V3; 3], drawn: [V3; 3], normal: V3, what: &str) -> Result<(), CityError> {
    let rounded = tri_normal(drawn[0], drawn[1], drawn[2]);
    if rounded.iter().any(|v| !v.is_finite()) || rounded[2] <= 0.0 || dot(rounded, normal) <= 0.0 {
        return Err(invalid(format!(
            "f32 coordinate quantization collapsed or inverted {what}"
        )));
    }
    let mut moved = Movement::default();
    for (from, to) in points.into_iter().zip(drawn) {
        moved.include(Movement::between(from, to));
    }
    let [x, y, z] = moved.0;
    if z > VERTICAL_TOLERANCE || ([x, y] != [0.0; 2] && narrowest(points, [x, y]) < MIN_HEIGHT) {
        return Err(invalid(format!(
            "f32 coordinate quantization distorted {what}"
        )));
    }
    Ok(())
}

/// The smallest height of a triangle in plan, in units of the movement. In plan
/// only: a difference in height must not make up for a thin triangle.
fn narrowest(points: [V3; 3], moved: P2) -> f64 {
    let unit = units(points.map(|p| [p[0], p[1]]), moved);
    let edge = |i: usize| [0, 1].map(|k| (points[(i + 1) % 3][k] - points[i][k]) / unit[k]);
    let (u, v, w) = (edge(0), edge(1), edge(2));
    let longest = [u, v, w].iter().map(|e| e[0].hypot(e[1])).fold(0.0, f64::max);
    (u[0] * v[1] - u[1] * v[0]).abs() / longest
}
