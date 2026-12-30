// SPDX-License-Identifier: MPL-2.0
//! Conforming refinement of a parameter-space triangulation on a curved basis.

use super::parametric::Basis;
use crate::math::tol::SURFACE_CREASE_EPS;
use crate::{scale_segments, Point3, TessellationQuality};
use rustc_hash::FxHashMap;
use std::f64::consts::TAU;

/// Most triangles a refined patch may reach. A pass that would exceed it is
/// not applied, so the patch keeps the coarser mesh it already has.
const MAX_TRIANGLES: usize = 262_144;
/// Each pass shrinks every over-long curved edge, so this bounds the passes
/// for any span a trim admits.
const MAX_PASSES: usize = 32;

/// Splits parameter-space edges until none spans more than one angular step
/// along a curved axis or crosses a vertex of a polyline generator. Whether
/// an edge splits, and where, depends only on its two end points, so the two
/// triangles sharing it split it alike and the mesh stays conforming. A
/// straight axis is never split: the surface is ruled along it.
pub(super) fn refine(
    basis: &Basis,
    quality: TessellationQuality,
    uv: &mut Vec<Point3<f64>>,
    mut indices: Vec<u32>,
) -> Vec<u32> {
    let step = TAU / scale_segments(72, 1, 288, quality) as f64;
    let curved = basis.angular_axes();
    let crease = basis.crease_axis();
    let split = |a: &Point3<f64>, b: &Point3<f64>| -> Option<f64> {
        if let Some(axis) = crease {
            let (low, high) = (a[axis].min(b[axis]), a[axis].max(b[axis]));
            let first = (low + SURFACE_CREASE_EPS).floor() + 1.0;
            let last = (high - SURFACE_CREASE_EPS).ceil() - 1.0;
            if first <= last {
                // The crossed vertex nearest the middle, so an edge across
                // many vertices halves each pass rather than losing one.
                let vertex = low.midpoint(high).round().clamp(first, last);
                return Some((vertex - a[axis]) / (b[axis] - a[axis]));
            }
        }
        (0..2)
            .any(|axis| curved[axis] && (b[axis] - a[axis]).abs() > step)
            .then_some(0.5)
    };
    for _ in 0..MAX_PASSES {
        let kept = uv.len();
        match pass(uv, &indices, &split) {
            Some(next) if next.len() <= 3 * MAX_TRIANGLES => indices = next,
            Some(_) => {
                uv.truncate(kept);
                break;
            }
            None => break,
        }
    }
    indices
}

/// One refinement pass, or `None` when no edge splits.
fn pass(
    uv: &mut Vec<Point3<f64>>,
    indices: &[u32],
    split: &impl Fn(&Point3<f64>, &Point3<f64>) -> Option<f64>,
) -> Option<Vec<u32>> {
    let mut cuts = FxHashMap::default();
    let mut cut = |a: u32, b: u32| -> Option<u32> {
        let (low, high) = (a.min(b), a.max(b));
        *cuts.entry((low, high)).or_insert_with(|| {
            let (p, q) = (uv[low as usize], uv[high as usize]);
            split(&p, &q).map(|t| {
                uv.push(p.lerp(&q, t));
                (uv.len() - 1) as u32
            })
        })
    };
    let triangles: Vec<_> = indices
        .chunks_exact(3)
        .map(|t| {
            let cuts = [cut(t[0], t[1]), cut(t[1], t[2]), cut(t[2], t[0])];
            ([t[0], t[1], t[2]], cuts)
        })
        .collect();
    if triangles.iter().all(|(_, cuts)| cuts.iter().all(Option::is_none)) {
        return None;
    }
    let mut refined = Vec::with_capacity(indices.len() * 2);
    for (triangle, cuts) in triangles {
        subdivide(triangle, cuts, uv, &mut refined);
    }
    Some(refined)
}

/// Replaces a triangle by the triangles its cut edges give, all wound as it
/// is. `cuts[k]` is the point on the edge from corner `k` to the next.
fn subdivide(t: [u32; 3], cuts: [Option<u32>; 3], uv: &[Point3<f64>], out: &mut Vec<u32>) {
    match cuts {
        [None, None, None] => return out.extend(t),
        [Some(ab), Some(bc), Some(ca)] => {
            let [a, b, c] = t;
            return out.extend([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca]);
        }
        _ => {}
    }
    for r in 0..3 {
        let [a, b, c] = [t[r], t[(r + 1) % 3], t[(r + 2) % 3]];
        match [cuts[r], cuts[(r + 1) % 3], cuts[(r + 2) % 3]] {
            [Some(m), None, None] => return out.extend([a, m, c, m, b, c]),
            [Some(ab), Some(bc), None] => {
                out.extend([ab, b, bc]);
                // The quad a, ab, bc, c is split along its shorter diagonal.
                let length = |p: u32, q: u32| (uv[p as usize] - uv[q as usize]).norm();
                return if length(a, bc) <= length(ab, c) {
                    out.extend([a, ab, bc, a, bc, c])
                } else {
                    out.extend([a, ab, c, ab, bc, c])
                };
            }
            _ => {}
        }
    }
}
