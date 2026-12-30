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

use super::{Joint, Leg, Point3, Station, TUBE_DEDUPE_EPS};
use crate::math::tol::DIRECTION_MIN_LEN;

/// Widest rounding gap closed between consecutive stations, in section radii.
/// Also bounds the Hausdorff deviation of any bypassed original station from
/// its replacement chord.
pub(super) const MAX_GAP: f64 = 0.002;

/// Share of a straight leg left for its end cuts, matching `taper::straight_limits`.
const AVAILABLE_SHARE: f64 = 0.95;
/// Finite crowding score for a 180-degree retraced cusp or degenerate leg.
const RETRACED_CROWD: f64 = 1.0e12;
/// Base penalty for legs shorter than `tol`, resolved before longer legs.
const MICRO_LEG_BIAS: f64 = 1.0e6;
/// Cap on the finite micro-leg term so it stays strictly below `RETRACED_CROWD`.
const MICRO_LEG_CAP: f64 = 1.0e9;
/// Cap on worst-first worklist scanning so large adversarial paths stay O(N).
const WORST_SCAN_LIMIT: usize = 64;
const NONE: usize = usize::MAX;

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn close_gaps(
    stations: VecDeque<Station>,
    closed: bool,
    radius: f64,
    tol: f64,
) -> (VecDeque<Station>, bool) {
    let orig = Vec::from(stations);
    let mut chain = GapChain::new(orig, closed, radius, tol);
    chain.resolve_crowded();
    chain.prune_touched_redundant();
    chain.into_kept()
}

fn opt(i: usize) -> Option<usize> {
    (i != NONE).then_some(i)
}

fn is_bare(station: Station) -> bool {
    station.arcs.incoming.is_none() && station.arcs.outgoing.is_none()
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn distance_to_segment(point: Point3<f64>, start: Point3<f64>, end: Point3<f64>) -> f64 {
    let leg = end - start;
    let len_sq = leg.norm_squared();
    if len_sq <= f64::EPSILON * f64::EPSILON {
        return (point - start).norm();
    }
    let along = ((point - start).dot(&leg) / len_sq).clamp(0.0, 1.0);
    (point - (start + leg * along)).norm()
}

/// Crowding score and raw reach/length ratio of straight or curved leg `a -> b`.
/// Returns `0.0` crowding when the leg is at least `tol` long and its end cuts
/// fit without narrowing, using the same criterion as `taper::straight_limits`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn leg_metrics(
    prev: Option<Station>,
    a: Station,
    b: Station,
    next: Option<Station>,
    radius: f64,
    tol: f64,
) -> (f64, f64) {
    let length = (b.point - a.point).norm();
    if length < TUBE_DEDUPE_EPS {
        return (RETRACED_CROWD, RETRACED_CROWD);
    }
    let cur = Leg::new(a, b);
    let mut ja = Joint::default();
    if let Some(p) = prev {
        if (a.point - p.point).norm() < TUBE_DEDUPE_EPS {
            return (RETRACED_CROWD, RETRACED_CROWD);
        }
        let before = Leg::new(p, a);
        if (before.incoming + cur.outgoing).norm() <= DIRECTION_MIN_LEN {
            return (RETRACED_CROWD, RETRACED_CROWD);
        }
        ja = Joint::new(before.incoming, cur.outgoing, radius);
    }
    let mut jb = Joint::default();
    if let Some(n) = next {
        if (n.point - b.point).norm() < TUBE_DEDUPE_EPS {
            return (RETRACED_CROWD, RETRACED_CROWD);
        }
        let after = Leg::new(b, n);
        if (cur.incoming + after.outgoing).norm() <= DIRECTION_MIN_LEN {
            return (RETRACED_CROWD, RETRACED_CROWD);
        }
        jb = Joint::new(cur.incoming, after.outgoing, radius);
    }
    let sum_reach = ja.reach + jb.reach;
    let util = sum_reach / length;
    if length < tol {
        return ((MICRO_LEG_BIAS + tol / length + util).min(MICRO_LEG_CAP), util);
    }
    let available = AVAILABLE_SHARE * length;
    if sum_reach < available {
        return (0.0, util);
    }
    if !cur.curved
        && !ja.capped
        && !jb.capped
        && (ja.outgoing_slope - jb.incoming_slope).norm() * radius < length
    {
        return (0.0, util);
    }
    (sum_reach / available, util)
}

fn score_less(a: [f64; 4], b: [f64; 4]) -> bool {
    for i in 0..4 {
        let ord = a[i].total_cmp(&b[i]);
        if ord != std::cmp::Ordering::Equal {
            return ord == std::cmp::Ordering::Less;
        }
    }
    false
}

#[derive(Clone, Copy)]
struct Node {
    prev: usize,
    next: usize,
    crowd: f64,
    alive: bool,
    gap_touched: bool,
    in_dirty: bool,
}

struct GapChain {
    orig: Vec<Station>,
    nodes: Vec<Node>,
    dirty: Vec<usize>,
    alive_count: usize,
    closed: bool,
    radius: f64,
    tol: f64,
}

impl GapChain {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn new(orig: Vec<Station>, closed: bool, radius: f64, tol: f64) -> Self {
        let n = orig.len();
        let mut nodes = Vec::with_capacity(n);
        for i in 0..n {
            let prev = if closed { (i + n - 1) % n } else if i > 0 { i - 1 } else { NONE };
            let next = if closed { (i + 1) % n } else if i + 1 < n { i + 1 } else { NONE };
            nodes.push(Node { prev, next, crowd: 0.0, alive: true, gap_touched: false, in_dirty: false });
        }
        let mut chain = Self { orig, nodes, dirty: Vec::new(), alive_count: n, closed, radius, tol };
        for i in 0..n {
            chain.refresh_leg(i);
        }
        chain
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn refresh_leg(&mut self, i: usize) {
        if i == NONE || !self.nodes[i].alive || self.nodes[i].next == NONE {
            return;
        }
        let j = self.nodes[i].next;
        let p = opt(self.nodes[i].prev).map(|id| self.orig[id]);
        let n = opt(self.nodes[j].next).map(|id| self.orig[id]);
        let (c, _) = leg_metrics(p, self.orig[i], self.orig[j], n, self.radius, self.tol);
        self.nodes[i].crowd = c;
        if c > 0.0 && !self.nodes[i].in_dirty {
            self.nodes[i].in_dirty = true;
            self.dirty.push(i);
        }
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn pop_worst_dirty(&mut self) -> Option<usize> {
        while !self.dirty.is_empty() {
            let last = self.dirty.len() - 1;
            let mut pick = last;
            if self.dirty.len() <= WORST_SCAN_LIMIT {
                let mut best_c = self.nodes[self.dirty[last]].crowd;
                for idx in 0..last {
                    let c = self.nodes[self.dirty[idx]].crowd;
                    if c > best_c {
                        best_c = c;
                        pick = idx;
                    }
                }
            }
            let i = self.dirty.swap_remove(pick);
            self.nodes[i].in_dirty = false;
            if self.nodes[i].alive && self.nodes[i].next != NONE && self.nodes[i].crowd > 0.0 {
                return Some(i);
            }
        }
        None
    }

    /// True if dropping `k` keeps a valid path and leaves every original
    /// station strictly between `prev[k]` and `next[k]` within `tol` of the
    /// replacement chord.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn admissible(&self, k: usize) -> bool {
        if !self.nodes[k].alive || self.alive_count <= 2 + usize::from(self.closed) {
            return false;
        }
        let (p, n) = (self.nodes[k].prev, self.nodes[k].next);
        if p == NONE || n == NONE || p == n {
            return false;
        }
        let (a, b) = (self.orig[p].point, self.orig[n].point);
        if (b - a).norm() < TUBE_DEDUPE_EPS {
            return false;
        }
        let len = self.orig.len();
        let mut idx = (p + 1) % len;
        while idx != n {
            if distance_to_segment(self.orig[idx].point, a, b) > self.tol {
                return false;
            }
            idx = (idx + 1) % len;
        }
        true
    }

    /// `(after_max, after_sum, after_util_max)` over the three local legs
    /// surrounding `k` if `k` were removed.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn after_drop_metrics(&self, k: usize) -> (f64, f64, f64) {
        let (p, n) = (self.nodes[k].prev, self.nodes[k].next);
        let (pp, nn) = (self.nodes[p].prev, self.nodes[n].next);
        let (mut sp, mut sn) = (self.orig[p], self.orig[n]);
        sp.arcs.outgoing = None;
        sn.arcs.incoming = None;
        let at = |id: usize| if id == p { sp } else if id == n { sn } else { self.orig[id] };
        let (mut max_c, mut sum_c, mut max_u) = (0.0_f64, 0.0_f64, 0.0_f64);
        let mut acc = |(c, u): (f64, f64)| {
            max_c = max_c.max(c);
            sum_c += c;
            max_u = max_u.max(u);
        };
        if pp != NONE {
            acc(leg_metrics(opt(self.nodes[pp].prev).map(at), at(pp), sp, Some(sn), self.radius, self.tol));
        }
        acc(leg_metrics(opt(pp).map(at), sp, sn, opt(nn).map(at), self.radius, self.tol));
        if nn != NONE {
            acc(leg_metrics(Some(sp), sn, at(nn), opt(self.nodes[nn].next).map(at), self.radius, self.tol));
        }
        (max_c, sum_c, max_u)
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn score_drop(&self, k: usize, is_micro: bool) -> Option<[f64; 4]> {
        if !self.admissible(k) {
            return None;
        }
        let (p, n) = (self.nodes[k].prev, self.nodes[k].next);
        let pp = self.nodes[p].prev;
        let (mut before_max, mut before_sum) = (0.0_f64, 0.0_f64);
        for leg in [pp, p, k, n] {
            if leg != NONE && self.nodes[leg].alive && self.nodes[leg].next != NONE {
                let c = self.nodes[leg].crowd;
                before_max = before_max.max(c);
                before_sum += c;
            }
        }
        let (after_max, after_sum, after_util) = self.after_drop_metrics(k);
        let ok = if is_micro {
            after_max <= before_max + 1.0e-9
        } else {
            (after_max <= before_max + 1.0e-9 && after_sum <= before_sum + 1.0e-9)
                || (after_sum < 0.85 * before_sum && after_max < 1.5 * before_max)
        };
        if !ok {
            return None;
        }
        Some([after_max, after_sum, if is_bare(self.orig[k]) { 0.0 } else { 1.0 }, after_util])
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn remove_station(&mut self, k: usize) {
        let (p, n) = (self.nodes[k].prev, self.nodes[k].next);
        self.nodes[k].alive = false;
        self.nodes[k].crowd = 0.0;
        self.nodes[p].next = n;
        self.nodes[n].prev = p;
        self.alive_count -= 1;
        self.orig[p].arcs.outgoing = None;
        self.orig[n].arcs.incoming = None;
        let pp = self.nodes[p].prev;
        self.refresh_leg(pp);
        self.refresh_leg(p);
        self.refresh_leg(n);
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn resolve_crowded(&mut self) {
        while let Some(i) = self.pop_worst_dirty() {
            let j = self.nodes[i].next;
            let is_micro = (self.orig[j].point - self.orig[i].point).norm() < self.tol
                || self.nodes[i].crowd >= RETRACED_CROWD;
            let mut best: Option<(usize, [f64; 4])> = None;
            for k in [i, j] {
                if let Some(score) = self.score_drop(k, is_micro) {
                    if best.is_none_or(|(_, prev)| score_less(score, prev)) {
                        best = Some((k, score));
                    }
                }
            }
            if let Some((k, _)) = best {
                if is_micro {
                    let survivor = if k == i { j } else { i };
                    self.nodes[survivor].gap_touched = true;
                }
                self.remove_station(k);
            }
        }
    }

    /// Remove residual near-collinear stations left directly on a closed gap
    /// when doing so stays within `tol` and leaves all local legs uncrowded.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn prune_touched_redundant(&mut self) {
        for k in 0..self.orig.len() {
            if !self.nodes[k].alive || !self.nodes[k].gap_touched || !is_bare(self.orig[k]) {
                continue;
            }
            if self.admissible(k) && self.after_drop_metrics(k).0 == 0.0 {
                self.remove_station(k);
            }
        }
    }

    fn into_kept(self) -> (VecDeque<Station>, bool) {
        if self.alive_count == self.orig.len() {
            return (VecDeque::from(self.orig), false);
        }
        let mut out = VecDeque::with_capacity(self.alive_count);
        for (station, node) in self.orig.into_iter().zip(self.nodes) {
            if node.alive {
                out.push_back(station);
            }
        }
        (out, true)
    }
}
