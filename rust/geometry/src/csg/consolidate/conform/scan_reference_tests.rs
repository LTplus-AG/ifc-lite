// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The conform passes on looked-up candidates against the scans over all of
//! them they replaced (#16073), compared bit for bit.

use super::{Candidates, CONFORM_TOL};
use crate::csg::consolidate::conform::{
    conform_region, insert_on_edges_with_tol, snap_near_duplicates, PlanRegion,
};
use nalgebra::{Point2, Point3, Vector2, Vector3};

type Ring = Vec<Point2<f64>>;
type Basis = (Point3<f64>, Vector3<f64>, Vector3<f64>);

/// The passes as they were before the index, kept as the reference.
mod reference {
    use super::*;

    pub(super) fn snap(ring: &mut [Point2<f64>], cands: &[Point2<f64>], (origin, u_axis, v_axis): Basis) -> bool {
        let n = ring.len();
        if n < 3 || cands.is_empty() {
            return false;
        }
        let lift = |p: Point2<f64>| -> Point3<f64> { origin + u_axis * p.x + v_axis * p.y };
        let orig: Ring = ring.to_vec();
        let mut chosen: Vec<Option<Point2<f64>>> = vec![None; n];
        for (i, &v) in orig.iter().enumerate() {
            let mut best: Option<(f64, Point2<f64>)> = None;
            for &q in cands {
                let dx = q.x - v.x;
                let dy = q.y - v.y;
                if dx == 0.0 && dy == 0.0 {
                    continue;
                }
                if dx.abs() > CONFORM_TOL || dy.abs() > CONFORM_TOL {
                    continue;
                }
                let d2 = dx * dx + dy * dy;
                let closer = match best {
                    Some((bd, _)) => d2 < bd,
                    None => true,
                };
                if closer {
                    best = Some((d2, q));
                }
            }
            let Some((_, q)) = best else { continue };
            let v_abs = lift(v);
            let q_abs = lift(q);
            if v_abs.x as f32 == q_abs.x as f32
                && v_abs.y as f32 == q_abs.y as f32
                && v_abs.z as f32 == q_abs.z as f32
            {
                continue;
            }
            chosen[i] = Some(q);
        }
        let near = |p: Point2<f64>, q: Point2<f64>| {
            (p.x - q.x).abs() <= CONFORM_TOL && (p.y - q.y).abs() <= CONFORM_TOL
        };
        let mut snapped = false;
        for i in 0..n {
            let Some(q) = chosen[i] else { continue };
            if (0..n).any(|j| j != i && near(orig[j], q)) {
                continue;
            }
            ring[i] = q;
            snapped = true;
        }
        snapped
    }

    pub(super) fn insertable(cands: &[Point2<f64>], outer: &[Point2<f64>], holes: &[Ring]) -> Ring {
        cands
            .iter()
            .copied()
            .filter(|q| {
                !outer
                    .iter()
                    .chain(holes.iter().flatten())
                    .any(|p| (p.x - q.x).abs() <= CONFORM_TOL && (p.y - q.y).abs() <= CONFORM_TOL)
            })
            .collect()
    }

    pub(super) fn conform(ring: &mut Ring, cands: &[Point2<f64>], perp_tol: f64) -> bool {
        let n = ring.len();
        if n < 3 || cands.is_empty() {
            return false;
        }
        let mut out: Ring = Vec::with_capacity(n + cands.len());
        let mut inserted = false;
        let mut hits: Vec<(f64, Point2<f64>)> = Vec::new();
        for i in 0..n {
            let a = ring[i];
            let b = ring[(i + 1) % n];
            out.push(a);
            let (ex, ey) = (b.x - a.x, b.y - a.y);
            let len2 = ex * ex + ey * ey;
            if len2 <= 0.0 {
                continue;
            }
            let len = len2.sqrt();
            hits.clear();
            for &q in cands {
                let (dx, dy) = (q.x - a.x, q.y - a.y);
                let t = (dx * ex + dy * ey) / len2;
                if t * len <= CONFORM_TOL || (1.0 - t) * len <= CONFORM_TOL {
                    continue;
                }
                if (dx * ey - dy * ex).abs() / len > perp_tol {
                    continue;
                }
                hits.push((t, q));
            }
            hits.sort_by(|x, y| x.0.total_cmp(&y.0));
            let mut last_t = f64::NEG_INFINITY;
            for &(t, q) in &hits {
                if (t - last_t) * len <= CONFORM_TOL {
                    continue;
                }
                out.push(q);
                last_t = t;
                inserted = true;
            }
        }
        if inserted {
            *ring = out;
        }
        inserted
    }
}

/// xorshift64.
struct Rng(u64);
impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as usize % n
    }
    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * (self.below(1 << 52) as f64 / (1u64 << 52) as f64)
    }
}

fn p(x: f64, y: f64) -> Point2<f64> {
    Point2::new(x, y)
}

fn flat() -> Basis {
    (Point3::origin(), Vector3::x(), Vector3::y())
}

/// Equal to the last bit. NaN equals NaN: its sign and payload are not specified.
fn same(a: &[Point2<f64>], b: &[Point2<f64>]) -> bool {
    let eq = |x: f64, y: f64| x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan());
    a.len() == b.len() && a.iter().zip(b).all(|(p, q)| eq(p.x, q.x) && eq(p.y, q.y))
}

/// Compare every pass on its own, then the whole region, with an index that is
/// sorted wherever the inputs allow it. Returns whether it was, and whether the
/// reference snapped and inserted anything.
fn check(label: &str, outer: &Ring, holes: &[Ring], cands: &[Point2<f64>], perp_tol: f64, basis: Basis) -> (bool, bool, bool) {
    let corners = || outer.iter().chain(holes.iter().flatten());
    let many = Candidates::new(cands, 1_000);
    let all = Candidates::linear(cands);
    let (mut snaps, mut inserts) = (false, false);
    for (kind, index) in [("sorted", &many), ("unsorted", &all)] {
        for ring in std::iter::once(outer).chain(holes) {
            let (mut want, mut got) = (ring.clone(), ring.clone());
            let moved = reference::snap(&mut want, cands, basis);
            assert_eq!(moved, snap_near_duplicates(&mut got, index, basis.0, basis.1, basis.2), "snap {label} {kind}");
            assert!(same(&want, &got), "snap {label} {kind}");
            snaps |= moved;

            let (mut want, mut got) = (ring.clone(), ring.clone());
            let moved = reference::conform(&mut want, cands, perp_tol);
            assert_eq!(moved, insert_on_edges_with_tol(&mut got, index, &[], perp_tol), "conform {label} {kind}");
            assert!(same(&want, &got), "conform {label} {kind}");
            inserts |= moved;
        }

        let (mut want, mut want_holes) = (outer.clone(), holes.to_vec());
        let mut moved = reference::snap(&mut want, cands, basis);
        for hole in &mut want_holes {
            moved |= reference::snap(hole, cands, basis);
        }
        let local = reference::insertable(cands, outer, holes);
        let mut carried = vec![false; cands.len()];
        corners().for_each(|&p| index.mark_carried(p, &mut carried));
        let free: Ring = cands.iter().zip(&carried).filter(|(_, &c)| !c).map(|(&q, _)| q).collect();
        assert!(same(&local, &free), "carried {label} {kind}");
        moved |= reference::conform(&mut want, &local, perp_tol);
        for hole in &mut want_holes {
            moved |= reference::conform(hole, &local, perp_tol);
        }

        let mut region = PlanRegion {
            outer: outer.clone(),
            holes: holes.to_vec(),
            outer_conformed: outer.clone(),
            holes_conformed: holes.to_vec(),
            outer_welded: Vec::new(),
            holes_welded: vec![Vec::new(); holes.len()],
            changed: false,
            cached: None,
            cached_conformed: None,
        };
        let changed = conform_region(&mut region, index, basis, &mut vec![true; 3], perp_tol, false);
        assert_eq!((moved, moved), (changed, region.changed), "region {label} {kind}");
        assert!(same(&want, &region.outer_conformed), "region outer {label} {kind}");
        for (want, got) in want_holes.iter().zip(&region.holes_conformed) {
            assert!(same(want, got), "region hole {label} {kind}");
        }
    }
    (many.sorted.is_some(), snaps, inserts)
}

fn star(rng: &mut Rng, n: usize, c: Point2<f64>, r: f64) -> Ring {
    (0..n)
        .map(|i| {
            let (s, k) = (std::f64::consts::TAU * i as f64 / n as f64).sin_cos();
            let r = r * rng.range(0.6, 1.0);
            p(c.x + r * k, c.y + r * s)
        })
        .collect()
}

#[test]
fn random_rings_with_holes() {
    let mut rng = Rng(0x1607_3A55_DEAD_BEEF);
    let (mut sorted, mut snapped, mut inserted) = (0, 0, 0);
    for case in 0..600 {
        let scale = [1.0e-3, 1.0, 50.0, 1.0e3, 1.0e6][case % 5];
        let c = p(rng.range(-scale, scale), rng.range(-scale, scale));
        let n = 3 + rng.below(40);
        let outer = star(&mut rng, n, c, scale);
        let holes: Vec<Ring> = (0..rng.below(4))
            .map(|h| {
                let n = 3 + rng.below(9);
                star(&mut rng, n, p(c.x + 0.2 * scale * (h as f64 - 1.0), c.y), 0.09 * scale)
            })
            .collect();
        let rings: Vec<&Ring> = std::iter::once(&outer).chain(&holes).collect();
        let mut cands = Ring::new();
        for _ in 0..1 + rng.below(90) {
            let ring = rings[rng.below(rings.len())];
            let i = rng.below(ring.len());
            let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
            let q = match rng.below(5) {
                0 => p(c.x + rng.range(-1.2, 1.2) * scale, c.y + rng.range(-1.2, 1.2) * scale),
                1 | 2 => a + (b - a) * rng.range(-0.05, 1.05) + Vector2::new(1.0, -1.0) * rng.range(-2.0, 2.0) * CONFORM_TOL,
                3 => p(a.x + rng.range(-1.2, 1.2) * CONFORM_TOL, a.y + rng.range(-1.2, 1.2) * CONFORM_TOL),
                _ => cands.last().copied().unwrap_or(a),
            };
            cands.push(q);
        }
        let perp_tol = [CONFORM_TOL, 5.0 * CONFORM_TOL, f64::from(f32::EPSILON) * scale.max(1.0e3)][case % 3];
        let (sin, cos) = rng.range(0.0, 6.0).sin_cos();
        let basis = match case % 4 {
            0 => (Point3::new(2.6e6, 1.2e6, 400.0), Vector3::new(cos, sin, 0.0), Vector3::new(-sin, cos, 0.0)),
            _ => flat(),
        };
        let (a, b, d) = check(&format!("case {case}"), &outer, &holes, &cands, perp_tol, basis);
        (sorted, snapped, inserted) = (sorted + a as u32, snapped + b as u32, inserted + d as u32);
    }
    assert!(sorted > 300 && snapped > 200 && inserted > 300, "{sorted} {snapped} {inserted}");
}

/// Candidates exactly on the tolerance, and a few steps to each side of it, in
/// x and y, near vertices and edges, at coordinates where one step is larger
/// and larger against the tolerance.
#[test]
fn candidates_on_the_edge_of_the_tolerance() {
    let steps = |x: f64| {
        let (mut up, mut down, mut all) = (x, x, vec![x]);
        for _ in 0..3 {
            (up, down) = (up.next_up(), down.next_down());
            all.extend([up, down]);
        }
        all
    };
    for at in [0.0, 1.0, -7.3, 1.0e3, 2.6e6, 1.0e9, 1.0e12] {
        let outer = vec![p(at, at), p(at + 8.0, at), p(at + 8.0, at + 8.0), p(at + 4.0, at + 5.0), p(at, at + 8.0)];
        for perp_tol in [CONFORM_TOL, 4.0 * CONFORM_TOL] {
            let mut cands = Ring::new();
            for v in &outer {
                for d in [CONFORM_TOL, -CONFORM_TOL, perp_tol, -perp_tol] {
                    for (x, y) in steps(v.x + d).into_iter().zip(steps(v.y + d)) {
                        cands.extend([p(x, v.y), p(v.x, y), p(x, y), p(x, v.y + 3.0), p(v.x + 3.0, y), p(x, v.y - 3.0)]);
                    }
                }
            }
            let (sorted, ..) = check(&format!("at {at:e}"), &outer, &[], &cands, perp_tol, flat());
            assert!(sorted);
        }
    }
}

/// Equal x, equal distance and equal place along the edge: the first candidate
/// in the caller's order wins, in whichever order they come.
#[test]
fn ties_go_to_the_first_candidate() {
    let outer = vec![p(0.0, 0.0), p(4.0, 0.0), p(4.0, 4.0), p(0.0, 4.0)];
    let d = 0.5 * CONFORM_TOL;
    let mut cands = vec![p(d, 0.0), p(-d, 0.0), p(0.0, d), p(0.0, -d), p(0.0, 0.0), p(-0.0, 0.0), p(0.0, -0.0)];
    cands.extend([p(4.0 - d, d), p(4.0 + d, d), p(4.0 + d, -d), p(4.0 - d, -d)]);
    // Off the edge by +d and -d at one place along it, and doubled.
    cands.extend([p(2.0, d), p(2.0, -d), p(2.0, 0.0), p(2.0, d), p(2.0, -0.0)]);
    cands.extend((0..12).map(|i| p(4.0, 2.0 + f64::from(i % 4) * 0.25 * CONFORM_TOL)));
    let mut rng = Rng(7);
    for turn in 0..200 {
        let (sorted, snaps, inserts) = check(&format!("turn {turn}"), &outer, &[], &cands, CONFORM_TOL, flat());
        assert!(sorted && snaps && inserts);
        for i in (1..cands.len()).rev() {
            cands.swap(i, rng.below(i + 1));
        }
    }
}

#[test]
fn upright_level_zero_length_and_signed_zero_edges() {
    let mut outer = vec![p(0.0, 0.0), p(-0.0, 0.0), p(0.0, 2.0), p(2.0, 2.0), p(2.0, 2.0), p(2.0, -2.0), p(-0.0, -2.0)];
    outer.extend((1..14).map(|i| p(-0.0, -2.0 + f64::from(i) * 0.1)));
    let mut cands = Ring::new();
    for i in 0..24 {
        let y = -1.83 + f64::from(i) * 0.15;
        for x in [0.0, -0.0, CONFORM_TOL, -CONFORM_TOL, 2.0] {
            cands.extend([p(x, y), p(y, x)]);
        }
    }
    let (sorted, _, inserts) = check("upright", &outer, &[], &cands, CONFORM_TOL, flat());
    assert!(sorted && inserts);
}

/// Far out, at sizes whose products overflow, and with a value that is not
/// finite anywhere, in a ring or among the candidates.
#[test]
fn huge_and_non_finite_coordinates() {
    for mag in [1.0e6, 1.0e9, 1.0e12, 1.0e15, 1.0e140, 1.0e144, 1.0e146, 1.0e160, 1.0e200, 1.0e300] {
        for step in [1.0, mag * 1.0e-3] {
            let outer: Ring = (0..18).map(|i| p(mag + f64::from(i) * step, mag - f64::from(i * i % 7) * step)).collect();
            let mut cands: Ring = (0..40).map(|i| p(mag + f64::from(i) * 0.5 * step, mag - f64::from(i % 5) * step)).collect();
            cands.extend(outer.iter().zip(&outer[1..]).map(|(a, b)| a + (b - a) * 0.5));
            for perp_tol in [CONFORM_TOL, mag * 1.0e-12, mag * f64::from(f32::EPSILON)] {
                let basis = (Point3::new(mag, -mag, 0.0), Vector3::x(), Vector3::y());
                let (sorted, ..) = check(&format!("{mag:e} {step:e}"), &outer, &[], &cands, perp_tol, basis);
                assert_eq!(sorted, mag < 1.0e153, "{mag:e}");
            }
        }
    }

    let outer: Ring = (0..18).map(|i| p(f64::from(i), f64::from(i % 3))).collect();
    let hole: Ring = (0..18).map(|i| p(f64::from(i) + 0.3, f64::from(i % 2))).collect();
    let cands: Ring = (0..36).map(|i| p(f64::from(i) * 0.5 + 5.0e-5, f64::from(i % 3) * 0.5)).collect();
    let fine = check("finite", &outer, std::slice::from_ref(&hole), &cands, CONFORM_TOL, flat());
    assert_eq!(fine, (true, true, true));
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX, f64::MIN] {
        for slot in [0, 9, 17] {
            for axis in 0..2 {
                let spoil = |ring: &Ring| {
                    let mut ring = ring.clone();
                    ring[slot][axis] = bad;
                    ring
                };
                let (o, h, c) = (&outer, std::slice::from_ref(&hole), &cands);
                for (outer, holes, cands) in
                    [(&spoil(o), h, c), (o, &[spoil(&hole)][..], c), (o, h, &spoil(c)), (&spoil(o), h, &spoil(c))]
                {
                    let (sorted, ..) = check(&format!("{bad} {slot} {axis}"), outer, holes, cands, CONFORM_TOL, flat());
                    assert_eq!(sorted, cands.iter().all(|q| q.coords.amax() < 1.0e9 && !q.x.is_nan() && !q.y.is_nan()));
                }
            }
        }
    }
}
