// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14931: `split_crossings` skips segments that lie apart. It must still give what comparing
//! every pair gives, in the same order.

use super::*;
use crate::kernel::{budget, interval::ilambda_cached, Lpi};

const PLANE: Tri = [[0.0, 0.0, 0.0], [64.0, 0.0, 0.0], [0.0, 64.0, 0.0]];

/// `p` as a corner, or as a line through the horizontal plane at its height.
fn point(p: [f64; 3], implicit: bool) -> ImplicitPoint {
    let [x, y, z] = p;
    if !implicit {
        return ImplicitPoint::Explicit(p);
    }
    ImplicitPoint::Lpi(Lpi {
        p: [x, y, z - 1.0],
        q: [x, y, z + 1.0],
        r: [0.0, 0.0, z],
        s: [1.0, 0.0, z],
        t: [0.0, 1.0, z],
    })
}

/// A segment and an upright triangle through it.
fn segment(a: [f64; 3], b: [f64; 3], implicit: bool) -> RawSeg {
    RawSeg { a: point(a, implicit), b: point(b, implicit), cutter: [a, b, [a[0], a[1], a[2] + 1.0]] }
}

/// (0, 4, 0), where a line meets a plane that is parallel to it but for one unit in the last
/// place: too close for intervals.
fn uncertain() -> ImplicitPoint {
    let far = 2f64.powi(20);
    let p = ImplicitPoint::Lpi(Lpi {
        p: [3.0, 7.0, 0.0],
        q: [4.0, 8.0, 0.0],
        r: [0.0, 4.0, 0.0],
        s: [far, far + 4.0 + 2f64.powi(-32), 0.0],
        t: [0.0, 4.0, 1.0],
    });
    assert!(ilambda_cached(&p).1.sign().is_none(), "the interval must not decide this point");
    p
}

/// The crossings by comparing every pair, then the same chains as `split_crossings`.
fn every_pair(raws: &[RawSeg], axis: crate::kernel::DropAxis) -> (Vec<String>, usize) {
    let iv: Vec<_> = raws.iter().map(|r| (ilambda_cached(&r.a), ilambda_cached(&r.b))).collect();
    let mut splits = vec![Vec::new(); raws.len()];
    let mut crossings = 0;
    for k in 0..raws.len() {
        for l in (k + 1)..raws.len() {
            let (ka, kb) = ((&iv[k].0, &raws[k].a), (&iv[k].1, &raws[k].b));
            let (la, lb) = ((&iv[l].0, &raws[l].a), (&iv[l].1, &raws[l].b));
            if segments_cross(ka, kb, la, lb, axis) {
                let planes = [PLANE, raws[k].cutter, raws[l].cutter];
                splits[k].push(ImplicitPoint::Tpi(Tpi { planes }));
                splits[l].push(ImplicitPoint::Tpi(Tpi { planes }));
                crossings += 1;
            }
        }
    }
    let mut out = Vec::new();
    for (raw, split) in raws.iter().zip(splits) {
        let mut chain = vec![raw.a.clone()];
        chain.extend(split);
        chain.push(raw.b.clone());
        chain.sort_by(mixed::order);
        chain.dedup_by(|p, q| cmp_lex(p, q) == Sign::Zero);
        out.extend(chain.windows(2).map(|w| format!("{:?} {:?} {:?}", w[0], w[1], raw.cutter)));
    }
    (out, crossings)
}

#[test]
fn segments_that_lie_apart_are_skipped_without_changing_the_result_14931() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    budget::begin();
    let mut raws = Vec::new();
    for i in 0..24 {
        let (at, implicit) = (f64::from(i), i % 2 == 0);
        // A lattice: every row crosses the columns it reaches, some only touch.
        raws.push(segment([at, 0.0, 0.0], [at, at, 0.0], implicit));
        raws.push(segment([0.5, at, 0.0], [12.0, at, 0.0], !implicit));
        // One straight line in pieces that share their ends, and pieces that overlap.
        raws.push(segment([at, 30.0, 0.0], [at + 1.0, 30.0, 0.0], implicit));
        raws.push(segment([at, 31.0, 0.0], [at + 2.5, 31.0, 0.0], implicit));
        // Slanted ones, several through one point.
        raws.push(segment([at, 26.0, 0.0], [24.0 - at, 34.0, 0.0], !implicit));
    }
    // They cross in the plane, but lie a little above and below it.
    raws.push(segment([40.0, 0.0, 1e-7], [44.0, 4.0, 1e-7], false));
    raws.push(segment([40.0, 4.0, -1e-7], [44.0, 0.0, -1e-7], false));
    let mut unsure = segment([0.0, 4.0, 0.0], [9.0, 1.0, 0.0], false);
    unsure.a = uncertain();
    raws.insert(50, unsure);

    let axis = projection_axis(&PLANE).unwrap().0;
    let (expected, crossings) = every_pair(&raws, axis);
    assert!(raws.len() > 64 && crossings > 100, "{} segments, {crossings} crossings", raws.len());
    let actual: Vec<_> = split_crossings(&PLANE, &raws)
        .iter()
        .map(|s| format!("{:?} {:?} {:?}", s.constraint.a, s.constraint.b, s.support))
        .collect();
    assert!(!budget::tripped(), "a tripped budget would end both early");
    assert!(actual == expected, "{} constraints, expected {}", actual.len(), expected.len());
}
