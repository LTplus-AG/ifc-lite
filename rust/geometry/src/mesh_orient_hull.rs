// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The shell a cut leaves with a hairline seam, as a container (#14136).
//!
//! A cut may leave a seam narrower than the 0.1 mm grid it is accepted on.
//! The weld of the winding pass is ten times finer, so the shell with the
//! seam reads as open there, and the void pieces the cut leaves wholly inside
//! it had no container: each was turned outward and the element gained twice
//! its volume. An edge used four times takes the same path without any seam.
//!
//! Such a shell can have a hundred thousand triangles and hold hundreds of
//! void pieces, so what it holds is not found by a winding sum over all of it
//! per point. Two opposite rays from each sample point count their crossings
//! of the shell, through the kernel's triangle index and by exact signs
//! ([`exact_ray_hits_tri`] settles a ray through an edge the same way on
//! every platform). On a closed surface both rays count the winding number.
//! Where they differ (a ray runs through the seam, or the point lies on the
//! shell), a second pair with another lean is counted. Where that differs
//! too, nothing is known about the point, and so nothing about its shell:
//! that shell, and what lies in it, reads as it did before this step. No
//! rounded sum decides anything here.

use super::{ClosedSpan, Tri, NESTING_WORK_BUDGET, SAMPLES};
use crate::kernel::arrangement::exact_ray_hits_tri;
use crate::kernel::broadphase::Bvh;
use crate::kernel::predicates::orient3d_explicit;
use crate::kernel::Sign;

/// Lean of the counting rays, per unit along their axis, in the two other
/// axes. Off-axis, so a ray from a corner of an axis-aligned void seldom
/// runs through the edges of the faces above it. The second pair is counted
/// only where the first pair differs; it lands apart from the first along a
/// diagonal, so no seam that runs along an axis meets both.
const LEANS: [[f64; 2]; 2] = [[0.013_7, 0.008_9], [-0.008_9, -0.013_7]];

/// Work charged per ray, and per triangle the index offers it: the exact test.
const RAY_WORK: usize = 16;

/// The triangles outside every closed shell, as one more shell for the
/// nesting test, when the whole mesh is closed by the rule a cut is accepted
/// under ([`crate::mesh_check::closed_enough_to_emit`]: the 0.1 mm grid, or
/// hairlines only). That covers a seam of up to about 0.2 mm, T-junctions
/// without any gap, and bodies that share an edge.
///
/// The rest is appended to `tris` and its span returned. It is a container
/// only, never turned itself, and it holds a shell only where it winds
/// outward around it ([`holds`]), so its volume as a whole decides nothing:
/// the span's `vol6` is not a volume and is never read.
/// The caller asks only for a mesh that has triangles outside closed shells.
#[cold]
#[inline(never)]
pub(super) fn open_hull(mesh: &crate::Mesh, spans: &[ClosedSpan], tris: &mut Vec<usize>, ntri: usize) -> Option<ClosedSpan> {
    if !spans.iter().any(|span| span.authored == -1 && span.encloses()) || !crate::mesh_check::closed_enough_to_emit(mesh) {
        return None;
    }
    let start = tris.len();
    let mut shelled = vec![false; ntri];
    for &t in tris.iter() {
        shelled[t] = true;
    }
    tris.extend((0..ntri).filter(|&t| !shelled[t]));
    Some(ClosedSpan { start, end: tris.len(), vol6: 0.0, authored: 1 })
}

/// Which of the `closed` shells lie inside the hull `theirs`: all [`SAMPLES`]
/// points of the shell, as for a closed container, and only where the hull
/// winds OUTWARD around the point. The sign matters because the hull is
/// every open piece of the mesh at once: inside a piece that is wound inward
/// a shell has no container, whatever the other pieces are. `boxes` holds
/// the boxes of `closed`, then the hull's.
///
/// Per shell: `Some(true)` inside, `Some(false)` one point is outside, `None`
/// not known (both pairs of rays from a point differ and no point is
/// outside: a point lies on a face of the hull, or its rays met the seam
/// twice). A point on an edge or a corner of the hull mostly reads as
/// outside instead: both rays of a pair leave the solid at once.
/// `None` for all of them past the work limit.
#[cold]
#[inline(never)]
pub(super) fn holds(
    closed: &[ClosedSpan],
    boxes: &[([f64; 3], [f64; 3])],
    theirs: &[usize],
    tris: &[usize],
    tri: &dyn Fn(usize) -> Tri,
) -> Option<Vec<Option<bool>>> {
    let (lo, hi) = boxes[closed.len()];
    // Count along the hull's thinnest axis: the shortest rays.
    let c = (0..3).min_by(|&i, &j| (hi[i] - lo[i]).total_cmp(&(hi[j] - lo[j])))?;
    let (a, b) = ((c + 1) % 3, (c + 2) % 3);
    let reach = hi[c] - lo[c];
    if reach <= 0.0 || reach.is_nan() {
        return None;
    }
    // A point beyond the hull's box along the ray from `at`, up or down.
    let far = |at: [f64; 3], up: bool, lean: [f64; 2]| {
        let rise = if up { hi[c] + reach - at[c] } else { lo[c] - reach - at[c] };
        let mut to = at;
        to[a] += rise * lean[0];
        to[b] += rise * lean[1];
        to[c] += rise;
        to
    };
    let hull: Vec<Tri> = theirs.iter().map(|&t| tri(t)).collect();
    let index = Bvh::build(&hull);
    let mut work = hull.len();
    let mut near: Vec<u32> = Vec::new();
    let mut held = vec![Some(false); closed.len()];
    for (shell, span) in closed.iter().enumerate() {
        let own = &tris[span.start..span.end];
        let boxed = (0..3).all(|k| boxes[shell].0[k] >= lo[k] && boxes[shell].1[k] <= hi[k]);
        if !span.encloses() || !boxed {
            continue;
        }
        held[shell] = Some(true);
        for k in 0..SAMPLES {
            let at = super::sample(own, tri, k);
            let mut within = None;
            for lean in LEANS {
                let mut crossed = [0i32; 2];
                for (count, up) in crossed.iter_mut().zip([true, false]) {
                    let to = far(at, up, lean);
                    near.clear();
                    index.ray_candidates(at, to, &mut near);
                    work = work.saturating_add(RAY_WORK * (1 + near.len()));
                    *count = crossings(&hull, &near, at, to);
                }
                if work > NESTING_WORK_BUDGET {
                    return None;
                }
                if crossed[0] == crossed[1] {
                    within = Some(crossed[0] > 0);
                    break;
                }
            }
            match within {
                Some(true) => {}
                // One point outside settles it, whatever the others are.
                Some(false) => {
                    held[shell] = Some(false);
                    break;
                }
                None => held[shell] = None,
            }
        }
    }
    Some(held)
}

/// Crossings of the hull by the ray from `at` to `to`, among the triangles
/// `near` it: out of the solid counts one, into it minus one.
fn crossings(hull: &[Tri], near: &[u32], at: [f64; 3], to: [f64; 3]) -> i32 {
    near.iter()
        .map(|&i| &hull[i as usize])
        // Two equal corners span no area: no ray passes all three edges on one side.
        .filter(|t| t[0] != t[1] && t[1] != t[2] && t[2] != t[0] && exact_ray_hits_tri(at, to, t))
        .map(|t| if orient3d_explicit(t[0], t[1], t[2], at) == Sign::Positive { 1 } else { -1 })
        .sum()
}
