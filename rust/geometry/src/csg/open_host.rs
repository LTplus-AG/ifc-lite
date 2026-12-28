// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A second cut for openings in a host whose surface has gaps (#14572).

use super::ClippingProcessor;
use crate::diagnostics::BoolOp;
use crate::kernel::arrangement::Tri;
use crate::kernel::mesh_bridge::subtract_from_capped;
use crate::mesh_check::{closure_pitch_in_units, Degenerate, EdgeLedger, Key3, VertexKey};
use crate::Mesh;
use rustc_hash::FxHashMap;

impl ClippingProcessor {
    /// The cut of `cutters` from `host`, made again with the gaps of the host
    /// capped. `first` is the open cut to improve on, `None` where the accept gates
    /// refused it. `None` where the second one is refused or has no less open edge
    /// away from the host's capped gaps.
    pub(super) fn recut_open_host(&self, first: Option<&Mesh>, host: &Mesh, cutters: &[&Mesh]) -> Option<Mesh> {
        // The kernel leaves out a triangle that names no vertex; the edge walk over
        // the host's gaps cannot.
        if !self.validate_mesh(host) {
            return None;
        }
        let (capped, caps) = subtract_from_capped(host, cutters, self.length_unit_scale)?;
        let capped = self.consolidate(capped);
        let usable = !capped.is_empty() && self.validate_mesh(&capped) && !self.is_refused(&capped);
        (usable && first.is_none_or(|first| is_less_open_off_caps(&capped, first, &caps, self.length_unit_scale)))
            .then_some(capped)
    }

    /// Whether the accept gates refuse `mesh`, without a record of it: it is not
    /// the result yet.
    fn is_refused(&self, mesh: &Mesh) -> bool {
        let failures = self.failure_count();
        let refused = self.accept_gates_reject(BoolOp::Difference, mesh);
        self.truncate_failures(failures);
        refused
    }
}

/// Whether the unintended open edges of `mesh` (those not covered by the host's
/// capped gaps `caps`) are surely shorter than those of `other`. Both ends of an
/// edge lie up to 0.87 steps from where they were, and a part of a step is left
/// off, so the length of each is known to 3 steps.
fn is_less_open_off_caps(mesh: &Mesh, other: &Mesh, caps: &[Tri], length_unit_scale: f64) -> bool {
    let ((length, edges), (most, others)) = (
        open_edges_off_caps(mesh, caps, length_unit_scale),
        open_edges_off_caps(other, caps, length_unit_scale),
    );
    length.saturating_add(edges.saturating_add(others).saturating_mul(3)) < most
}

/// The length of all open edge portions not covered by `caps`, in steps of the
/// 0.1 mm closure grid measured in the processor's length unit
/// (`length_unit_scale`), and the number of edges carrying uncovered length.
/// Unioning per-triangle covered parameter intervals keeps the score invariant
/// under edge subdivision and handles edges spanning multiple cap triangles.
fn open_edges_off_caps(mesh: &Mesh, caps: &[Tri], length_unit_scale: f64) -> (u64, u64) {
    let pitch = closure_pitch_in_units(length_unit_scale);
    let key_spec = VertexKey::GridDiv(pitch);
    let tol = 2.0 * pitch;
    let (mut length, mut edges) = (0u64, 0u64);
    let mut intervals = Vec::new();
    let ledger = EdgeLedger::build(mesh, key_spec, Degenerate::SkipTriangle);
    let unbalanced: Vec<(Key3, Key3, i64)> = ledger.unbalanced().collect();
    // Keep grid keys for edge cancellation, but measure cap coverage on the
    // unrounded f64 vertex coordinates so subdividing an edge near the 2*pitch
    // boundary cannot displace its midpoint across the cap tolerance.
    let unrounded = if !caps.is_empty() && !unbalanced.is_empty() {
        unrounded_edge_points(mesh, key_spec, &unbalanced)
    } else {
        FxHashMap::default()
    };
    for (a, b, net) in unbalanced {
        let steps = if caps.is_empty() {
            let [x, y, z] = [0, 1, 2].map(|k| b[k].abs_diff(a[k]) as f64);
            (x * x + y * y + z * z).sqrt() as u64
        } else {
            let [pa, pb] = unrounded
                .get(&(a, b))
                .copied()
                .unwrap_or_else(|| [a.map(|k| k as f64 * pitch), b.map(|k| k as f64 * pitch)]);
            let d = sub3(pb, pa);
            let seg_len = dot3(d, d).sqrt() / pitch;
            let uncovered = uncovered_fraction(pa, pb, caps, tol, &mut intervals);
            (seg_len * uncovered) as u64
        };
        if steps == 0 {
            continue;
        }
        let net = net.unsigned_abs();
        length = length.saturating_add(steps.saturating_mul(net));
        edges = edges.saturating_add(net);
    }
    (length, edges)
}

type ExactEdge = ([u32; 3], [u32; 3]);

/// Order-independent unrounded f64 endpoints for each surviving unbalanced
/// directed edge `(a, b)`. Exact opposite endpoint pairs `(p0, p1)` / `(p1, p0)`
/// within the same grid-edge slot cancel before bounding the remaining forward
/// instances, so balanced edges of unrelated closed solids sharing both grid
/// cells cannot perturb the endpoints.
fn unrounded_edge_points(
    mesh: &Mesh, key_spec: VertexKey, unbalanced: &[(Key3, Key3, i64)],
) -> FxHashMap<(Key3, Key3), [[f64; 3]; 2]> {
    let mut exact: FxHashMap<(Key3, Key3), FxHashMap<ExactEdge, i64>> = FxHashMap::default();
    for &(a, b, _) in unbalanced {
        exact.entry((a, b)).or_default();
    }
    let fold_bits = |p: [f32; 3]| p.map(|c| (if c == 0.0 { 0.0f32 } else { c }).to_bits());
    let vertex = |i: u32| -> Option<([u32; 3], Key3)> {
        let b = (i as usize).checked_mul(3)?;
        let p = mesh.positions.get(b..b.checked_add(3)?)?;
        let raw = [p[0], p[1], p[2]];
        Some((fold_bits(raw), key_spec.point(raw)?))
    };
    for tri in mesh.indices.chunks_exact(3) {
        let (Some((b0, k0)), Some((b1, k1)), Some((b2, k2))) =
            (vertex(tri[0]), vertex(tri[1]), vertex(tri[2]))
        else {
            continue;
        };
        if k0 == k1 || k1 == k2 || k2 == k0 {
            continue;
        }
        for ((ka, ba), (kb, bb)) in [((k0, b0), (k1, b1)), ((k1, b1), (k2, b2)), ((k2, b2), (k0, b0))] {
            if let Some(slot) = exact.get_mut(&(ka, kb)) {
                *slot.entry((ba, bb)).or_insert(0) += 1;
            } else if let Some(slot) = exact.get_mut(&(kb, ka)) {
                *slot.entry((bb, ba)).or_insert(0) -= 1;
            }
        }
    }
    exact
        .into_iter()
        .filter_map(|(edge, counts)| {
            let (mut lo_a, mut hi_a) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
            let (mut lo_b, mut hi_b) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
            for ((ba, bb), count) in counts {
                if count <= 0 {
                    continue;
                }
                let pa = ba.map(|u| f64::from(f32::from_bits(u)));
                let pb = bb.map(|u| f64::from(f32::from_bits(u)));
                for i in 0..3 {
                    lo_a[i] = lo_a[i].min(pa[i]);
                    hi_a[i] = hi_a[i].max(pa[i]);
                    lo_b[i] = lo_b[i].min(pb[i]);
                    hi_b[i] = hi_b[i].max(pb[i]);
                }
            }
            (lo_a[0].is_finite() && lo_b[0].is_finite()).then(|| {
                (edge, [[0, 1, 2].map(|i| 0.5 * (lo_a[i] + hi_a[i])), [0, 1, 2].map(|i| 0.5 * (lo_b[i] + hi_b[i]))])
            })
        })
        .collect()
}

#[cfg(test)]
fn is_less_open(mesh: &Mesh, other: &Mesh, length_unit_scale: f64) -> bool {
    is_less_open_off_caps(mesh, other, &[], length_unit_scale)
}

#[cfg(test)]
fn open_edges(mesh: &Mesh, length_unit_scale: f64) -> (u64, u64) {
    open_edges_off_caps(mesh, &[], length_unit_scale)
}

/// Fraction of segment `pa..pb` (in `[0, 1]`) not within `tol` of any triangle
/// in `caps`, computed by unioning the convex per-triangle covered intervals.
fn uncovered_fraction(
    pa: [f64; 3], pb: [f64; 3], caps: &[Tri], tol: f64, intervals: &mut Vec<(f64, f64)>,
) -> f64 {
    intervals.clear();
    let tol_sq = tol * tol;
    for tri in caps {
        if let Some(iv) = covered_interval_on_tri(pa, pb, tri, tol, tol_sq) {
            intervals.push(iv);
        }
    }
    if intervals.is_empty() {
        return 1.0;
    }
    intervals.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut covered = 0.0;
    let (mut cur_lo, mut cur_hi) = intervals[0];
    for &(lo, hi) in &intervals[1..] {
        if lo <= cur_hi {
            cur_hi = cur_hi.max(hi);
        } else {
            covered += cur_hi - cur_lo;
            (cur_lo, cur_hi) = (lo, hi);
        }
    }
    covered += cur_hi - cur_lo;
    (1.0 - covered).max(0.0)
}

/// Exact parameter interval `[t0, t1] ⊆ [0, 1]` where `dist(pa + t*(pb-pa), tri) <= tol`.
/// Because squared distance to a convex triangle is convex along a line, the sublevel
/// set is a single closed interval around the global minimizer `best_t`.
fn covered_interval_on_tri(
    pa: [f64; 3], pb: [f64; 3], tri: &Tri, tol: f64, tol_sq: f64,
) -> Option<(f64, f64)> {
    for i in 0..3 {
        let lo = tri[0][i].min(tri[1][i]).min(tri[2][i]) - tol;
        let hi = tri[0][i].max(tri[1][i]).max(tri[2][i]) + tol;
        if pa[i].max(pb[i]) < lo || pa[i].min(pb[i]) > hi {
            return None;
        }
    }
    let dp = sub3(pb, pa);
    let at = |t: f64| [pa[0] + dp[0] * t, pa[1] + dp[1] * t, pa[2] + dp[2] * t];
    let mut cands = [0.0, 1.0, 0.0, 0.0, 0.0, 0.0];
    let mut count = 2usize;
    let n = cross3(sub3(tri[1], tri[0]), sub3(tri[2], tri[0]));
    let dn = dot3(dp, n);
    if dn != 0.0 {
        let tp = dot3(sub3(tri[0], pa), n) / dn;
        if tp > 0.0 && tp < 1.0 {
            cands[count] = tp;
            count += 1;
        }
    }
    for (e0, e1) in [(tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])] {
        cands[count] = seg_seg_param(pa, dp, e0, sub3(e1, e0));
        count += 1;
    }
    let (mut best_t, mut best_d) = (0.0, f64::INFINITY);
    for &t in &cands[..count] {
        let d = point_to_triangle_dist_sq(at(t), tri);
        if d < best_d {
            (best_t, best_d) = (t, d);
        }
    }
    if best_d > tol_sq {
        return None;
    }
    let t0 = if point_to_triangle_dist_sq(pa, tri) <= tol_sq {
        0.0
    } else {
        let (mut lo, mut hi) = (0.0, best_t);
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            if point_to_triangle_dist_sq(at(mid), tri) <= tol_sq { hi = mid; } else { lo = mid; }
        }
        hi
    };
    let t1 = if point_to_triangle_dist_sq(pb, tri) <= tol_sq {
        1.0
    } else {
        let (mut lo, mut hi) = (best_t, 1.0);
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            if point_to_triangle_dist_sq(at(mid), tri) <= tol_sq { lo = mid; } else { hi = mid; }
        }
        lo
    };
    (t1 > t0).then_some((t0, t1))
}

/// Parameter `s ∈ [0, 1]` on `p0 + s*dp` closest to segment `q0 + t*dq`.
fn seg_seg_param(p0: [f64; 3], dp: [f64; 3], q0: [f64; 3], dq: [f64; 3]) -> f64 {
    let (a, e) = (dot3(dp, dp), dot3(dq, dq));
    if a <= 0.0 {
        return 0.0;
    }
    let r = sub3(p0, q0);
    if e <= 0.0 {
        return (-dot3(dp, r) / a).clamp(0.0, 1.0);
    }
    let (b, c, f) = (dot3(dp, dq), dot3(dp, r), dot3(dq, r));
    let denom = a * e - b * b;
    let mut s = if denom > 0.0 { ((b * f - c * e) / denom).clamp(0.0, 1.0) } else { 0.0 };
    let t = (b * s + f) / e;
    if t < 0.0 {
        s = (-c / a).clamp(0.0, 1.0);
    } else if t > 1.0 {
        s = ((b - c) / a).clamp(0.0, 1.0);
    }
    s
}

fn sub3(u: [f64; 3], v: [f64; 3]) -> [f64; 3] { [u[0] - v[0], u[1] - v[1], u[2] - v[2]] }
fn dot3(u: [f64; 3], v: [f64; 3]) -> f64 { u[0] * v[0] + u[1] * v[1] + u[2] * v[2] }
fn cross3(u: [f64; 3], v: [f64; 3]) -> [f64; 3] {
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}
fn add_scaled(u: [f64; 3], v: [f64; 3], s: f64) -> [f64; 3] {
    [u[0] + v[0] * s, u[1] + v[1] * s, u[2] + v[2] * s]
}

fn point_to_triangle_dist_sq(p: [f64; 3], tri: &Tri) -> f64 {
    let d = sub3(p, closest_point_on_tri(p, tri));
    dot3(d, d)
}

/// Closest point on the closed triangle `[a, b, c]` to `p`
/// (Ericson, *Real-Time Collision Detection*, §5.1.5).
fn closest_point_on_tri(p: [f64; 3], [a, b, c]: &Tri) -> [f64; 3] {
    let (ab, ac, ap) = (sub3(*b, *a), sub3(*c, *a), sub3(p, *a));
    let (d1, d2) = (dot3(ab, ap), dot3(ac, ap));
    if d1 <= 0.0 && d2 <= 0.0 {
        return *a;
    }
    let bp = sub3(p, *b);
    let (d3, d4) = (dot3(ab, bp), dot3(ac, bp));
    if d3 >= 0.0 && d4 <= d3 {
        return *b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return add_scaled(*a, ab, if d1 != d3 { d1 / (d1 - d3) } else { 0.0 });
    }
    let cp = sub3(p, *c);
    let (d5, d6) = (dot3(ab, cp), dot3(ac, cp));
    if d6 >= 0.0 && d5 <= d6 {
        return *c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return add_scaled(*a, ac, if d2 != d6 { d2 / (d2 - d6) } else { 0.0 });
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let den = (d4 - d3) + (d5 - d6);
        return add_scaled(*b, sub3(*c, *b), if den != 0.0 { (d4 - d3) / den } else { 0.0 });
    }
    let denom = va + vb + vc;
    if denom == 0.0 {
        return *a;
    }
    let (v, w) = (vb / denom, vc / denom);
    [0, 1, 2].map(|i| a[i] + ab[i] * v + ac[i] * w)
}

#[cfg(test)]
#[path = "open_host_tests.rs"]
mod tests;
