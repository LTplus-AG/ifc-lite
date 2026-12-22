// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The two passes over a cutter's cap triangles for `membrane.rs`: which are
//! covered by opposite ones, and which regions overhang their other facing.
use super::geom::{edge_probes, lateral_inset, project, samples, Region, Seams};
use crate::union_find::UnionFind;
use rustc_hash::{FxHashMap, FxHashSet};

/// Which caps are covered: `matched` (they repeat an opposite one), or every
/// sample across them lies on an opposite cap, or within the slack of one that
/// rounding moved off it. Each cap joins the `regions` of the caps its samples
/// lie on.
pub(super) fn cover(seams: &Seams, matched: &[bool], regions: &mut UnionFind) -> Vec<bool> {
    let mut covered = matched.to_vec();
    for (t, c) in seams.caps.iter().enumerate() {
        let sampled = !matched[t] && seams.faces[t].is_some();
        let Some(side) = seams.sides.get(&c.bucket).filter(|_| sampled) else {
            continue;
        };
        let opposite = || side[1 - c.facing].iter().copied();
        let inset = lateral_inset(&c.corners, seams.tol);
        // Every sample is tried, so a triangle that is only partly covered
        // still joins the region of the caps it overlaps. Neighbouring
        // samples usually land on the same partner: try it first.
        let (mut all, mut last) = (true, usize::MAX);
        for s in samples(&c.corners, inset) {
            let at = project(seams.uv, s);
            if last != usize::MAX && seams.covers(last, s, at) {
                continue;
            }
            let mut on = opposite().find(|&o| seams.covers(o, s, at));
            // A corner sample of a thin triangle lies so close to the outline
            // that rounding puts it past its partner's. Looked for only when
            // no cap covers it, and no longer once the triangle has failed.
            if on.is_none() && all {
                let near = seams.slack().min(inset);
                on = opposite().find(|&o| seams.nearly_covers(o, s, at, near));
            }
            match on {
                Some(o) => {
                    regions.union(o as u32, t as u32);
                    last = o;
                }
                None => all = false,
            }
        }
        covered[t] = all;
    }
    covered
}

/// Which regions, by root, stay because their two facings have different
/// outlines. Asked of sampled regions about to go (repeated pairs alone have
/// the same outline on both facings). `budget` bounds the probes: an edge costs
/// one pair with every cap of its bucket. A bucket where it runs out joins the
/// `spent` ones, where sampling already passed the budget. Every region of those
/// stays: removing only the regions decided so far would leave part of a seam.
pub(super) fn overhanging(
    seams: &Seams,
    roots: &[usize],
    verdict: &[Region],
    mut budget: usize,
    mut spent: FxHashSet<i64>,
) -> Vec<bool> {
    let outlined = |r: &Region| r.sampled && r.goes();
    // Each facing's outline is its edges used once (corner keys to
    // `KEY_CELLS`). An outline edge the other facing does not also use once is
    // probed just outside: an opposite cap there, where no cap of its own
    // facing is (to the slack), means the outlines differ, and both regions
    // stay. Equal outlines need no probe.
    let mut edges: FxHashMap<(usize, usize, [[i64; 3]; 2]), u32> = FxHashMap::default();
    for (t, c) in seams.caps.iter().enumerate() {
        if !outlined(&verdict[roots[t]]) {
            continue;
        }
        for e in 0..3 {
            *edges.entry((roots[t], c.facing, c.edge(e))).or_default() += 1;
        }
    }
    let mut keep = vec![false; roots.len()];
    for (t, c) in seams.caps.iter().enumerate() {
        let root = roots[t];
        let Some(side) = seams
            .sides
            .get(&c.bucket)
            .filter(|_| !keep[root] && outlined(&verdict[root]))
        else {
            continue;
        };
        let inset = lateral_inset(&c.corners, seams.tol);
        let once = |facing: usize, e: usize| edges.get(&(root, facing, c.edge(e))) == Some(&1);
        for e in (0..3).filter(|&e| once(c.facing, e) && !once(1 - c.facing, e)) {
            let Some(left) = budget.checked_sub(side[0].len() + side[1].len()) else {
                keep[root] = true;
                spent.insert(c.bucket);
                break;
            };
            budget = left;
            // At most half the probes' reach, so an edge never hides its own.
            let near = seams.slack().min(inset);
            for s in edge_probes(&c.corners, e, 2.0 * inset) {
                let at = project(seams.uv, s);
                if side[c.facing]
                    .iter()
                    .any(|&o| seams.nearly_holds(o, s, at, near))
                {
                    continue;
                }
                if let Some(o) = side[1 - c.facing]
                    .iter()
                    .copied()
                    .find(|&o| seams.holds(o, s, at))
                {
                    keep[root] = true;
                    keep[roots[o]] = true;
                }
            }
        }
    }
    if !spent.is_empty() {
        for (c, &root) in seams.caps.iter().zip(roots) {
            keep[root] |= spent.contains(&c.bucket);
        }
    }
    keep
}
