// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The ground that the faces of one surface share, measured as area.

use crate::plan_check::{bounds, cross, overlap, Bins, TooLarge, MAX_TESTS, P2};

/// Scratch memory for one check.
const MAX_CHECK_BYTES: usize = 256 * 1024 * 1024;

/// The pieces of ground that lie under two faces at once.
pub(crate) fn shared_ground(count: usize, face: impl Fn(usize) -> [P2; 3]) -> Result<Vec<Vec<P2>>, String> {
    let mut pieces = Vec::new();
    each_overlap(count, face, MAX_CHECK_BYTES, |piece| pieces.push(piece.to_vec()))
        .map_err(|_| "surface is too complex to check for overlapping faces")?;
    Ok(pieces)
}

/// How much ground lies under two faces at once.
pub(crate) fn shared_area(count: usize, face: impl Fn(usize) -> [P2; 3]) -> Result<f64, String> {
    Ok(shared_ground(count, face)?.iter().map(|piece| outline_area(piece)).sum())
}

pub(crate) fn outline_area(outline: &[P2]) -> f64 {
    (1..outline.len().max(2) - 1).map(|i| cross(outline[0], outline[i], outline[i + 1])).sum::<f64>().abs() / 2.0
}

/// Hand the outline of every piece of ground that two triangles share to `found`.
/// Unlike `first_overlap` this has no tolerance: noise shows up as tiny pieces,
/// and the caller decides how much area it can accept.
fn each_overlap(
    count: usize,
    triangle: impl Fn(usize) -> [P2; 3],
    max_bytes: usize,
    mut found: impl FnMut(&[P2]),
) -> Result<(), TooLarge> {
    let bins = Bins::new(count, |i| bounds(triangle(i)), max_bytes)?;
    let mut remaining = MAX_TESTS;
    for cell in 0..bins.size * bins.size {
        let items = bins.candidates(cell, &mut remaining)?;
        for (k, &i) in items.iter().enumerate() {
            let a = triangle(i as usize);
            for &j in &items[k + 1..] {
                let b = triangle(j as usize);
                if !overlap(&a, &b, 0.0) {
                    continue;
                }
                // A pair shares several bins. The one with the corner of both boxes counts.
                let (p, q) = (bounds(a), bounds(b));
                let corner = [p[0].max(q[0]), p[1].max(q[1])];
                if bins.cells([corner[0], corner[1], corner[0], corner[1]]).next() == Some(cell) {
                    found(&shared(&a, &b));
                }
            }
        }
    }
    Ok(())
}

/// The outline of the ground under both triangles.
fn shared(a: &[P2; 3], b: &[P2; 3]) -> Vec<P2> {
    let side = cross(b[0], b[1], b[2]).signum();
    let mut outline = a.to_vec();
    for i in 0..3 {
        let height = |p: P2| side * cross(b[i], b[(i + 1) % 3], p);
        let mut kept = Vec::with_capacity(outline.len() + 1);
        for (k, &p) in outline.iter().enumerate() {
            let q = outline[(k + 1) % outline.len()];
            let (hp, hq) = (height(p), height(q));
            if hp >= 0.0 {
                kept.push(p);
            }
            if (hp > 0.0 && hq < 0.0) || (hp < 0.0 && hq > 0.0) {
                let t = hp / (hp - hq);
                kept.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
            }
        }
        outline = kept;
    }
    outline
}

#[cfg(test)]
mod tests {
    use super::*;

    const BYTES: usize = 1 << 26;

    /// #14219: the square of a 65,536-item cell wraps to zero on wasm32.
    /// An outlier keeps all the small triangles in the first cell.
    #[test]
    fn dense_cell_is_refused_before_comparing_pairs() {
        let triangle = |i| {
            let x = if i == 65_536 { 1000.0 } else { 0.0 };
            [[x, x], [x + 1.0, x], [x, x + 1.0]]
        };
        let result = each_overlap(65_537, triangle, BYTES, |_| panic!("over-budget pair visited"));
        assert!(result.is_err());
        assert!(crate::plan_check::first_overlap(65_537, triangle, 0.0, BYTES).is_err());
    }

    #[test]
    fn shared_ground_is_measured_once_per_pair() {
        let area = |all: &[[P2; 3]]| {
            let mut sum = 0.0;
            each_overlap(all.len(), |i| all[i], BYTES, |o| {
                sum += outline_area(o);
            })
            .unwrap();
            sum
        };
        // Half a square twice, and a fourfold one that spans many bins.
        let half = [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]];
        let far = [[40.0, 40.0], [41.0, 40.0], [40.0, 41.0]];
        assert!((area(&[half, half, far]) - 0.5).abs() < 1e-12);
        assert!((area(&[half, [[0.0, 0.0], [0.0, 2.0], [2.0, 0.0]], far, far]) - 1.0).abs() < 1e-12);
        assert_eq!(area(&[half, [[1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]]), 0.0);
        // Far narrower than any tolerance, and still all of its area.
        let sliver = [[0.0, 0.0], [1000.0, 0.0], [0.0, 0.0008]];
        assert!((area(&[sliver, sliver]) - 0.4).abs() < 1e-9);
    }
}
