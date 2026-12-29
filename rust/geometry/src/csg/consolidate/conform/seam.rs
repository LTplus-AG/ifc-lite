// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The seam map: every corner some plane bucket kept, for the others to conform to.
//!
//! Split out of `conform.rs` to keep it under the module-size ratchet.

use super::PlanBucket;
use nalgebra::Point3;

/// A ring vertex that survived `weld_near_coincident_2d` + `simplify_2d_collinear`
/// in at least one plane bucket, keyed by its 0.1 mm-quantised position.
///
/// `buckets`/`first` answer the only question that separates the two cases the
/// simplify conflates: did some bucket OTHER than this one keep this position as a
/// hard corner? A genuine seam vertex is a corner in the abutting bucket (on
/// dental_clinic #217 the four peers keep it at sin = 1.00), so it is recorded; an
/// i_overlay phantom is near-collinear in EVERY bucket that touches it, so it is
/// dropped everywhere and never becomes an insertion source.
pub(in crate::csg::consolidate) struct SeamVert {
    /// First 3D position seen at this key — inserted verbatim, so the lift lands
    /// exactly on the peer bucket's vertex rather than on a dequantised cell centre.
    pub(super) pos: Point3<f64>,
    pub(super) buckets: u32,
    pub(super) first: u32,
    last: u32,
}

pub(in crate::csg::consolidate) type SeamMap = std::collections::BTreeMap<(i64, i64, i64), SeamVert>;

/// Quantise one coordinate onto the 0.1 mm seam lattice.
pub(super) fn quantize(v: f64) -> i64 {
    (v * 1.0e4).round() as i64
}

/// Inclusive range bounds on the 0.1 mm lattice `SeamMap` is keyed by. Widened by
/// `pad` plus one cell on each side so the range is a strict SUPERSET of the box —
/// the plane and AABB tests inside `conform_plans` still reject everything spurious,
/// this only stops each bucket walking the whole map.
pub(super) fn seam_bounds(lo: [f64; 3], hi: [f64; 3], pad: f64) -> ((i64, i64, i64), (i64, i64, i64)) {
    (
        (quantize(lo[0] - pad).saturating_sub(1), i64::MIN, i64::MIN),
        (quantize(hi[0] + pad).saturating_add(1), i64::MAX, i64::MAX),
    )
}

/// Record `p` as kept by bucket `bid`. Buckets are visited in order, so `last`
/// dedupes repeats inside one bucket without a per-position set. BTreeMap keeps the
/// whole pass target-independent (native == wasm), like the bucket map itself.
pub(in crate::csg::consolidate) fn record_seam_vert(map: &mut SeamMap, bid: u32, p: Point3<f64>) {
    let key = (quantize(p.x), quantize(p.y), quantize(p.z));
    match map.get_mut(&key) {
        Some(e) => {
            if e.last != bid {
                e.buckets += 1;
                e.last = bid;
            }
        }
        None => {
            map.insert(
                key,
                SeamVert {
                    pos: p,
                    buckets: 1,
                    first: bid,
                    last: bid,
                },
            );
        }
    }
}

/// Build the seam map from finished plans: every kept corner of every bucket, in
/// bucket order, keyed at 0.1 mm.
///
/// Deferred rather than recorded inline during phase A because ~85% of hosts are
/// already watertight and never consult it, and paying a BTreeMap insert per ring
/// vertex on all of them cost +61% geometry time on the ISSUE_129 fixture.
/// Bucket-ordered iteration keeps it target-independent, exactly as the inline
/// version was.
pub(in crate::csg::consolidate) fn build_seam_map(plans: &[PlanBucket]) -> SeamMap {
    let mut seam = SeamMap::new();
    for plan in plans {
        for tri in &plan.raw {
            for p in tri {
                record_seam_vert(&mut seam, plan.bid, *p);
            }
        }
        for region in &plan.regions {
            for p in region.stored_ring(plan.frame()) {
                record_seam_vert(&mut seam, plan.bid, p);
            }
        }
    }
    seam
}
