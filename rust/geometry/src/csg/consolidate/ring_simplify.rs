// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Guarded collinear cleanup. Only rings with deferred rim crossings need
//! a canonical order. Other rings retain their sequential collapse policy.
use super::COLLINEAR_SIN;
use nalgebra::Point2;

fn neighbours(
    i: usize,
    keep: &[bool],
    #[cfg(feature = "opening-perf-trace")] work: &mut crate::opening_perf_trace::RingSimplifierWork,
) -> Option<(usize, usize)> {
    let n = keep.len();
    // Each lazily generated candidate is exactly one find/keep probe.
    // Diagnostic accounting neither looks up extra candidates nor
    // changes the circular index order or the search predicate.
    let prev = (1..n)
        .map(|k| {
            #[cfg(feature = "opening-perf-trace")]
            {
                work.prev_probes = work.prev_probes.saturating_add(1);
                work.max_prev_probe_distance = work.max_prev_probe_distance.max(k as u64);
            }
            (i + n - k) % n
        })
        .find(|&k| keep[k]);
    let next = (1..n)
        .map(|k| {
            #[cfg(feature = "opening-perf-trace")]
            {
                work.next_probes = work.next_probes.saturating_add(1);
                work.max_next_probe_distance = work.max_next_probe_distance.max(k as u64);
            }
            (i + k) % n
        })
        .find(|&k| keep[k]);
    let (prev, next) = (prev?, next?);
    (prev != next).then_some((prev, next))
}

struct Candidate {
    // Absolute double area of the swept ear, then the vertex coordinates.
    key: (f64, f64, f64),
    indices: [usize; 3],
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn simplify_with_guard(
    ring: &[Point2<f64>],
    mut deferred: &[usize],
    mut admits: impl FnMut(&[Point2<f64>], &[bool], usize, usize, usize, usize) -> bool,
) -> Vec<Point2<f64>> {
    let n = ring.len();
    #[cfg(feature = "opening-perf-trace")]
    let mut work = crate::opening_perf_trace::RingSimplifierWork {
        input_vertices: n as u64,
        ..Default::default()
    };
    if n < 4 {
        #[cfg(feature = "opening-perf-trace")]
        work.record();
        return ring.to_vec();
    }
    let mut keep = vec![true; n];
    let mut live = n;
    let canonical = !deferred.is_empty();
    let mut blocked = vec![false; if canonical { n } else { 0 }];
    let mut min_live = if canonical { 3 } else { 0 };
    loop {
        #[cfg(feature = "opening-perf-trace")]
        {
            work.sweeps = work.sweeps.saturating_add(1);
        }
        let before = live;
        let mut best: Option<Candidate> = None;
        // Finish the deferred crossings before any ordinary removal can
        // change their approach angles. Recompute live ears after each cut.
        let end = if deferred.is_empty() { n } else { 0 };
        for i in deferred.iter().copied().chain(0..end) {
            if !keep[i] || (canonical && blocked[i]) {
                continue;
            }
            #[cfg(feature = "opening-perf-trace")]
            {
                work.live_vertex_visits = work.live_vertex_visits.saturating_add(1);
            }
            let Some((prev, next)) = neighbours(
                i,
                &keep,
                #[cfg(feature = "opening-perf-trace")]
                &mut work,
            ) else {
                continue;
            };
            let a = ring[prev];
            let b = ring[i];
            let c = ring[next];
            let e1x = b.x - a.x;
            let e1y = b.y - a.y;
            let e2x = c.x - b.x;
            let e2y = c.y - b.y;
            let cross = e1x * e2y - e1y * e2x;
            let len1 = (e1x * e1x + e1y * e1y).sqrt();
            let len2 = (e2x * e2x + e2y * e2y).sqrt();
            let denom = len1 * len2;
            // 1e-4 = sin(0.006°). Real arc samples sit well above this
            // (cavity 6-seg per quadrant ⇒ 15°/segment ⇒ sin ≈ 0.26); the
            // i_overlay union of split fragments leaves "phantom" vertices
            // whose sin(angle) ranges 1e-7..1e-5, all caught here.
            if !(denom < 1.0e-18 || cross.abs() / denom < COLLINEAR_SIN) {
                continue;
            }
            if canonical {
                // A small sine can also be the reversal at a long tip (#4692).
                let key = (cross.abs(), b.x, b.y);
                if e1x * e2x + e1y * e2y > 0.0 && best.as_ref().is_none_or(|old| key < old.key) {
                    best = Some(Candidate {
                        key,
                        indices: [prev, i, next],
                    });
                }
            } else if admits(ring, &keep, prev, i, next, live) {
                keep[i] = false;
                live -= 1;
            }
        }
        if let Some(Candidate {
            indices: [prev, i, next],
            ..
        }) = best
        {
            // One guard call per selection. A vetoed ear stays protected
            // until its chord changes. Each removal reopens at most two ears.
            if !admits(ring, &keep, prev, i, next, live) {
                blocked[i] = true;
                continue;
            }
            keep[i] = false;
            live -= 1;
            blocked[prev] = false;
            blocked[next] = false;
        } else if !deferred.is_empty() {
            let corners = n - deferred.len();
            if corners <= 3 {
                break;
            }
            // A retained crossing cannot stand in for an original corner.
            let vetoed = live - corners;
            min_live = if vetoed == 0 { 0 } else { 3 + vetoed };
            deferred = &[];
            continue;
        }
        #[cfg(feature = "opening-perf-trace")]
        {
            work.removals = work.removals.saturating_add((before - live) as u64);
        }
        if live == before || live == min_live {
            break;
        }
    }
    #[cfg(feature = "opening-perf-trace")]
    work.record();
    ring.iter()
        .zip(keep.iter())
        .filter_map(|(p, k)| if *k { Some(*p) } else { None })
        .collect()
}
