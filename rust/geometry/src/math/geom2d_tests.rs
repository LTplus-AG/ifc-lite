// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::math::v2::{point_in_polygon, polygon_area};

#[test]
fn issue_7943_segment_contacts_match_integer_oracle_across_scales() {
    type I = [i64; 2];
    let points: Vec<I> = (-1..=1).flat_map(|x| (-1..=1).map(move |y| [x, y])).collect();
    let side = |a: I, b: I, c: I| {
        ((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])).signum()
    };
    let on = |a: I, b: I, p: I| side(a,b,p) == 0
        && (0..2).all(|i| a[i].min(b[i]) <= p[i] && p[i] <= a[i].max(b[i]));
    // Exhaust all ordered endpoint choices: degeneracy, reversed winding,
    // shared endpoints, collinear overlap, separation and proper crossing.
    for &a in &points { for &b in &points { for &c in &points { for &d in &points {
        let expected = side(a,b,c)*side(a,b,d) < 0 && side(c,d,a)*side(c,d,b) < 0
            || on(a,b,c) || on(a,b,d) || on(c,d,a) || on(c,d,b);
        for (offset, scale) in [(0., 1.), (0., 1. / 68_719_476_736.),
            (10_000_000., 1. / 65536.), (0., 1e100)] {
            let lift = |p: I| p.map(|x| offset + x as f64 * scale);
            assert_eq!(segments_intersect(lift(a),lift(b),lift(c),lift(d)), expected,
                "{a:?} {b:?} {c:?} {d:?}, offset={offset}, scale={scale}");
        }
    }}}}
}

#[test]
fn issue_7943_near_collinear_contacts_match_rational_oracle() {
    use crate::kernel::{rational::orient2d_exact, DropAxis, Sign};
    let side = |a: [f64;2], b: [f64;2], c: [f64;2]| {
        orient2d_exact([a[0],a[1],0.], [b[0],b[1],0.], [c[0],c[1],0.], DropAxis::Z)
    };
    let on = |a, b, p| side(a,b,p) == Sign::Zero && in_segment_box(a,b,p);
    for offset in [0., 10_000_000.] {
        let a = [offset,offset];
        let b = [offset+3.,offset+7.];
        let y: f64 = offset+1.75;
        for start in [y.next_down(),y,y.next_up()] {
            let c = [offset+0.75,start];
            let d = [offset+0.75,offset+5.];
            let [s,t,u,v] = [side(a,b,c),side(a,b,d),side(c,d,a),side(c,d,b)];
            let expected = s != Sign::Zero && s == t.flip() && u != Sign::Zero && u == v.flip()
                || on(a,b,c) || on(a,b,d) || on(c,d,a) || on(c,d,b);
            assert_eq!(expected, start <= y, "one ULP changes a crossing/contact into separation");
            for (a,b) in [(a,b),(b,a)] { for (c,d) in [(c,d),(d,c)] {
                assert_eq!(segments_intersect(a,b,c,d), expected);
            }}
        }
    }
}

/// The closed segment test both the scan outline repair and its test
/// oracle (`assert_valid`) rely on, pinned on hand cases so a regression
/// in it cannot hide behind the two agreeing (#6883 review).
#[test]
fn segments_intersect_covers_every_contact_kind() {
    let s = |a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]| segments_intersect(a, b, c, d);
    assert!(s([0.0, 0.0], [2.0, 2.0], [0.0, 2.0], [2.0, 0.0]), "proper crossing");
    assert!(s([0.0, 0.0], [2.0, 0.0], [1.0, 0.0], [1.0, 1.0]), "T-touch");
    assert!(s([0.0, 0.0], [1.0, 0.0], [1.0, 0.0], [1.0, 1.0]), "shared endpoint");
    assert!(s([0.0, 0.0], [2.0, 0.0], [1.0, 0.0], [3.0, 0.0]), "collinear overlap");
    assert!(!s([0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [3.0, 0.0]), "collinear, apart");
    assert!(!s([0.0, 0.0], [1.0, 0.0], [0.0, 1e-12], [1.0, 1e-12]), "parallel, 1e-12 apart");
    assert!(!s([0.0, 0.0], [1.0, 1.0], [1.0, 0.0], [2.0, -1.0]), "would cross only when extended");
    // Exactness: a crossing far from the origin with tiny segments.
    let o = 1e7;
    assert!(s([o, o], [o + 1e-6, o + 1e-6], [o, o + 1e-6], [o + 1e-6, o]), "tiny crossing at 1e7");
}

#[test]
fn point_in_polygon_and_area_agree_on_a_square() {
    let sq = [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]];
    assert_eq!(polygon_area(&sq), 4.0);
    assert!(point_in_polygon([1.0, 1.0], &sq));
    assert!(!point_in_polygon([3.0, 1.0], &sq));
}
