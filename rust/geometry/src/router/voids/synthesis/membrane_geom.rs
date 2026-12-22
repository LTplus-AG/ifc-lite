// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cap-triangle geometry for `membrane.rs`: the triangle and region records,
//! sample and probe points, and the point-on-cap test. Split out to keep
//! `membrane.rs` under its line budget.
use crate::Mesh;

/// A triangle's corners, its (unnormalised) normal and that normal's length.
pub(super) type TriGeometry = ([[f64; 3]; 3], [f64; 3], f64);

/// The [`TriGeometry`] of `tri`, or `None` when an index names no vertex (on
/// wasm32 the offset itself could wrap onto an unrelated one).
pub(super) fn tri_geometry(m: &Mesh, tri: &[u32]) -> Option<TriGeometry> {
    let p = |i: u32| -> Option<[f64; 3]> {
        let at = (i as usize).checked_mul(3)?;
        let v = m.positions.get(at..)?.first_chunk::<3>()?;
        Some([v[0] as f64, v[1] as f64, v[2] as f64])
    };
    let corners = [p(tri[0])?, p(tri[1])?, p(tri[2])?];
    let (n, nl) = normal_of(&corners);
    Some((corners, n, nl))
}

/// The (unnormalised) normal of a triangle and its length.
fn normal_of([a, b, c]: &[[f64; 3]; 3]) -> ([f64; 3], f64) {
    let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
    ];
    (n, (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt())
}

/// A cap triangle: its index in the cutter, plane bucket, facing (1 along the
/// axis, 0 against it), area, corners, and its corners on a grid of
/// `cell / KEY_CELLS`, in corner order (`keys`, for its edges) and sorted
/// (`key`: equal for a repeated triangle, also when the two solids'
/// placements round its corners apart).
pub(super) struct CapTri {
    pub tri: usize,
    pub bucket: i64,
    pub facing: usize,
    pub area: f64,
    pub corners: [[f64; 3]; 3],
    pub keys: [[i64; 3]; 3],
    pub key: [[i64; 3]; 3],
}

/// What the point-on-cap test reads of a [`CapTri`]: unit normal and plane
/// offset, its corners laterally, and its lateral box widened by the plane
/// tolerance (a quick miss). Made only where a bucket is sampled.
pub(super) struct CapFace {
    normal: [f64; 3],
    offset: f64,
    lateral: [[f64; 2]; 3],
    bounds: [[f64; 2]; 2],
    inv_area: f64,
}

/// A repeated triangle or edge is found by its corners on a grid this many
/// times finer than a bucket cell (0.5 µm at the smallest cell). One
/// straddling a grid line is not found, and is sampled or probed instead.
pub(super) const KEY_CELLS: f64 = 1024.0;

impl CapTri {
    pub(super) fn new(
        tri: usize,
        bucket: i64,
        facing: usize,
        (corners, _, nl): TriGeometry,
        cell: f64,
    ) -> Self {
        let quantum = cell / KEY_CELLS;
        // Rounded half away from zero by hand: `f64::round` is a libm call
        // on baseline x86_64, nine per cap. NaN lands on 0, as `round` would.
        let grid = |x: f64| {
            let y = x / quantum;
            (if y >= 0.0 { y + 0.5 } else { y - 0.5 }) as i64
        };
        let keys = corners.map(|q| q.map(grid));
        let mut key = keys;
        key.sort_unstable();
        CapTri {
            tri,
            bucket,
            facing,
            area: 0.5 * nl,
            corners,
            keys,
            key,
        }
    }

    /// Edge `e` (corner `e` to the next) as its two corner keys, ordered.
    pub(super) fn edge(&self, e: usize) -> [[i64; 3]; 2] {
        let (a, b) = (self.keys[e], self.keys[(e + 1) % 3]);
        if a <= b {
            [a, b]
        } else {
            [b, a]
        }
    }

    /// Sum of the edge lengths.
    pub(super) fn perimeter(&self) -> f64 {
        let q = &self.corners;
        let length = |a: [f64; 3], b: [f64; 3]| {
            ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2) + (b[2] - a[2]).powi(2)).sqrt()
        };
        length(q[0], q[1]) + length(q[1], q[2]) + length(q[2], q[0])
    }
}

impl CapFace {
    pub(super) fn new(corners: &[[f64; 3]; 3], uv: &[[f64; 3]; 2], cell: f64) -> Self {
        let (n, nl) = normal_of(corners);
        let normal = n.map(|x| x / nl);
        let lateral = corners.map(|q| project(uv, q));
        let (mut lo, mut hi) = (lateral[0], lateral[0]);
        for p in &lateral[1..] {
            for k in 0..2 {
                lo[k] = if p[k] < lo[k] { p[k] } else { lo[k] };
                hi[k] = if p[k] > hi[k] { p[k] } else { hi[k] };
            }
        }
        CapFace {
            normal,
            offset: normal[0] * corners[0][0]
                + normal[1] * corners[0][1]
                + normal[2] * corners[0][2],
            inv_area: 1.0 / signed_area(&lateral),
            lateral,
            bounds: [lo.map(|x| x - cell), hi.map(|x| x + cell)],
        }
    }

    /// Whether `s` (lateral `at`) is within `tol` of this cap's plane and in
    /// its lateral box. Most candidates miss the box.
    fn on_plane(&self, s: [f64; 3], at: [f64; 2], tol: f64) -> bool {
        let [lo, hi] = self.bounds;
        if !(at[0] >= lo[0] && at[0] <= hi[0] && at[1] >= lo[1] && at[1] <= hi[1]) {
            return false;
        }
        let off = self.normal[0] * s[0] + self.normal[1] * s[1] + self.normal[2] * s[2];
        (off - self.offset).abs() <= tol
    }

    /// Whether `s` (lateral `at`) is within `tol` of this cap's plane and
    /// inside it.
    pub(super) fn holds(&self, s: [f64; 3], at: [f64; 2], tol: f64) -> bool {
        self.on_plane(s, at, tol) && inside(self, at)
    }

    /// As [`CapFace::holds`], or at most `slack` (no more than `tol`) outside
    /// one of the cap's edges.
    pub(super) fn nearly_holds(&self, s: [f64; 3], at: [f64; 2], tol: f64, slack: f64) -> bool {
        let gap = |e: usize| segment_gap(self.lateral[e], self.lateral[(e + 1) % 3], at);
        self.on_plane(s, at, tol) && (inside(self, at) || (0..3).any(|e| gap(e) <= slack))
    }
}

/// Two sides of a membrane region give up the same area when they differ by
/// at most this fraction of the larger. Unit: dimensionless.
const MEMBRANE_AREA_REL: f64 = 1.0e-4;

/// Rounding apart the two sides' outlines may add to [`MEMBRANE_AREA_REL`], up
/// to this fraction of the larger side. A cap doubled on one side makes a
/// difference of half, which must not pass. Unit: dimensionless.
const ROUNDING_AREA_REL_MAX: f64 = 0.25;

/// Linked cap triangles, judged together.
#[derive(Clone, Copy)]
pub(super) struct Region {
    /// Area against and along the axis.
    pub area: [f64; 2],
    /// Every triangle is covered.
    pub covered: bool,
    /// Some triangle repeats no opposite one, so the outlines may differ.
    pub sampled: bool,
    /// How much area rounding the outlines apart can move.
    pub rounding: f64,
}

impl Region {
    /// Covered, with both facings giving up the same area. Written to fail on
    /// a NaN area, which keeps the region.
    pub(super) fn goes(&self) -> bool {
        let [neg, pos] = self.area;
        let larger = neg.max(pos);
        let rounding = self.rounding.min(ROUNDING_AREA_REL_MAX * larger);
        self.covered && (neg - pos).abs() <= rounding.max(MEMBRANE_AREA_REL * larger)
    }
}

/// `q` in the lateral basis `uv`.
pub(super) fn project(uv: &[[f64; 3]; 2], q: [f64; 3]) -> [f64; 2] {
    [q[0] * uv[0][0] + q[1] * uv[0][1] + q[2] * uv[0][2], q[0] * uv[1][0] + q[1] * uv[1][1] + q[2] * uv[1][2]]
}

/// Slack on a normalised barycentric weight: a point this far outside a
/// triangle's edge still lies on it, so a point on an edge two triangles
/// share belongs to both. Unit: dimensionless.
const BARYCENTRIC_SLACK: f64 = 1.0e-9;

/// Where f32 spacing allows, the most [`lateral_inset`] reaches, so the
/// coverage test does not widen with the cutter's depth. Unit: model units (m).
const LATERAL_INSET_MAX: f64 = 1.0e-3;

/// How far apart rounding may leave the two solids' copies of one outline, as
/// a fraction of the largest coordinate: at least eight f32 steps. Unit: dimensionless.
const ROUNDING_REL: f64 = 8.0 * f32::EPSILON as f64;

/// [`ROUNDING_REL`] at the largest coordinate of a cutter's `positions`, at
/// most a bucket cell.
pub(super) fn rounding_slack(positions: &[f32], cell: f64) -> f64 {
    let far = positions
        .iter()
        .fold(0.0_f32, |a, x| if x.abs() > a { x.abs() } else { a });
    cell.min(far as f64 * ROUNDING_REL)
}

/// How far in a triangle's corners are sampled; its edges are probed twice
/// as far out. [`LATERAL_INSET_MAX`], or [`ROUNDING_REL`] at the triangle's
/// largest coordinate where that is more (so rounding apart the two solids'
/// positions is not read as an overhang), and in any case at most a bucket
/// cell.
pub(super) fn lateral_inset(q: &[[f64; 3]; 3], cell: f64) -> f64 {
    let far = q.iter().flatten().fold(0.0_f64, |a, x| if x.abs() > a { x.abs() } else { a });
    cell.min(LATERAL_INSET_MAX.max(far * ROUNDING_REL))
}

/// Three points just outside edge `e` (corner `e` to the next), pushed
/// `reach` outward in the triangle's plane: off its midpoint and off the two
/// points `reach` in from its ends, so a sliver another cap adds at a corner
/// of the outline is found too. A needle edge gives NaN points, which lie on
/// no cap.
pub(super) fn edge_probes(q: &[[f64; 3]; 3], e: usize, reach: f64) -> [[f64; 3]; 3] {
    let (p, r, w) = (q[e], q[(e + 1) % 3], q[(e + 2) % 3]);
    let edge: [f64; 3] = std::array::from_fn(|k| r[k] - p[k]);
    let to_w: [f64; 3] = std::array::from_fn(|k| w[k] - p[k]);
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let along = dot(to_w, edge) / dot(edge, edge);
    let inward: [f64; 3] = std::array::from_fn(|k| to_w[k] - edge[k] * along);
    let scale = reach / dot(inward, inward).sqrt();
    let end = (reach / dot(edge, edge).sqrt()).min(0.5);
    [0.5, end, 1.0 - end].map(|t| std::array::from_fn(|k| p[k] + edge[k] * t - inward[k] * scale))
}

/// Points spread across a triangle: its corners pulled `inset` toward the
/// centroid (at most halfway), the centroid, and the points halfway from the
/// centroid to each corner and to each edge midpoint. The corners catch a cap
/// that overhangs its partner by more than the inset at a corner.
pub(super) fn samples(q: &[[f64; 3]; 3], inset: f64) -> [[f64; 3]; 10] {
    let lerp = |a: [f64; 3], b: [f64; 3], t: f64| std::array::from_fn(|k| a[k] + (b[k] - a[k]) * t);
    let mid = |a: [f64; 3], b: [f64; 3]| lerp(a, b, 0.5);
    let g: [f64; 3] = std::array::from_fn(|k| (q[0][k] + q[1][k] + q[2][k]) / 3.0);
    let corner = |a: [f64; 3]| {
        let len = ((g[0] - a[0]).powi(2) + (g[1] - a[1]).powi(2) + (g[2] - a[2]).powi(2)).sqrt();
        lerp(a, g, (inset / len).min(0.5))
    };
    [corner(q[0]), corner(q[1]), corner(q[2]), g, mid(g, q[0]), mid(g, q[1]), mid(g, q[2]),
        mid(g, mid(q[0], q[1])), mid(g, mid(q[1], q[2])), mid(g, mid(q[2], q[0]))]
}

/// Twice the signed area of a lateral triangle.
fn signed_area(t: &[[f64; 2]; 3]) -> f64 {
    (t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0])
}

/// Distance from `p` to the segment `a`-`b`. NaN, so near nothing, when the
/// segment is a point.
fn segment_gap(a: [f64; 2], b: [f64; 2], p: [f64; 2]) -> f64 {
    let (d, q) = ([b[0] - a[0], b[1] - a[1]], [p[0] - a[0], p[1] - a[1]]);
    let t = ((q[0] * d[0] + q[1] * d[1]) / (d[0] * d[0] + d[1] * d[1])).clamp(0.0, 1.0);
    ((q[0] - d[0] * t).powi(2) + (q[1] - d[1] * t).powi(2)).sqrt()
}

/// Whether `p` lies in the cap's lateral triangle, edges included (a sample on
/// an edge two triangles share belongs to both). A zero-area triangle has an
/// infinite or NaN `inv_area` and holds nothing.
fn inside(c: &CapFace, p: [f64; 2]) -> bool {
    let t = &c.lateral;
    let cross = |a: [f64; 2], b: [f64; 2]| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    c.inv_area.is_finite()
        && [cross(t[0], t[1]), cross(t[1], t[2]), cross(t[2], t[0])]
            .iter()
            .all(|x| x * c.inv_area >= -BARYCENTRIC_SLACK)
}
