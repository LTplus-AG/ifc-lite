// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Close sub-millimetre rounding gaps on a mitred swept-disk directrix.
//!
//! When consecutive pieces of a composite directrix or polyline miss each
//! other by rounding (`< MAX_GAP * radius`), the resulting micro-leg cannot
//! fit its end miter cuts and collapses the section. Dropping crowded stations
//! while keeping every bypassed original station within `MAX_GAP * radius` of
//! the replacement chord removes the tear without narrowing sharp corners,
//! moving open-path endpoints, or disturbing distant bends.

use std::collections::VecDeque;

use super::{Joint, Leg, Point3, Station, Vector3, TUBE_DEDUPE_EPS};
use crate::math::tol::{DIRECTION_MIN_LEN, SWEPT_CROWD_TIE_EPS};

/// Widest rounding gap closed between consecutive stations, in section radii.
/// Also bounds the Hausdorff deviation of any bypassed original station from
/// its replacement chord.
pub(super) const MAX_GAP: f64 = 0.002;
const AVAILABLE_SHARE: f64 = 0.95;
const RETRACED_CROWD: f64 = 1.0e12;
const MICRO_LEG_BIAS: f64 = 1.0e6;
const MICRO_LEG_CAP: f64 = 1.0e9;
const WORST_SCAN_LIMIT: usize = 64;
/// Maximum bypassed-station span eligible for an exact Hausdorff rescan when
/// the O(1) triangle-inequality envelope exceeds `tol`. Longer spans reject
/// conservatively so worst-case cumulative work stays strictly O(N).
const MAX_EXACT_SPAN: usize = 32;
const NONE: usize = usize::MAX;
const ALIVE: u8 = 1;
const TOUCHED: u8 = 2;
const IN_DIRTY: u8 = 4;

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn close_gaps(stations: &mut VecDeque<Station>, closed: bool, radius: f64, tol: f64) {
    let (kept, changed) = {
        let mut chain = GapChain::new(stations.make_contiguous(), closed, radius, tol);
        chain.resolve_crowded(false);
        chain.relax_if_crowded();
        chain.prune_touched_redundant();
        chain.compact()
    };
    if changed { stations.truncate(kept); }
}

fn is_bare(s: &Station) -> bool { s.arcs.incoming.is_none() && s.arcs.outgoing.is_none() }

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn distance_to_segment(point: Point3<f64>, start: Point3<f64>, end: Point3<f64>) -> f64 {
    let leg = end - start;
    let len_sq = leg.norm_squared();
    if len_sq <= f64::EPSILON * f64::EPSILON {
        return (point - start).norm();
    }
    let along = ((point - start).dot(&leg) / len_sq).clamp(0.0, 1.0);
    (point - (start + leg * along)).norm()
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn score_less(a: [f64; 4], b: [f64; 4]) -> bool {
    for i in 0..4 {
        let ord = a[i].total_cmp(&b[i]);
        if ord != std::cmp::Ordering::Equal {
            return ord == std::cmp::Ordering::Less;
        }
    }
    false
}

struct GapChain<'a> {
    orig: &'a mut [Station],
    /// Interleaved `[prev_0, next_0, prev_1, next_1, ...]` links.
    links: Vec<usize>,
    /// Interleaved `[crowd_0, err_0, crowd_1, err_1, ...]` per-leg values.
    vals: Vec<f64>,
    flags: Vec<u8>,
    dirty: Vec<usize>,
    alive_count: usize,
    exact_checks_left: usize,
    #[cfg(test)]
    distance_checks: usize,
    closed: bool,
    radius: f64,
    tol: f64,
}

impl<'a> GapChain<'a> {
    fn prev(&self, i: usize) -> usize { self.links[2 * i] }
    fn next(&self, i: usize) -> usize { self.links[2 * i + 1] }
    fn crowd(&self, i: usize) -> f64 { self.vals[2 * i] }
    fn err(&self, i: usize) -> f64 { self.vals[2 * i + 1] }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn new(orig: &'a mut [Station], closed: bool, radius: f64, tol: f64) -> Self {
        let n = orig.len();
        let mut links = vec![NONE; 2 * n];
        for i in 0..n {
            links[2 * i] = if closed { (i + n - 1) % n } else if i > 0 { i - 1 } else { NONE };
            links[2 * i + 1] = if closed { (i + 1) % n } else if i + 1 < n { i + 1 } else { NONE };
        }
        let mut chain = Self {
            orig, links, vals: vec![0.0; 2 * n], flags: vec![ALIVE; n], dirty: Vec::new(),
            alive_count: n, exact_checks_left: n.saturating_mul(MAX_EXACT_SPAN),
            #[cfg(test)] distance_checks: 0, closed, radius, tol,
        };
        for i in 0..n { chain.refresh_leg(i); }
        chain
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn end_joint(&self, u: usize, v: usize, cur_t: Vector3<f64>, is_prev: bool) -> Option<Joint> {
        let (su, sv) = (self.orig[u], self.orig[v]);
        if (sv.point - su.point).norm() < TUBE_DEDUPE_EPS { return None; }
        let leg = Leg::new(su, sv);
        let (a, b) = if is_prev { (leg.incoming, cur_t) } else { (cur_t, leg.outgoing) };
        ((a + b).norm() > DIRECTION_MIN_LEN).then(|| Joint::new(a, b, self.radius))
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn leg_metrics(&self, prev: usize, a: usize, b: usize, next: usize) -> (f64, f64) {
        let (sa, sb) = (self.orig[a], self.orig[b]);
        if (sb.point - sa.point).norm() < TUBE_DEDUPE_EPS {
            return (RETRACED_CROWD, RETRACED_CROWD);
        }
        let cur = Leg::new(sa, sb);
        let ja = if prev != NONE {
            let Some(j) = self.end_joint(prev, a, cur.outgoing, true) else { return (RETRACED_CROWD, RETRACED_CROWD); };
            j
        } else { Joint::default() };
        let jb = if next != NONE {
            let Some(j) = self.end_joint(b, next, cur.incoming, false) else { return (RETRACED_CROWD, RETRACED_CROWD); };
            j
        } else { Joint::default() };
        let sum_reach = ja.reach + jb.reach;
        let util = sum_reach / cur.length;
        if cur.length < self.tol {
            return ((MICRO_LEG_BIAS + self.tol / cur.length).min(MICRO_LEG_CAP), util);
        }
        let available = AVAILABLE_SHARE * cur.length;
        if sum_reach < available { return (0.0, util); }
        if !cur.curved && !ja.capped && !jb.capped
            && (ja.outgoing_slope - jb.incoming_slope).norm() * self.radius < cur.length
        {
            return (0.0, util);
        }
        (sum_reach / available, util)
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn refresh_leg(&mut self, i: usize) {
        if i == NONE || self.flags[i] & ALIVE == 0 || self.next(i) == NONE { return; }
        let j = self.next(i);
        let (c, _) = self.leg_metrics(self.prev(i), i, j, self.next(j));
        self.vals[2 * i] = c;
        if c > 0.0 && self.flags[i] & IN_DIRTY == 0 {
            self.flags[i] |= IN_DIRTY;
            self.dirty.push(i);
        }
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn pop_worst_dirty(&mut self) -> Option<usize> {
        while !self.dirty.is_empty() {
            let last = self.dirty.len() - 1;
            let mut pick = last;
            if self.dirty.len() <= WORST_SCAN_LIMIT {
                let mut best_c = self.crowd(self.dirty[last]);
                for idx in 0..last {
                    let c = self.crowd(self.dirty[idx]);
                    if c > best_c { best_c = c; pick = idx; }
                }
            }
            let i = self.dirty.swap_remove(pick);
            self.flags[i] &= !IN_DIRTY;
            if self.flags[i] & ALIVE != 0 && self.next(i) != NONE && self.crowd(i) > 0.0 {
                return Some(i);
            }
        }
        None
    }

    /// Returns a verified upper bound `<= tol` on the Hausdorff deviation of
    /// all original stations strictly between `prev(k)` and `next(k)` from the
    /// replacement chord, or `None` if dropping `k` is inadmissible or would
    /// exceed the bounded exact-rescan budget.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn admissible(&mut self, k: usize) -> Option<f64> {
        if self.flags[k] & ALIVE == 0 || self.alive_count <= 2 + usize::from(self.closed) {
            return None;
        }
        let (p, n) = (self.prev(k), self.next(k));
        if p == NONE || n == NONE || p == n { return None; }
        let (a, b) = (self.orig[p].point, self.orig[n].point);
        if (b - a).norm() < TUBE_DEDUPE_EPS { return None; }
        #[cfg(test)] { self.distance_checks += 1; }
        let dk = distance_to_segment(self.orig[k].point, a, b);
        if dk > self.tol { return None; }
        let bound = self.err(p).max(self.err(k)) + dk;
        if bound <= self.tol { return Some(bound); }
        let len = self.orig.len();
        let span = ((n + len - p) % len).saturating_sub(1);
        if span > MAX_EXACT_SPAN || self.exact_checks_left < span { return None; }
        self.exact_checks_left -= span;
        let (mut max_d, mut idx) = (0.0_f64, (p + 1) % len);
        while idx != n {
            #[cfg(test)] { self.distance_checks += 1; }
            let d = distance_to_segment(self.orig[idx].point, a, b);
            if d > self.tol { return None; }
            max_d = max_d.max(d);
            idx = (idx + 1) % len;
        }
        Some(max_d)
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn after_drop_metrics(&mut self, k: usize) -> (f64, f64, f64) {
        let (p, n) = (self.prev(k), self.next(k));
        let (pp, nn) = (self.prev(p), self.next(n));
        let saved_out = self.orig[p].arcs.outgoing.take();
        let saved_in = self.orig[n].arcs.incoming.take();
        let (mut max_c, mut sum_c, mut max_u) = (0.0_f64, 0.0_f64, 0.0_f64);
        let mut acc = |(c, u): (f64, f64)| { max_c = max_c.max(c); sum_c += c; max_u = max_u.max(u); };
        if pp != NONE { acc(self.leg_metrics(self.prev(pp), pp, p, n)); }
        acc(self.leg_metrics(pp, p, n, nn));
        if nn != NONE { acc(self.leg_metrics(p, n, nn, self.next(nn))); }
        self.orig[p].arcs.outgoing = saved_out;
        self.orig[n].arcs.incoming = saved_in;
        (max_c, sum_c, max_u)
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn score_drop(&mut self, k: usize, is_micro: bool, other: usize, relaxed: bool) -> Option<([f64; 4], f64)> {
        let new_err = self.admissible(k)?;
        let (p, n) = (self.prev(k), self.next(k));
        let legs = [self.prev(p), p, k, n];
        let (mut before_max, mut before_sum) = (0.0_f64, 0.0_f64);
        for leg in legs {
            if leg != NONE && self.flags[leg] & ALIVE != 0 && self.next(leg) != NONE {
                let c = self.crowd(leg);
                before_max = before_max.max(c);
                before_sum += c;
            }
        }
        let (mut after_max, mut after_sum, after_util) = self.after_drop_metrics(k);
        let local_max = after_max;
        if other != NONE && !legs.contains(&other) && self.flags[other] & ALIVE != 0 && self.next(other) != NONE {
            let oc = self.crowd(other);
            before_max = before_max.max(oc); before_sum += oc;
            after_max = after_max.max(oc); after_sum += oc;
        }
        let ok = if is_micro {
            after_max <= before_max + SWEPT_CROWD_TIE_EPS
        } else if relaxed {
            local_max < MICRO_LEG_BIAS
        } else {
            (after_max <= before_max + SWEPT_CROWD_TIE_EPS && after_sum <= before_sum + SWEPT_CROWD_TIE_EPS)
                || (after_sum < 0.85 * before_sum && after_max < 1.5 * before_max)
        };
        if !ok { return None; }
        Some(([after_max, after_sum, if is_bare(&self.orig[k]) { 0.0 } else { 1.0 }, after_util], new_err))
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn remove_station(&mut self, k: usize, new_err: f64) {
        let (p, n) = (self.prev(k), self.next(k));
        self.flags[k] &= !ALIVE;
        self.vals[2 * k] = 0.0;
        self.links[2 * p + 1] = n;
        self.vals[2 * p + 1] = new_err;
        self.links[2 * n] = p;
        self.alive_count -= 1;
        self.orig[p].arcs.outgoing = None;
        self.orig[n].arcs.incoming = None;
        let pp = self.prev(p);
        self.refresh_leg(pp);
        self.refresh_leg(p);
        self.refresh_leg(n);
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn resolve_crowded(&mut self, relaxed: bool) {
        while let Some(i) = self.pop_worst_dirty() {
            let j = self.next(i);
            let is_micro = (self.orig[j].point - self.orig[i].point).norm() < self.tol
                || self.crowd(i) >= RETRACED_CROWD;
            let pi = self.prev(i);
            let ppi = if pi != NONE { self.prev(pi) } else { NONE };
            let nj = self.next(j);
            let mut best: Option<(usize, [f64; 4], f64)> = None;
            for (k, other) in [(i, nj), (j, ppi)] {
                if let Some((score, new_err)) = self.score_drop(k, is_micro, other, relaxed) {
                    if best.is_none_or(|(_, prev, _)| score_less(score, prev)) {
                        best = Some((k, score, new_err));
                    }
                }
            }
            if let Some((k, _, new_err)) = best {
                if is_micro { self.flags[if k == i { j } else { i }] |= TOUCHED; }
                self.remove_station(k, new_err);
            }
        }
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn relax_if_crowded(&mut self) {
        let totals = |c: &Self| -> (f64, f64) {
            (0..c.orig.len())
                .filter(|&i| c.flags[i] & ALIVE != 0 && c.next(i) != NONE)
                .fold((0.0_f64, 0.0_f64), |(m, s), i| (m.max(c.crowd(i)), s + c.crowd(i)))
        };
        let (prev_max, prev_sum) = totals(self);
        if prev_max == 0.0 { return; }
        let saved_arcs: Vec<_> = self.orig.iter().map(|s| s.arcs).collect();
        let (saved_links, saved_vals, saved_flags, saved_alive) =
            (self.links.clone(), self.vals.clone(), self.flags.clone(), self.alive_count);
        self.dirty.clear();
        for i in 0..self.orig.len() {
            self.flags[i] &= !IN_DIRTY;
            if self.flags[i] & ALIVE != 0 && self.next(i) != NONE && self.crowd(i) > 0.0 {
                self.flags[i] |= IN_DIRTY;
                self.dirty.push(i);
            }
        }
        self.resolve_crowded(true);
        let (new_max, new_sum) = totals(self);
        let improved = new_max + SWEPT_CROWD_TIE_EPS < prev_max
            || (new_max <= prev_max + SWEPT_CROWD_TIE_EPS && new_sum + SWEPT_CROWD_TIE_EPS < prev_sum);
        if !improved {
            self.links = saved_links; self.vals = saved_vals; self.flags = saved_flags; self.alive_count = saved_alive;
            for (s, a) in self.orig.iter_mut().zip(saved_arcs) { s.arcs = a; }
        }
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn prune_touched_redundant(&mut self) {
        for k in 0..self.orig.len() {
            if self.flags[k] & (ALIVE | TOUCHED) != (ALIVE | TOUCHED) || !is_bare(&self.orig[k]) {
                continue;
            }
            if let Some(new_err) = self.admissible(k) {
                if self.after_drop_metrics(k).0 == 0.0 {
                    self.remove_station(k, new_err);
                }
            }
        }
    }

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn compact(self) -> (usize, bool) {
        let n = self.orig.len();
        if self.alive_count == n { return (n, false); }
        let mut w = 0usize;
        for r in 0..n {
            if self.flags[r] & ALIVE != 0 {
                self.orig[w] = self.orig[r];
                w += 1;
            }
        }
        (w, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::indexed_3d::ArcTangents;

    #[test]
    fn dense_nearly_straight_noncollinear_open_run_stays_linear() {
        let (n, radius, tol) = (2_000usize, 10.0, MAX_GAP * 10.0);
        for amp in [4.0e-4, 4.0e-3] {
            let mut orig: Vec<Station> = (0..n).map(|i| Station {
                point: Point3::new(i as f64 * 0.005, if i.is_multiple_of(2) { 0.0 } else { amp }, 0.0),
                arcs: ArcTangents::default(),
            }).collect();
            let mut chain = GapChain::new(&mut orig, false, radius, tol);
            chain.resolve_crowded(false);
            chain.relax_if_crowded();
            chain.prune_touched_redundant();
            let checks = chain.distance_checks;
            let (kept, changed) = chain.compact();
            orig.truncate(kept);
            assert!(changed, "amp={amp}");
            assert!(orig.len() < n / 10, "amp={amp}: kept {}", orig.len());
            assert_eq!(orig.first().unwrap().point, Point3::new(0.0, 0.0, 0.0));
            assert_eq!(orig.last().unwrap().point, Point3::new((n - 1) as f64 * 0.005, amp, 0.0));
            assert!(checks <= n * 40, "amp={amp}: expected O(n) checks, got {checks}");
        }
    }
}
