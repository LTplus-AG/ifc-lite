// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16073. Ordering from stored positions gives what ordering from scratch gave.

use super::super::*;
use super::PLACED;
use crate::kernel::{budget, fixed, interval};

/// Replaced body, which compared whole points from scratch each time. `tiers`
/// counts the compares each tier decided.
fn from_scratch(t1: &Tri, t2: &Tri, tiers: &mut [usize; 3]) -> TriTri {
    use PlaneInterval as PI;
    if near_coplanar(t1, t2, &NearBand::from_operands(&[*t1], &[*t2])) {
        return TriTri::Coplanar;
    }
    let i1 = plane_interval(t1, t2);
    if matches!(i1, PI::Coplanar) {
        return TriTri::Coplanar;
    }
    if matches!(i1, PI::None) && orient3d_explicit(t1[0], t1[1], t1[2], t2[0]) != Sign::Zero {
        return TriTri::None;
    }
    let i2 = plane_interval(t2, t1);
    if matches!(i2, PI::Coplanar) {
        return TriTri::Coplanar;
    }
    let ends = |pi: &PI| match pi {
        PI::Point(p) => Some([p.clone(), p.clone()]),
        PI::Chord([a, b]) => Some([a.clone(), b.clone()]),
        _ => None,
    };
    let (Some([a1, b1]), Some([a2, b2])) = (ends(&i1), ends(&i2)) else {
        return TriTri::None;
    };
    let u = line_direction(t1, t2);
    let mut cmp = |a: &ImplicitPoint, b: &ImplicitPoint| {
        let tier = match (interval::cmp_along(a, b, u), fixed::cmp_along(a, b, u)) {
            (Some(_), _) => 0,
            (None, Some(_)) => 1,
            (None, None) => 2,
        };
        tiers[tier] += 1;
        cmp_along(a, b, u)
    };
    let (lo1, hi1) = if cmp(&a1, &b1) == Sign::Positive { (b1, a1) } else { (a1, b1) };
    let (lo2, hi2) = if cmp(&a2, &b2) == Sign::Positive { (b2, a2) } else { (a2, b2) };
    let lo = if cmp(&lo1, &lo2) == Sign::Positive { lo1 } else { lo2 };
    let hi = if cmp(&hi1, &hi2) == Sign::Negative { hi1 } else { hi2 };
    match cmp(&lo, &hi) {
        Sign::Positive => TriTri::None,
        Sign::Zero => TriTri::Point(lo),
        Sign::Negative => TriTri::Segment([lo, hi]),
    }
}

type Tri = [[f64; 3]; 3];

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        (self.next() >> 20) % n
    }
    /// One coordinate: small integers touch and align often, the two input
    /// grids take the fixed tiers, and the rest lies on neither grid.
    fn coordinate(&mut self, kind: u64) -> f64 {
        let whole = self.below(5) as f64 - 2.0;
        let x = match kind {
            0 => whole,
            1 => whole + self.below(1 << 16) as f64 / 65_536.0,
            2 => whole + self.below(1 << 36) as f64 / 68_719_476_736.0,
            _ => whole + self.below(1 << 50) as f64 / (1u64 << 50) as f64 / 3.0,
        };
        if x == 0.0 && self.below(2) == 0 { -0.0 } else { x }
    }
    fn triangle(&mut self, kind: u64) -> Tri {
        std::array::from_fn(|_| std::array::from_fn(|_| self.coordinate(kind)))
    }
}

#[test]
fn issue_16073_stored_positions_order_every_contact_as_before() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut rng = Rng(0x1607_3c0d_e5ee_d001);
    let (mut tiers, mut outcomes) = ([0usize; 3], [0usize; 4]);
    for round in 0..24_000u64 {
        let kind = round % 4;
        let t1 = rng.triangle(kind);
        let mut t2 = rng.triangle(kind);
        // Share a corner, an edge, or one plane, besides the general pair.
        match rng.below(4) {
            0 => t2[0] = t1[0],
            1 => (t2[0], t2[1]) = (t1[1], t1[0]),
            2 => t2[0] = std::array::from_fn(|k| (t1[0][k] + t1[1][k]) * 0.5),
            _ => {}
        }
        budget::begin();
        let want = from_scratch(&t1, &t2, &mut tiers);
        let want_count = budget::count();
        budget::begin();
        let got = tri_tri_intersection(&t1, &t2);
        assert_eq!(budget::count(), want_count, "exact work of {t1:?} {t2:?}");
        // Debug output tells -0.0 from 0.0 and otherwise round-trips an f64.
        assert_eq!(format!("{got:?}"), format!("{want:?}"), "{t1:?} {t2:?}");
        outcomes[match got {
            TriTri::None => 0,
            TriTri::Coplanar => 1,
            TriTri::Point(_) => 2,
            TriTri::Segment(_) => 3,
        }] += 1;
    }
    assert!(tiers.iter().all(|&n| n > 100), "a tier went nearly unused: {tiers:?}");
    assert!(outcomes.iter().all(|&n| n > 100), "an outcome went nearly unseen: {outcomes:?}");
}

#[test]
fn issue_16073_each_end_is_placed_on_the_line_once() {
    let t1 = [[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [0.0, 4.0, 0.0]];
    let crossing = [[1.0, 1.0, -1.0], [1.0, 1.0, 1.0], [3.0, 1.5, 1.0]];
    let placed = PLACED.get();
    assert!(matches!(tri_tri_intersection(&t1, &crossing), TriTri::Segment(_)));
    assert_eq!(PLACED.get() - placed, 4, "two ends per triangle, five compares");

    let apart = [[1.0, 1.0, 1.0], [1.0, 1.0, 2.0], [3.0, 1.5, 1.0]];
    let placed = PLACED.get();
    assert!(matches!(tri_tri_intersection(&t1, &apart), TriTri::None));
    assert_eq!(PLACED.get(), placed, "nothing to order");
}
