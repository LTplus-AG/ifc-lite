// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cap-triangle geometry for `membrane.rs`: the triangle and region records,
//! sample and probe points, and the point-on-cap test. Split out to keep
//! `membrane.rs` under its line budget.
use crate::math::{v2, v3};
use crate::mesh_check::signed_volume;
use crate::Mesh;
use rustc_hash::FxHashMap;
use std::cell::OnceCell;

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
    let n = v3::tri_normal(corners[0], corners[1], corners[2]);
    Some((corners, n, v3::norm(n)))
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
        let [a, b, c] = self.corners;
        v3::dist(a, b) + v3::dist(b, c) + v3::dist(c, a)
    }
}

impl CapFace {
    pub(super) fn new(corners: &[[f64; 3]; 3], uv: &[[f64; 3]; 2], cell: f64) -> Self {
        let n = v3::tri_normal(corners[0], corners[1], corners[2]);
        let nl = v3::norm(n);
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
            offset: v3::dot(normal, corners[0]),
            inv_area: 1.0 / signed_area(&lateral),
            lateral,
            bounds: [lo.map(|x| x - cell), hi.map(|x| x + cell)],
        }
    }

    /// How far `s` (lateral `at`) lies in front of this cap's plane, negative
    /// behind it, or `None` outside its lateral box. Most candidates miss the
    /// box.
    fn ahead(&self, s: [f64; 3], at: [f64; 2]) -> Option<f64> {
        let [lo, hi] = self.bounds;
        if !(at[0] >= lo[0] && at[0] <= hi[0] && at[1] >= lo[1] && at[1] <= hi[1]) {
            return None;
        }
        Some(v3::dot(self.normal, s) - self.offset)
    }

    /// Whether `s` (lateral `at`) is within `tol` of this cap's plane and in
    /// its lateral box.
    fn on_plane(&self, s: [f64; 3], at: [f64; 2], tol: f64) -> bool {
        self.ahead(s, at).is_some_and(|d| d.abs() <= tol)
    }
}

/// What the passes over the caps read: the caps, each bucket's caps by facing,
/// and the faces of the caps in the buckets that are sampled.
pub(super) struct Seams<'a> {
    pub caps: &'a [CapTri],
    pub sides: &'a FxHashMap<i64, [Vec<usize>; 2]>,
    pub faces: Vec<Option<CapFace>>,
    pub uv: &'a [[f64; 3]; 2],
    /// One bucket cell: how far apart caps of the same plane may be.
    pub tol: f64,
    pub cutter: &'a Mesh,
    /// [`Seams::slack`], which reads every position: only once it is needed.
    pub rounding: OnceCell<f64>,
    /// [`Seams::outward`], which reads every triangle: only once it is needed.
    pub winding: OnceCell<bool>,
}

impl Seams<'_> {
    /// [`rounding_slack`] of the cutter.
    pub(super) fn slack(&self) -> f64 {
        *self
            .rounding
            .get_or_init(|| rounding_slack(&self.cutter.positions, self.tol))
    }

    /// Whether the cutter's triangles face out of it. IFC bodies are not
    /// reliably wound that way.
    fn outward(&self) -> bool {
        *self
            .winding
            .get_or_init(|| signed_volume(self.cutter) >= 0.0)
    }

    /// Whether two solids whose caps lie `ahead` of each other ([`CapFace::ahead`])
    /// can be glued there: they may leave a gap of up to `tol`, but overlap by
    /// no more than the slack. The two end caps of ONE thin solid look the
    /// same but for the sign: each lies behind the other, the solid between.
    fn glued(&self, ahead: f64) -> bool {
        let apart = ahead.abs();
        apart <= ROUNDING_MIN
            || (apart <= self.tol && (apart <= self.slack() || (ahead > 0.0) == self.outward()))
    }

    /// Whether cap `o` covers the sample `s` (lateral `at`) of an opposite cap:
    /// `s` is inside it, where the two can be glued.
    pub(super) fn covers(&self, o: usize, s: [f64; 3], at: [f64; 2]) -> bool {
        self.faces[o]
            .as_ref()
            .is_some_and(|o| o.ahead(s, at).is_some_and(|ahead| self.glued(ahead)) && inside(o, at))
    }

    /// As [`Seams::covers`], for a sample `o` does not cover: `s` is at most
    /// `reach` (no more than `tol`) outside one of its edges.
    pub(super) fn nearly_covers(&self, o: usize, s: [f64; 3], at: [f64; 2], reach: f64) -> bool {
        self.faces[o].as_ref().is_some_and(|o| {
            o.ahead(s, at).is_some_and(|ahead| self.glued(ahead)) && beside(o, at, reach)
        })
    }

    /// Whether `s` (lateral `at`) is on the plane of cap `o` and inside it.
    pub(super) fn holds(&self, o: usize, s: [f64; 3], at: [f64; 2]) -> bool {
        self.faces[o]
            .as_ref()
            .is_some_and(|o| o.on_plane(s, at, self.tol) && inside(o, at))
    }

    /// As [`Seams::holds`], or at most `reach` (no more than `tol`) outside
    /// one of the cap's edges.
    pub(super) fn nearly_holds(&self, o: usize, s: [f64; 3], at: [f64; 2], reach: f64) -> bool {
        self.faces[o]
            .as_ref()
            .is_some_and(|o| o.on_plane(s, at, self.tol) && (inside(o, at) || beside(o, at, reach)))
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
    [v3::dot(q, uv[0]), v3::dot(q, uv[1])]
}

/// Slack on a normalised barycentric weight: a point this far outside a
/// triangle's edge still lies on it, so a point on an edge two triangles
/// share belongs to both. Unit: dimensionless.
const BARYCENTRIC_SLACK: f64 = 1.0e-9;

/// Where f32 spacing allows, the most [`lateral_inset`] reaches, so the
/// coverage test does not widen with the cutter's depth. Unit: model units (m).
const LATERAL_INSET_MAX: f64 = 1.0e-3;

/// The least it reaches far out, as a fraction of the largest coordinate: at
/// least eight f32 steps. Unit: dimensionless.
const LATERAL_INSET_REL: f64 = 8.0 * f32::EPSILON as f64;

/// How far apart rounding may leave the two solids' copies of one outline, in
/// f32 steps at the largest coordinate. Rounding moves each copy by at most
/// half a step per axis, so the two lie less than two steps apart. Two steps
/// are 0.015 mm at 100 m from the origin (there [`ROUNDING_MIN`] is more) and
/// 0.12 mm at 900 m. No wider: a seam that stays is an extra inner face, but a
/// real offset taken for rounding is lost geometry. Unit: f32 steps.
const ROUNDING_STEPS: f64 = 2.0;

/// The same near the origin, where f32 steps are finer than the digits a file
/// writes: outlines written with four decimals. Below the smallest bucket
/// cell. Unit: model units (m).
const ROUNDING_MIN: f64 = 1.0e-4;

/// [`ROUNDING_STEPS`] at the largest coordinate of a cutter's `positions`, at
/// least [`ROUNDING_MIN`] and at most a bucket cell.
fn rounding_slack(positions: &[f32], cell: f64) -> f64 {
    let far = positions
        .iter()
        .fold(0.0_f32, |a, x| if x.abs() > a { x.abs() } else { a });
    let step = (far.next_up() - far) as f64;
    cell.min(ROUNDING_MIN.max(ROUNDING_STEPS * step))
}

/// How far in a triangle's corners are sampled; its edges are probed twice
/// as far out. [`LATERAL_INSET_MAX`], or [`LATERAL_INSET_REL`] at the triangle's
/// largest coordinate where that is more (so rounding apart the two solids'
/// positions is not read as an overhang), and in any case at most a bucket
/// cell.
pub(super) fn lateral_inset(q: &[[f64; 3]; 3], cell: f64) -> f64 {
    let far = q.iter().flatten().fold(0.0_f64, |a, x| if x.abs() > a { x.abs() } else { a });
    cell.min(LATERAL_INSET_MAX.max(far * LATERAL_INSET_REL))
}

/// Three points just outside edge `e` (corner `e` to the next), pushed
/// `reach` outward in the triangle's plane: off its midpoint and off the two
/// points `reach` in from its ends, so a sliver another cap adds at a corner
/// of the outline is found too. A needle edge gives NaN points, which lie on
/// no cap.
pub(super) fn edge_probes(q: &[[f64; 3]; 3], e: usize, reach: f64) -> [[f64; 3]; 3] {
    let (p, r, w) = (q[e], q[(e + 1) % 3], q[(e + 2) % 3]);
    let (edge, to_w) = (v3::sub(r, p), v3::sub(w, p));
    let along = v3::dot(to_w, edge) / v3::dot(edge, edge);
    let inward = v3::sub(to_w, v3::scale(edge, along));
    let out = v3::scale(inward, reach / v3::norm(inward));
    let end = (reach / v3::norm(edge)).min(0.5);
    [0.5, end, 1.0 - end].map(|t| v3::sub(v3::add(p, v3::scale(edge, t)), out))
}

/// Points spread across a triangle: its corners pulled `inset` toward the
/// centroid (at most halfway), the centroid, and the points halfway from the
/// centroid to each corner and to each edge midpoint. The corners catch a cap
/// that overhangs its partner by more than the inset at a corner.
pub(super) fn samples(q: &[[f64; 3]; 3], inset: f64) -> [[f64; 3]; 10] {
    let lerp = |a: v3::V3, b: v3::V3, t: f64| v3::add(a, v3::scale(v3::sub(b, a), t));
    let mid = |a: v3::V3, b: v3::V3| lerp(a, b, 0.5);
    let g = v3::add(v3::add(q[0], q[1]), q[2]).map(|x| x / 3.0);
    let corner = |a: v3::V3| lerp(a, g, (inset / v3::dist(g, a)).min(0.5));
    [corner(q[0]), corner(q[1]), corner(q[2]), g, mid(g, q[0]), mid(g, q[1]), mid(g, q[2]),
        mid(g, mid(q[0], q[1])), mid(g, mid(q[1], q[2])), mid(g, mid(q[2], q[0]))]
}

/// Twice the signed area of a lateral triangle.
fn signed_area(t: &[[f64; 2]; 3]) -> f64 {
    v2::cross(v2::sub(t[1], t[0]), v2::sub(t[2], t[0]))
}

/// Distance from `p` to the segment `a`-`b`. NaN, so near nothing, when the
/// segment is a point.
fn segment_gap(a: [f64; 2], b: [f64; 2], p: [f64; 2]) -> f64 {
    let (d, q) = (v2::sub(b, a), v2::sub(p, a));
    let t = (v2::dot(q, d) / v2::dot(d, d)).clamp(0.0, 1.0);
    v2::norm(v2::sub(q, v2::scale(d, t)))
}

/// Whether `p` is at most `reach` from an edge of the cap's lateral triangle.
fn beside(c: &CapFace, p: [f64; 2], reach: f64) -> bool {
    let t = &c.lateral;
    (0..3).any(|e| segment_gap(t[e], t[(e + 1) % 3], p) <= reach)
}

/// Whether `p` lies in the cap's lateral triangle, edges included (a sample on
/// an edge two triangles share belongs to both). A zero-area triangle has an
/// infinite or NaN `inv_area` and holds nothing.
fn inside(c: &CapFace, p: [f64; 2]) -> bool {
    let t = &c.lateral;
    let cross = |a: v2::P2, b: v2::P2| v2::cross(v2::sub(b, a), v2::sub(p, a));
    c.inv_area.is_finite()
        && [cross(t[0], t[1]), cross(t[1], t[2]), cross(t[2], t[0])]
            .iter()
            .all(|x| x * c.inv_area >= -BARYCENTRIC_SLACK)
}
