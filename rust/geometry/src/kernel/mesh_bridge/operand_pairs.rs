// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14931. A dense solid difference can intersect every candidate before
//! the first expensive exact predicate. Reserve one incidence visit per
//! triangle in each pair that can reach both supporting planes.

use crate::kernel::arrangement::Tri;
use crate::kernel::broadphase::{tri_aabb, Bvh};
use crate::kernel::budget::incidence_work;
use crate::kernel::coplanar::clip_supported;
use crate::kernel::near_band::NearBand;
use crate::kernel::predicates::orient3d_explicit;
use crate::kernel::retriangulate::projection_axis;
use crate::kernel::tritri::near_coplanar;
use crate::kernel::Sign;

const MAX_PAIRS: usize = (incidence_work::OP_LIMIT / 2) as usize;

#[inline]
pub(super) fn admit(host: &[Tri], cutter: &[Tri]) -> bool {
    // Only run (and charge) the extra traversal when a cut could exceed
    // the allowance by itself. The product is never grounds for refusal.
    host.len().saturating_mul(cutter.len()) <= MAX_PAIRS || reserve_pairs(host, cutter)
}

// A diagonal trench can cover the terrain in projection. Check both
// supporting planes, then the actual constraints for flush faces.
fn needs_pair(a: &Tri, b: &Tri, band: &NearBand) -> bool {
    let sides = |plane: &Tri, tri: &Tri| {
        tri.map(|p| orient3d_explicit(plane[0], plane[1], plane[2], p))
    };
    let ab = sides(a, b);
    let ba = sides(b, a);
    let zero = [Sign::Zero; 3];
    let coplanar = ab == zero || ba == zero;
    let separated = |s: [Sign; 3]| s[0] != Sign::Zero && s[0] == s[1] && s[1] == s[2];
    if !coplanar && !separated(ab) && !separated(ba) {
        return true;
    }
    // A collapsed plane gives three zeros but cannot host a projected clip.
    if coplanar && (projection_axis(a).is_none() || projection_axis(b).is_none()) {
        return true;
    }
    // Match the two constraint directions in the arrangement. A contained
    // triangle can contribute edges in only one direction.
    (coplanar || near_coplanar(a, b, band))
        && (!clip_supported(a, b).is_empty() || !clip_supported(b, a).is_empty())
}

#[cold]
fn reserve_pairs(a: &[Tri], b: &[Tri]) -> bool {
    // Overlap is symmetric. Index the smaller operand so a box cutting a
    // detailed solid, or vice versa, needs only a box-sized tree. Chunking
    // bounds even a single row when both meshes are large.
    let (index, queries) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let band = NearBand::from_operands(a, b);
    let mut row = Vec::new();
    let mut pairs = 0;
    'count: for chunk in index.chunks(MAX_PAIRS) {
        let tree = Bvh::build(chunk);
        for tri in queries {
            row.clear();
            tree.query(&tri_aabb(tri), &mut row);
            for &j in &row {
                if !needs_pair(&chunk[j as usize], tri, &band) {
                    continue;
                }
                pairs += 1;
                if pairs > MAX_PAIRS {
                    break 'count;
                }
            }
        }
    }
    // Stop on the first excess pair. Doubling still fits on wasm32.
    incidence_work::spend(2 * pairs).is_ok()
}
