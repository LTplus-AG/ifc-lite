// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Narrow-phase classification for one candidate element pair. Faithful port
//! of `packages/clash/src/engine-ts/narrow.ts`: control flow, comparisons,
//! and result construction match bit-for-bit so the two engines agree.

use crate::aabb::{aabb_contains, bounds_of_points, overlap_bounds, signed_gap, Aabb};
use crate::depth::{
    box_penetration, clearly_inside, contained_solid_is_buried, crossing_vertex_penetration,
    depth_clash_result,
};
use crate::narrow_scan::{compute_contact_bounds, scan_triangle_pairs_with_scratch, PairScratch, ScanSummary};
use crate::shells::find_buried_shell_bounds;
use crate::tri_mesh::TriMesh;
use crate::vec3::{mid, Vec3};

/// Clash classification. Discriminants match the public ABI (`Hard = 0`, etc.).
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum ClashStatus {
    Hard = 0,
    Clearance = 1,
    Touch = 2,
}

/// How `NarrowResult::distance` was obtained. Discriminants match the public
/// ABI and the TS `ClashDistanceKind` (`Mesh = 0`, `Estimate = 1`).
///
/// `Mesh` is a value measured on the triangle meshes; `Estimate` is read off the
/// two element AABBs (the smallest overlapping box dimension) because no
/// crossing-triangle vertex of either mesh lies strictly inside the other solid.
/// The two are not interchangeable, so every result carries its provenance.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum DistanceKind {
    Mesh = 0,
    Estimate = 1,
}

/// The narrow-phase outcome for one element pair.
pub struct NarrowResult {
    pub status: ClashStatus,
    pub distance: f64,
    pub distance_kind: DistanceKind,
    pub point: Vec3,
    pub bounds: Aabb,
    /// For a `Hard` result, the f32 noise floor of `distance` along the
    /// direction it was measured (`depth_floor` / `estimate_floor`): the depth
    /// at or below which this pair would have been `Touch`. `None` otherwise.
    /// Carried out so the reported touching band is decided by the same rule
    /// as the verdict (#5639).
    pub depth_floor: Option<f64>,
}

/// Run the narrow phase for a candidate element pair.
///
/// `mode`: `0` = hard, `1` = clearance. `tolerance` and `clearance` carry the
/// rule parameters; `report_touch` toggles face-contact reporting. Returns
/// `None` when the pair is not a clash.
#[allow(clippy::too_many_arguments)]
#[cfg(test)]
pub fn test_pair(
    aabb_a: &Aabb,
    tri_a: &TriMesh,
    aabb_b: &Aabb,
    tri_b: &TriMesh,
    mode: u8,
    tolerance: f64,
    clearance: f64,
    report_touch: bool,
) -> Option<NarrowResult> {
    test_pair_with_scratch(
        aabb_a, tri_a, aabb_b, tri_b, mode, tolerance, clearance, report_touch,
        &mut PairScratch::default(),
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn test_pair_with_scratch(
    aabb_a: &Aabb,
    tri_a: &TriMesh,
    aabb_b: &Aabb,
    tri_b: &TriMesh,
    mode: u8,
    tolerance: f64,
    clearance: f64,
    report_touch: bool,
    scratch: &mut PairScratch,
) -> Option<NarrowResult> {
    let is_clearance = mode == 1;
    let margin = tolerance.max(if is_clearance { clearance } else { 0.0 });
    if tri_a.dop_separated_from(tri_b, margin) { return None; }

    // Iterate the smaller mesh, querying the larger one's BVH.
    let a_smaller = tri_a.count <= tri_b.count;
    let (small, large) = if a_smaller {
        (tri_a, tri_b)
    } else {
        (tri_b, tri_a)
    };

    let contained = aabb_contains(aabb_b, aabb_a) || aabb_contains(aabb_a, aabb_b);
    let scan = scan_triangle_pairs_with_scratch(
        small, large, aabb_a.min, aabb_b.min, contained, tolerance, margin, scratch,
    );
    let overlap = overlap_bounds(aabb_a, aabb_b);
    let contact_bounds = compute_contact_bounds(&scan, overlap);

    if scan.intersects {
        return classify_intersecting(
            small,
            large,
            &scan,
            aabb_a,
            aabb_b,
            overlap,
            contact_bounds,
            report_touch,
        );
    }

    // Fully-enclosed solid: one element's AABB is wholly inside the other's,
    // so it may be buried. No surface crossing means the inner solid is
    // entirely inside OR outside, so ray-casting one probe point of the
    // contained mesh decides it (correctly "outside" for a concave notch,
    // unlike an AABB test) — one chosen off the other's surface, see
    // `contained_solid_is_buried` (#5473). B-contains-A tested first so the
    // inner pick is deterministic on equal AABBs. Exact box-box depth when
    // both are boxes; else the AABB gap is an estimate.
    if is_enclosed(aabb_a, tri_a, aabb_b, tri_b) {
        // May legitimately return `None` (below the f32 floor and
        // `!report_touch`) — a suppressed touch, not "no clash" — so return
        // it as-is rather than falling through further.
        return depth_clash_result(
            box_penetration(small, large),
            -signed_gap(aabb_a, aabb_b),
            None,
            aabb_a,
            aabb_b,
            report_touch,
            overlap.center(),
            overlap,
        );
    }

    if signed_gap(aabb_a, aabb_b) < 0.0 {
        if let Some(res) = classify_buried_shell(aabb_a, tri_a, aabb_b, tri_b, report_touch) {
            return Some(res);
        }
    }

    if scan.min_dist == f64::INFINITY {
        // Broad-phase candidate with no triangle-level proximity — not a clash.
        return None;
    }

    // Surfaces coincide/touch with no genuine crossing, but the AABBs
    // penetrate beyond tolerance (coplanar surfaces, e.g. axis-aligned
    // boxes). AABB penetration ALONE is not enough: skewed/abutting members
    // sharing only a face have overlapping AABBs yet no shared volume (old
    // false-hard-clash bug, #1362). Confirm a real shared volume by probing
    // for an interior point inside BOTH solids — the vertex-centroid midpoint
    // (skewed overlaps) or the AABB-overlap centre (unequal-length aligned
    // overlaps); a bare face touch has neither. Accept if EITHER qualifies.
    if scan.min_dist <= tolerance {
        let gap = signed_gap(aabb_a, aabb_b);
        if gap < -tolerance && has_shared_volume_probe(aabb_a, tri_a, aabb_b, tri_b, &overlap) {
            // Tight contact region (clamped to the element overlap, not the
            // whole-element AABB intersection, #1362/#1402). Exact box-box
            // depth when both are boxes. May legitimately return `None`
            // (below the f32 floor and `!report_touch`) — a suppressed
            // touch, not "no shared volume" — so return it as-is rather
            // than falling through to the face-touch handling meant for
            // the "probes failed" case below.
            return depth_clash_result(
                box_penetration(small, large),
                -gap,
                None,
                aabb_a,
                aabb_b,
                report_touch,
                mid(scan.closest_a, scan.closest_b),
                contact_bounds,
            );
        }
    }

    // Clearance rule: ANY gap within the required clearance is a violation,
    // including sub-tolerance, nearly-touching gaps (the most severe). These
    // must not be swallowed by the touch band below.
    if is_clearance && scan.min_dist <= clearance {
        return Some(NarrowResult {
            status: ClashStatus::Clearance,
            distance: scan.min_dist,
            // `min_dist` is an exact triangle-to-triangle distance.
            distance_kind: DistanceKind::Mesh,
            point: mid(scan.closest_a, scan.closest_b),
            bounds: bounds_of_points(scan.closest_a, scan.closest_b),
            depth_floor: None,
        });
    }

    // Otherwise only bare contact within tolerance remains; suppressed unless the
    // rule opts in. `<=` so an exact touch at tolerance 0 is still caught.
    if scan.min_dist <= tolerance {
        if !report_touch {
            return None;
        }
        return Some(NarrowResult {
            status: ClashStatus::Touch,
            distance: scan.min_dist,
            distance_kind: DistanceKind::Mesh,
            point: mid(scan.closest_a, scan.closest_b),
            bounds: bounds_of_points(scan.closest_a, scan.closest_b),
            depth_floor: None,
        });
    }

    None
}

#[allow(clippy::too_many_arguments)]
fn classify_intersecting(
    small: &TriMesh,
    large: &TriMesh,
    scan: &ScanSummary,
    aabb_a: &Aabb,
    aabb_b: &Aabb,
    overlap: Aabb,
    contact_bounds: Aabb,
    report_touch: bool,
) -> Option<NarrowResult> {
    let point: Vec3 = if scan.contact_n > 0 {
        let n = scan.contact_n as f64;
        [scan.contact_sum[0] / n, scan.contact_sum[1] / n, scan.contact_sum[2] / n]
    } else {
        overlap.center()
    };
    // Exact box-box depth when both elements are boxes (see `box_penetration`);
    // otherwise the AABB overlap — an estimate, not a measured depth, since it
    // can be a dimension of one element. `depth_clash_result` applies the f32
    // floor to EVERY candidate depth before any estimate-vs-mesh selection, so
    // a pair below the floor reports `Touch` regardless of which quantity would
    // have been reported. For a contained pair the crossing-vertex penetration
    // is that third candidate: the estimate is fabricated there (the small
    // element's own extent), so without it a flush contained pair — whose only
    // measurable penetration is f32 noise — would be promoted to `Hard` at a
    // number that measures nothing (the eight Infra-Bridge pairs, see
    // `depth_clash_result`). `None` means "no crossing vertex inside at all"
    // (e.g. a thin member piercing straight through) — no evidence either way,
    // not evidence of a sub-floor contact. The deeper side wins, the small side
    // on a tie (the TS kernel's order).
    let mesh_evidence = match (scan.cross_small.as_ref(), scan.cross_large.as_ref()) {
        (Some(cs), Some(cl)) => match (
            crossing_vertex_penetration(small, large, cs),
            crossing_vertex_penetration(large, small, cl),
        ) {
            (Some(s), Some(l)) if l.depth > s.depth => Some(l),
            (s, l) => s.or(l),
        },
        _ => None,
    };
    depth_clash_result(
        box_penetration(small, large),
        (-signed_gap(aabb_a, aabb_b)).max(0.0),
        mesh_evidence,
        aabb_a,
        aabb_b,
        report_touch,
        point,
        contact_bounds,
    )
}

/// Returns `Some(result)` when a disconnected shell of either mesh is buried
/// inside the other solid and clears the hard-clash depth floor (#15596).
/// Returns `None` otherwise so a zero-thickness sheet cannot swallow clearance
/// or shared-volume checks downstream.
fn classify_buried_shell(
    aabb_a: &Aabb,
    tri_a: &TriMesh,
    aabb_b: &Aabb,
    tri_b: &TriMesh,
    report_touch: bool,
) -> Option<NarrowResult> {
    let (buried_bounds, host_bounds) =
        if let Some(b) = find_buried_shell_bounds(tri_a, tri_b, aabb_b, aabb_a, aabb_b) {
            (b, aabb_b)
        } else if let Some(b) = find_buried_shell_bounds(tri_b, tri_a, aabb_a, aabb_a, aabb_b) {
            (b, aabb_a)
        } else {
            return None;
        };
    depth_clash_result(
        None,
        (-signed_gap(&buried_bounds, host_bounds)).max(0.0),
        None,
        aabb_a,
        aabb_b,
        report_touch,
        buried_bounds.center(),
        buried_bounds,
    )
    .filter(|res| res.status == ClashStatus::Hard)
}

fn is_enclosed(aabb_a: &Aabb, tri_a: &TriMesh, aabb_b: &Aabb, tri_b: &TriMesh) -> bool {
    if aabb_contains(aabb_b, aabb_a) {
        contained_solid_is_buried(tri_a, tri_b, aabb_a, aabb_b)
    } else if aabb_contains(aabb_a, aabb_b) {
        contained_solid_is_buried(tri_b, tri_a, aabb_a, aabb_b)
    } else {
        false
    }
}

fn has_shared_volume_probe(
    aabb_a: &Aabb,
    tri_a: &TriMesh,
    aabb_b: &Aabb,
    tri_b: &TriMesh,
    overlap: &Aabb,
) -> bool {
    let probe_centroid = mid(tri_a.vertex_centroid(), tri_b.vertex_centroid());
    let probe_overlap = overlap.center();
    // Each probe counts only when it is CLEARLY inside both solids: for a flush
    // pair the AABB-overlap centre sits ON the shared face, where ray parity is
    // a coin flip, and a lucky flip used to report the pair Hard at the AABB
    // estimate (an element dimension, not a depth) — differently wherever the
    // model sat (#5751). Same rule as `contained_solid_is_buried`.
    let inside_both = |p: Vec3| {
        clearly_inside(tri_a, p, aabb_a, aabb_b) && clearly_inside(tri_b, p, aabb_a, aabb_b)
    };
    inside_both(probe_centroid) || inside_both(probe_overlap)
}
