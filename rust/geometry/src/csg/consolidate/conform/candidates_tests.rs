// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::csg::consolidate::conform::{insert_on_edges, snap_near_duplicates};
use nalgebra::{Point3, Vector3};

type P = Point2<f64>;

/// The scan the index replaces, kept as the reference: the candidates no
/// `kept` vertex stands for, inserted into the edges of `ring` they lie on.
fn insert_by_scan(ring: &mut Vec<P>, cands: &[P], kept: &[P]) {
    let local: Vec<P> =
        cands.iter().copied().filter(|&q| !kept.iter().any(|&p| within_conform_tol(p, q))).collect();
    let mut out = Vec::new();
    for (i, &a) in ring.iter().enumerate() {
        out.push(a);
        let e = ring[(i + 1) % ring.len()] - a;
        let len2 = e.x * e.x + e.y * e.y;
        if len2 <= 0.0 {
            continue;
        }
        let len = len2.sqrt();
        let mut hits = Vec::new();
        for &q in &local {
            let d = q - a;
            let t = (d.x * e.x + d.y * e.y) / len2;
            if t * len <= CONFORM_TOL || (1.0 - t) * len <= CONFORM_TOL {
                continue;
            }
            if (d.x * e.y - d.y * e.x).abs() / len > CONFORM_TOL {
                continue;
            }
            hits.push((t, q));
        }
        hits.sort_by(|x, y| x.0.total_cmp(&y.0));
        let mut last_t = f64::NEG_INFINITY;
        for (t, q) in hits {
            if (t - last_t) * len <= CONFORM_TOL {
                continue;
            }
            out.push(q);
            last_t = t;
        }
    }
    *ring = out;
}

/// The nearest candidate a snap picks for `v`, by scan: the first of a tie.
fn nearest_by_scan(v: P, cands: &[P]) -> Option<P> {
    let mut best: Option<(f64, P)> = None;
    for &q in cands {
        let d = q - v;
        if (d.x == 0.0 && d.y == 0.0) || d.x.abs() > CONFORM_TOL || d.y.abs() > CONFORM_TOL {
            continue;
        }
        let d2 = d.x * d.x + d.y * d.y;
        if best.is_none_or(|(least, _)| d2 < least) {
            best = Some((d2, q));
        }
    }
    best.map(|(_, q)| q)
}

fn bits(ring: &[P]) -> Vec<[u64; 2]> {
    ring.iter().map(|p| [p.x.to_bits(), p.y.to_bits()]).collect()
}

/// A repeatable stream of numbers below `n`.
struct Stream(u64);

impl Stream {
    fn below(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) % n
    }

    /// A point of an 8 by 8 lattice, off by nothing, by the tolerance, or by a
    /// little less or more, then turned by `turn` and moved to `at`.
    fn point(&mut self, turn: f64, at: f64) -> P {
        const OFF: [f64; 8] = [0.0, 0.0, 0.0, 0.5, -0.5, 1.0, -1.0, 1.001];
        let mut c = || self.below(8) as f64 * 0.25 + OFF[self.below(8) as usize] * CONFORM_TOL;
        let (x, y) = (c(), c());
        let (sin, cos) = turn.sin_cos();
        Point2::new(at + x * cos - y * sin, at + x * sin + y * cos)
    }
}

#[test]
fn indexed_lookups_leave_the_rings_the_scan_leaves_15259() {
    let (origin, u, v) = (Point3::origin(), Vector3::x(), Vector3::y());
    let mut stream = Stream(15259);
    let (mut inserted, mut snapped) = (0, 0);
    for round in 0..300 {
        let turn = [0.0, 0.3, 0.785][round % 3];
        let at = [0.0, -37.5, 2.6e6][round / 3 % 3];
        let cands: Vec<P> = (0..200).map(|_| stream.point(turn, at)).collect();
        let kept: Vec<P> = (0..4).map(|_| stream.point(turn, at)).collect();
        let indexed = Candidates::new(&cands, MIN_INDEXED);
        assert!(indexed.sorted.is_some(), "premise: these lookups use the index");

        let mut carried = vec![false; cands.len()];
        kept.iter().for_each(|&p| indexed.mark_carried(p, &mut carried));
        let (mut ring, mut expected) = (kept.clone(), kept.clone());
        let changed = insert_on_edges(&mut ring, &indexed, &carried);
        insert_by_scan(&mut expected, &cands, &kept);
        assert_eq!(bits(&ring), bits(&expected), "round {round}: insertion");
        assert_eq!(changed, ring.len() > kept.len());
        inserted += ring.len() - kept.len();

        let (mut ring, mut linear) = (kept.clone(), kept.clone());
        let changed = snap_near_duplicates(&mut ring, &indexed, origin, u, v);
        assert_eq!(changed, snap_near_duplicates(&mut linear, &Candidates::linear(&cands), origin, u, v));
        assert_eq!(bits(&ring), bits(&linear), "round {round}: snap");
        for (&to, &from) in ring.iter().zip(&kept).filter(|(to, from)| to != from) {
            assert_eq!(Some(to), nearest_by_scan(from, &cands), "round {round}: nearest");
            snapped += 1;
        }
    }
    assert!(inserted > 100 && snapped > 100, "premise: {inserted} inserted, {snapped} snapped");
}

#[test]
fn a_lookup_reads_a_row_of_a_large_grid_and_not_the_grid_15259() {
    let grid: Vec<P> = (0..2500).map(|i| Point2::new((i % 50) as f64, (i / 50) as f64)).collect();
    let cands = Candidates::new(&grid, MIN_INDEXED);
    assert_eq!(cands.near_edge(Point2::new(3.0, 7.0), Point2::new(44.0, 7.0), CONFORM_TOL).len(), 50, "the row the edge runs along");
    assert_eq!(cands.near_edge(Point2::new(9.0, 40.0), Point2::new(9.0, 2.0), CONFORM_TOL).len(), 50, "the column the edge runs along");
    assert_eq!(cands.near_point(Point2::new(20.0, 20.0)).len(), 50, "one row or column through the vertex");
}

#[test]
fn values_the_arithmetic_cannot_bound_fall_back_to_the_whole_list_15259() {
    let mut points = vec![Point2::new(1.0, 1.0); 20];
    let count = |cands: &Candidates<'_>, a: P, b: P| {
        cands.near_edge(a, b, CONFORM_TOL).iter().map(|k| k.1).collect::<Vec<_>>()
    };
    let (a, b) = (Point2::new(5.0, 5.0), Point2::new(6.0, 5.0));
    let all: Vec<usize> = (0..20).collect();
    assert!(count(&Candidates::new(&points, MIN_INDEXED), a, b).is_empty(), "premise: indexed");
    for far in [f64::NAN, f64::INFINITY, 1.0e200] {
        let end = Point2::new(far, 5.0);
        assert_eq!(count(&Candidates::new(&points, MIN_INDEXED), a, end), all, "edge to {far}");
    }
    for far in [f64::NAN, f64::NEG_INFINITY, 1.0e200] {
        points[3].y = far;
        assert_eq!(count(&Candidates::new(&points, MIN_INDEXED), a, b), all, "candidate at {far}");
    }
}
