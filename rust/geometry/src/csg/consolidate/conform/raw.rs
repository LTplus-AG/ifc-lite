// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Seam conforming for plane buckets that bypass the planar union round-trip.

use super::{conform_ring, corners::Source, project, snap_near_duplicates, PlanBucket};
use nalgebra::{Point2, Point3};

/// Split singleton/fallback triangles at peer seam vertices.
///
/// Raw triangles are insertion sources in the seam map, but historically were
/// not insertion targets. A long raw edge opposite two shorter edges therefore
/// survived phase B as a T-junction. Work on a copy so a rejected conformed
/// candidate cannot alter the baseline output. `seam` holds the stored positions
/// behind `candidates`: a split corner is stored where its peer stores it. Without
/// them, corners are not shared and every split corner stays on the plane.
pub(super) fn conform_raw_triangles(
    plan: &mut PlanBucket,
    candidates: &[Point2<f64>],
    seam: &[Point3<f64>],
) -> bool {
    if plan.raw.is_empty() || candidates.is_empty() {
        return false;
    }

    let split = |tri: &[Point3<f64>; 3]| {
        let mut ring: Vec<Point2<f64>> = tri
            .iter()
            .map(|p| {
                let d = *p - plan.origin;
                Point2::new(d.dot(&plan.u_axis), d.dot(&plan.v_axis))
            })
            .collect();
        let mut triangle_changed =
            snap_near_duplicates(&mut ring, candidates, plan.origin, plan.u_axis, plan.v_axis);
        triangle_changed |= conform_ring(&mut ring, candidates);
        triangle_changed.then_some(ring)
    };
    let rings: Vec<Option<Vec<Point2<f64>>>> = plan.raw.iter().map(split).collect();
    let vertices: Vec<Point2<f64>> = rings.iter().flatten().flatten().copied().collect();
    if vertices.is_empty() {
        return false;
    }
    let frame = plan.frame();
    let own = match seam {
        [] => Vec::new(),
        _ => plan.raw.iter().flatten().map(|p| (*p, project(frame, p))).collect(),
    };
    let stored = Source::new(frame, own).store(seam, &vertices);
    let mut rest = stored.as_slice();

    let mut conformed = Vec::with_capacity(plan.raw.len());
    for (tri, ring) in plan.raw.iter().zip(&rings) {
        let Some(ring) = ring else {
            conformed.push(*tri);
            continue;
        };
        let (lifted, after) = rest.split_at(ring.len());
        rest = after;
        let mut loops = Vec::with_capacity(1);
        cut_folds(lifted, &mut loops);
        let folded = loops.len() != 1 || loops[0].len() != lifted.len();
        for lifted in &loops {
            // Pick the boundary apex whose fan has the strongest weakest triangle.
            // With one split edge this is the untouched opposite corner, preserving
            // the old two-triangle topology while avoiding a collinear fan triangle.
            let mut best = (0, 0.0_f64);
            for apex in 0..lifted.len() {
                let mut min_area = f64::MAX;
                for offset in 1..lifted.len() - 1 {
                    let edge_a = lifted[(apex + offset) % lifted.len()] - lifted[apex];
                    let edge_b = lifted[(apex + offset + 1) % lifted.len()] - lifted[apex];
                    min_area = min_area.min(edge_a.cross(&edge_b).norm_squared());
                }
                if min_area > best.1 {
                    best = (apex, min_area);
                }
            }
            if best.1 > f64::EPSILON {
                for offset in 1..lifted.len() - 1 {
                    conformed.push([
                        lifted[best.0],
                        lifted[(best.0 + offset) % lifted.len()],
                        lifted[(best.0 + offset + 1) % lifted.len()],
                    ]);
                }
            } else {
                // Insertions on every side leave no non-collinear boundary apex.
                let around: &[Point3<f64>] = if folded { lifted } else { tri };
                let sum = around.iter().skip(1).fold(around[0].coords, |sum, p| sum + p.coords);
                let centre = Point3::from(sum / around.len() as f64);
                for i in 0..lifted.len() {
                    conformed.push([centre, lifted[i], lifted[(i + 1) % lifted.len()]]);
                }
            }
        }
    }

    plan.raw_conformed = Some(conformed);
    true
}

/// Cut a ring that comes back to a point it already has into the loops between.
///
/// In a triangle thinner than the conform tolerance, the third corner lies within reach
/// of the long edge and is put into it: the ring runs along that edge and back. A fan of
/// it covers the triangle once each way, two sheets on top of one another. The triangle
/// across the long edge takes the corner in as well and covers what this one gives up.
/// A loop of two points encloses nothing.
///
/// Every seam point on a folded edge nests one loop deeper, so the pieces wait on the heap
/// and not on the call stack, which is 8 MiB on wasm32 (#16021).
fn cut_folds(ring: &[Point3<f64>], loops: &mut Vec<Vec<Point3<f64>>>) {
    let mut pending = vec![ring.to_vec()];
    while let Some(mut ring) = pending.pop() {
        let fold = (0..ring.len()).find_map(|i| {
            let j = (i + 1..ring.len()).find(|&j| ring[j] == ring[i])?;
            Some((i, j))
        });
        if let Some((i, j)) = fold {
            // `ring[i..j]` stays; `ring[j..]` and then `ring[..i]` move to the rest. The rest
            // goes in first, so all loops of `ring[i..j]` come out before any of its own.
            ring.rotate_left(i);
            let rest = ring.split_off(j - i);
            pending.push(rest);
            pending.push(ring);
        } else if ring.len() >= 3 {
            loops.push(ring);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One point per number: equal numbers are one point the ring comes back to.
    fn ring_of(ids: impl IntoIterator<Item = u32>) -> Vec<Point3<f64>> {
        ids.into_iter()
            .map(|id| Point3::new(f64::from(id), 0.5, -1.0))
            .collect()
    }

    /// The definition `cut_folds` has to match, loop for loop: cut at the first point
    /// that comes again, all of the inner piece before the rest.
    fn cut_folds_by_recursion(ring: &[Point3<f64>], loops: &mut Vec<Vec<Point3<f64>>>) {
        for i in 0..ring.len() {
            if let Some(j) = (i + 1..ring.len()).find(|&j| ring[j] == ring[i]) {
                cut_folds_by_recursion(&ring[i..j], loops);
                cut_folds_by_recursion(&[&ring[j..], &ring[..i]].concat(), loops);
                return;
            }
        }
        if ring.len() >= 3 {
            loops.push(ring.to_vec());
        }
    }

    /// The fan apex and the triangle order follow from the order of the loops and from
    /// the point each one starts at, so both are fixed here (#16021).
    #[test]
    fn nested_folds_are_cut_innermost_first() {
        let nested = ring_of([0, 1, 2, 3, 4, 5, 3, 6, 2, 7, 1, 8]);
        let mut loops = Vec::new();
        cut_folds(&nested, &mut loops);
        let expected = [[3, 4, 5], [3, 6, 2], [2, 7, 1], [1, 8, 0]].map(ring_of);
        assert_eq!(loops, expected);

        // Every ring of up to seven points over four places.
        for len in 0..=7 {
            for code in 0..4_u32.pow(len) {
                let ring = ring_of((0..len).map(|at| code / 4_u32.pow(at) % 4));
                let (mut cut, mut reference) = (Vec::new(), Vec::new());
                cut_folds(&ring, &mut cut);
                cut_folds_by_recursion(&ring, &mut reference);
                assert_eq!(cut, reference, "{ring:?}");
            }
        }
    }

    /// Each seam point on a folded edge nests one level deeper. One call per level would
    /// need more stack for this many than the thread has (#16021).
    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn a_fold_through_thousands_of_seam_points_does_not_use_the_call_stack() {
        const K: u32 = 4_000;
        let cut = || {
            // Out through 1..=K, around the tip, back through K..=1.
            let folded = |base: &[u32], tip: &[u32]| {
                let ids = base.iter().copied().chain(1..=K).chain(tip.iter().copied());
                let mut loops = Vec::new();
                cut_folds(&ring_of(ids.chain((1..=K).rev())), &mut loops);
                loops
            };
            (folded(&[0], &[K + 1]), folded(&[0, K + 3], &[K + 1, K + 2]))
        };
        let (flat, open) = std::thread::Builder::new()
            .stack_size(256 * 1024)
            .spawn(cut)
            .expect("spawn the small-stack thread")
            .join()
            .expect("cut the folds");
        assert!(flat.is_empty(), "a line there and back: {flat:?}");
        // With two points at each end, the ends are all that encloses anything.
        assert_eq!(open, [[K, K + 1, K + 2], [1, 0, K + 3]].map(ring_of));
    }
}
