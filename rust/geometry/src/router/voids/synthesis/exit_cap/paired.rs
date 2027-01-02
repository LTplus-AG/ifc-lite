// SPDX-License-Identifier: MPL-2.0

use super::{local, Cap, CutterFrame, ExitCaps, CAP_PARALLEL_COS, NORMALIZE_EPSILON};
use crate::router::voids::geom::mesh_point;
use crate::router::voids::prism_cut::paired_cap::paired_exact_jambs;
use crate::Mesh;
use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;

fn ring_signed_area(ring: &[[f64; 2]]) -> f64 {
    let Some(first) = ring.first() else {
        return 0.0;
    };
    ring[1..]
        .windows(2)
        .map(|w| {
            0.5 * ((w[0][0] - first[0]) * (w[1][1] - first[1])
                - (w[0][1] - first[1]) * (w[1][0] - first[0]))
        })
        .sum()
}

fn shapes_area(shapes: &[Vec<Vec<[f64; 2]>>]) -> f64 {
    shapes
        .iter()
        .filter_map(|shape| shape.first().map(|outer| (outer, &shape[1..])))
        .map(|(outer, holes)| {
            let holes_area: f64 = holes.iter().map(|h| ring_signed_area(h).abs()).sum();
            (ring_signed_area(outer).abs() - holes_area).max(0.0)
        })
        .sum()
}

fn cross2(o: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

/// Exact Minkowski sum `poly ⊕ [-band, band]²` of a convex polygon with the
/// `flush_band` square, returned as a CCW ring. Contains every point within
/// Euclidean distance `band` of `poly` and stays within `√2 · band` even at
/// sharp corners.
fn dilate_ccw(poly: &[[f64; 2]], band: f64) -> Vec<[f64; 2]> {
    let mut pts = Vec::with_capacity(poly.len() * 4);
    for &[x, y] in poly {
        for dx in [-band, band] {
            for dy in [-band, band] {
                pts.push([x + dx, y + dy]);
            }
        }
    }
    for i in 1..pts.len() {
        let key = pts[i];
        let mut j = i;
        while j > 0
            && key[0]
                .total_cmp(&pts[j - 1][0])
                .then_with(|| key[1].total_cmp(&pts[j - 1][1]))
                .is_lt()
        {
            pts[j] = pts[j - 1];
            j -= 1;
        }
        pts[j] = key;
    }
    pts.dedup();
    let mut hull = Vec::with_capacity(pts.len() + 1);
    for &p in &pts {
        while hull.len() >= 2 && cross2(hull[hull.len() - 2], hull[hull.len() - 1], p) <= 0.0 {
            hull.pop();
        }
        hull.push(p);
    }
    let lower = hull.len();
    for &p in pts.iter().rev().skip(1) {
        while hull.len() > lower && cross2(hull[hull.len() - 2], hull[hull.len() - 1], p) <= 0.0 {
            hull.pop();
        }
        hull.push(p);
    }
    hull.pop();
    hull
}

#[inline(never)]
fn overlay_paths(
    subject: &[Vec<[f64; 2]>],
    clip: &[Vec<[f64; 2]>],
    rule: OverlayRule,
) -> Option<Vec<Vec<Vec<[f64; 2]>>>> {
    crate::overlay_grid::overlay(subject, clip, rule, FillRule::NonZero)
}

/// Whether every host face on the cap at `cap` lies between two solids (#14571).
///
/// Bodies that touch there have opposite-facing faces covering the same 2D
/// region over the cutter's footprint: every point of each side must lie within
/// `flush_band` of the opposite side (`pos \ dilate(neg, band)` and
/// `neg \ dilate(pos, band)` both empty, with positive overlap), so neither
/// disjoint faces nor an isolated small one-sided jamb alongside a paired patch
/// can clear the cap. Separate planes within `cap_band` (such as the outer face
/// of a sub-millimetre finish slab) lie strictly outside `flush_band` over the
/// footprint and are skipped rather than vetoing a paired floor.
fn between_solids(host: &Mesh, frame: &CutterFrame, cap: f64) -> bool {
    let band = local::flush_band(frame);
    let (lo, hi) = (frame.lo, frame.hi);
    if !band.is_finite() || band <= 0.0 || hi.x <= lo.x || hi.y <= lo.y {
        return false;
    }
    let (mut pos_polys, mut neg_polys) = (Vec::new(), Vec::new());
    for t in host.indices.chunks_exact(3) {
        let (Some(a), Some(b), Some(c)) =
            (mesh_point(host, t[0]), mesh_point(host, t[1]), mesh_point(host, t[2]))
        else {
            return false;
        };
        let n = (b - a).cross(&(c - a));
        let norm = n.norm();
        if !norm.is_finite() || norm <= NORMALIZE_EPSILON {
            continue;
        }
        if n.dot(&frame.depth()).abs() < CAP_PARALLEL_COS * norm {
            continue;
        }
        let zs = [a, b, c].map(|v| v.coords.dot(&frame.depth()));
        if zs.iter().any(|z| !z.is_finite()) {
            return false;
        }
        if zs.iter().all(|z| *z - cap > band) || zs.iter().all(|z| cap - *z > band) {
            continue;
        }
        let Some(part) = local::over_footprint(frame, [a, b, c]) else {
            return false;
        };
        if part.len() < 3 {
            continue;
        }
        // Distinguish separate planes using clipped depths, independent of
        // vertex order: strictly outside `band` on one side is another plane;
        // straddling `band` means the face does not lie flush on `cap`.
        if part.iter().all(|p| p[2] - cap > band) || part.iter().all(|p| cap - p[2] > band) {
            continue;
        }
        if part.iter().any(|p| (p[2] - cap).abs() > band) {
            return false;
        }
        let mut poly: Vec<[f64; 2]> = part.iter().map(|p| [p[0] - lo.x, p[1] - lo.y]).collect();
        let area = ring_signed_area(&poly);
        if !area.is_finite() || area.abs() <= NORMALIZE_EPSILON {
            continue;
        }
        if area > 0.0 {
            pos_polys.push(poly);
        } else {
            let (mut i, mut j) = (0, poly.len());
            while i + 1 < j {
                j -= 1;
                poly.swap(i, j);
                i += 1;
            }
            neg_polys.push(poly);
        }
    }
    if pos_polys.is_empty() || neg_polys.is_empty() {
        return false;
    }
    let pos_dilated: Vec<_> = pos_polys.iter().map(|p| dilate_ccw(p, band)).collect();
    let neg_dilated: Vec<_> = neg_polys.iter().map(|p| dilate_ccw(p, band)).collect();
    let (Some(unmatched_pos), Some(unmatched_neg), Some(inter)) = (
        overlay_paths(&pos_polys, &neg_dilated, OverlayRule::Difference),
        overlay_paths(&neg_polys, &pos_dilated, OverlayRule::Difference),
        overlay_paths(&pos_polys, &neg_polys, OverlayRule::Intersect),
    ) else {
        return false;
    };
    let inter_area = shapes_area(&inter);
    unmatched_pos.is_empty()
        && unmatched_neg.is_empty()
        && inter_area.is_finite()
        && inter_area > NORMALIZE_EPSILON
}

/// A paired source face already floors a flush recess, so preserve the
/// authored cap in the exact cutter instead of pulling it into the recess.
pub(super) fn retain_floor(mut caps: ExitCaps, host: &Mesh, frame: &CutterFrame) -> ExitCaps {
    if matches!(caps.min, Cap::Jamb) && between_solids(host, frame, frame.lo.z) {
        caps.min = Cap::Free;
    }
    if matches!(caps.max, Cap::Jamb) && between_solids(host, frame, frame.hi.z) {
        caps.max = Cap::Free;
    }
    let jambs = [matches!(caps.min, Cap::Jamb), matches!(caps.max, Cap::Jamb)];
    if jambs[0] || jambs[1] {
        let axes = [
            frame.frame.cross_a.into(),
            frame.frame.cross_b.into(),
            frame.frame.depth.into(),
        ];
        let paired = paired_exact_jambs(
            host,
            axes,
            frame.lo.coords.into(),
            frame.hi.coords.into(),
            jambs,
        );
        if paired[0] {
            caps.min = Cap::Free;
        }
        if paired[1] {
            caps.max = Cap::Free;
        }
    }
    caps
}
