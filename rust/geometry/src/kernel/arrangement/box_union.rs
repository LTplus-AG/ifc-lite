// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::classify::{cross3, strict_closed, sub_f64};
use super::{box_mesh, Tri};
use crate::kernel::broadphase::Aabb;

/// #14590. On four shared planes, two different diagonals can leave duplicate
/// patches in the classified union. For two boxes with the same cross-section,
/// the exact boundary follows from the union of their overlapping intervals.
#[cold]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn repair(meshes: &[&[Tri]], bounds: &[Aabb], out: &[Tri]) -> Option<Vec<Tri>> {
    let ([a, b], &[(lo, hi), (other_lo, other_hi)]) = (meshes, bounds) else {
        return None;
    };
    if a.len() != 12 || b.len() != 12 {
        return None;
    }
    let mut differing = (0..3).filter(|&i| lo[i] != other_lo[i] || hi[i] != other_hi[i]);
    let axis = differing.next()?;
    if differing.next().is_some() {
        return None;
    }
    let (l, r) = (lo[axis], hi[axis]);
    let (s, t) = (other_lo[axis], other_hi[axis]);
    // Exclude gaps, touching faces and containment. Neither endpoint is snapped.
    if !(l < s && s < r && r < t || s < l && l < t && t < r) {
        return None;
    }
    if !is_box(a, (lo, hi))
        || !is_box(b, (other_lo, other_hi))
        || strict_closed(out)
    {
        return None;
    }
    let (mut lower, mut upper) = (lo, hi);
    lower[axis] = l.min(s);
    upper[axis] = r.max(t);
    Some(box_mesh(lower, upper))
}

/// Every triangle must span half an outward box face. Its diagonal must
/// have one opposite use, forcing the complementary half on that same face.
/// This accepts either diagonal and any triangle order.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn is_box(tris: &[Tri], (lo, hi): Aabb) -> bool {
    if (0..3).any(|i| lo[i] >= hi[i]) {
        return false;
    }
    tris.iter().all(|&[a, b, c]| {
        if [a, b, c]
            .iter()
            .any(|p| (0..3).any(|i| p[i] != lo[i] && p[i] != hi[i]))
        {
            return false;
        }
        let normal = cross3(sub_f64(b, a), sub_f64(c, a));
        (0..3).any(|i| {
            a[i] == b[i]
                && a[i] == c[i]
                && ((a[i] == lo[i] && normal[i] < 0.0) || (a[i] == hi[i] && normal[i] > 0.0))
        })
    }) && strict_closed(tris)
}
