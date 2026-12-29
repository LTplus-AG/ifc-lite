// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The ground that the faces of one surface share, measured as area.

use crate::geom2d_clip::apart;
use crate::plan_check::{bounds, cross, overlap, Bins, TooLarge, MAX_TESTS, P2};

/// Scratch memory for one check.
const MAX_CHECK_BYTES: usize = 256 * 1024 * 1024;

/// Hand every piece of ground that lies under two faces at once to `found`, which
/// may refuse it. None is kept here: there can be millions.
pub(crate) fn shared_ground(
    count: usize,
    face: impl Fn(usize) -> [P2; 3],
    found: impl FnMut(&[P2]) -> Result<(), String>,
) -> Result<(), String> {
    each_overlap(count, face, MAX_CHECK_BYTES, found)
}

/// How much ground lies under two faces at once.
pub(crate) fn shared_area(count: usize, face: impl Fn(usize) -> [P2; 3]) -> Result<f64, String> {
    let mut area = 0.0;
    shared_ground(count, face, |piece| {
        area += outline_area(piece);
        Ok(())
    })?;
    Ok(area)
}

/// How much ground two triangles share. None if they only meet in shared corners.
pub(crate) fn pair_area(a: &[P2; 3], b: &[P2; 3]) -> f64 {
    if overlap(a, b, 0.0) { outline_area(&shared(a, b)) } else { 0.0 }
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
    mut found: impl FnMut(&[P2]) -> Result<(), String>,
) -> Result<(), String> {
    let too_large = |_: TooLarge| "surface is too complex to check for overlapping faces".to_string();
    let boxes: Vec<[f64; 4]> = (0..count).map(|i| bounds(triangle(i))).collect();
    let bins = Bins::new(count, |i| boxes[i], max_bytes).map_err(too_large)?;
    let mut remaining = MAX_TESTS as u64;
    for cell in 0..bins.size * bins.size {
        let items = bins.at(cell);
        // Every pair of a cell has its boxes compared, which is paid for before the
        // first one. That is far less work than a full test, so eight count as one.
        // Thin slanting faces share many cells, and few of their pairs come closer.
        let pairs = items.len() as u64 * (items.len() as u64).saturating_sub(1) / 2;
        remaining = remaining.checked_sub(pairs.div_ceil(8)).ok_or_else(|| too_large(TooLarge))?;
        for (k, &i) in items.iter().enumerate() {
            let a = triangle(i as usize);
            for &j in &items[k + 1..] {
                let (p, q) = (boxes[i as usize], boxes[j as usize]);
                if apart(p, q) { continue; }
                // A pair shares several bins. The one with the corner of both boxes counts.
                let corner = [p[0].max(q[0]), p[1].max(q[1])];
                if bins.cells([corner[0], corner[1], corner[0], corner[1]]).next() != Some(cell) { continue; }
                remaining = remaining.checked_sub(1).ok_or_else(|| too_large(TooLarge))?;
                let b = triangle(j as usize);
                if overlap(&a, &b, 0.0) {
                    found(&shared(&a, &b))?;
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
                Ok(())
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
        // The first refusal ends the walk.
        let mut seen = 0;
        let refused = shared_ground(3, |_| half, |_| {
            seen += 1;
            Err("enough".into())
        });
        assert_eq!((refused, seen), (Err("enough".to_string()), 1));
        // Far narrower than any tolerance, and still all of its area.
        let sliver = [[0.0, 0.0], [1000.0, 0.0], [0.0, 0.0008]];
        assert!((area(&[sliver, sliver]) - 0.4).abs() < 1e-9);
    }
}
