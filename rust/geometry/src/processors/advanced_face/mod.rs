// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared advanced face processing logic.
//!
//! Handles `IfcAdvancedFace` and `IfcFaceSurface` with B-spline, planar, and
//! cylindrical surface types. Used by B-rep processors and structural
//! reference topology.

#[cfg(test)]
use crate::{Result, TessellationQuality};
#[cfg(test)]
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use std::sync::atomic::{AtomicU64, Ordering};

mod analytic_plan;
pub(super) mod bounded;
pub(super) mod bounds;
mod bspline;
mod bspline_budget;
mod bspline_invert;
mod bspline_parse;
mod bspline_plan;
mod bspline_rings;
mod bspline_span;
mod bspline_trim;
mod bspline_trim_mesh;
mod conics;
mod curve_breaks;
mod curve_refine;
mod curves;
pub(super) mod edge_loop;
mod extrusion;
mod parametric;
mod pcurve_bounds;
mod plan;
mod planar_slab;
mod polyline;
mod revolution;
mod surfaces;
mod swept_basis;
mod uv_refine;

pub(super) use bspline_parse::parse_rational_weights;
pub(super) use bspline_plan::{lower_bspline, BSplinePlan};
pub(super) use plan::{lower_bounded_item, lower_face, lower_planar_regions, FacePlan};

// Re-exported crate-wide: the router (a sibling top-level module, not a
// descendant of `processors`) drains this once per representation item to
// report a capped B-spline curve edge (#4901); see `bspline_budget.rs`.
pub(crate) use bspline_budget::take_curve_capped;
pub(crate) use bounds::take_face_refused;
pub(super) use bounds::note_face_refused;

/// A point on a swept surface (linear extrusion or revolution) at
/// parameters (0, 0), placed, from the same generator evaluation the
/// trimmed-surface mesher uses: the RTC probe for bounded swept surfaces.
pub(crate) fn swept_surface_probe(
    surface: &ifc_lite_core::DecodedEntity,
    decoder: &mut ifc_lite_core::EntityDecoder,
) -> Option<(f64, f64, f64)> {
    let point = swept_basis::SweptBasis::lower(surface, decoder).ok()?.point(0.0, 0.0).ok()?;
    Some((point.x, point.y, point.z))
}

/// A whole `IfcBSplineCurveWithKnots` / `IfcRationalBSplineCurveWithKnots`
/// sampled for an area profile's curve, both ends included (#14115): the
/// sampler the surface-of-revolution profile and composite edges use. A
/// profile missing a segment encloses a different area, so a curve the
/// sampler degrades (a capped degree or point count, reported through
/// `take_curve_capped`, too few points, unusable knots) or whose data does
/// not resolve refuses the profile rather than leaving a chord.
pub(crate) fn sample_bspline_profile_curve(
    curve: &ifc_lite_core::DecodedEntity,
    decoder: &mut ifc_lite_core::EntityDecoder,
    quality: crate::TessellationQuality,
) -> crate::Result<Vec<crate::Point3<f64>>> {
    match curves::sample_bspline_curve_polyline(curve, decoder, quality) {
        Ok(points) if points.len() >= 2 => Ok(points),
        Ok(_) => Err(crate::Error::geometry(format!("B-spline curve #{} could not be sampled", curve.id))),
        Err(curves::Refused) => Err(crate::Error::geometry(format!("B-spline curve #{} does not resolve", curve.id))),
    }
}

/// Restore reports captured by an owner between synchronous slices without
/// discarding reports already pending for the caller on this thread.
pub(crate) fn restore_reports(curve_capped: bool, face_types: &[ifc_lite_core::IfcType]) {
    if curve_capped {
        bspline_budget::note_curve_capped();
    }
    for ty in face_types {
        bounds::note_face_refused(ty);
    }
}

/// Bounded B-spline faces drawn untrimmed since the last
/// [`take_untrimmed_bspline_faces`]. A process-global relaxed counter, like
/// `cdt::take_cdt_recovery_fallbacks`: a stale read under concurrency
/// mis-reports a count, never geometry.
static UNTRIMMED_BSPLINE_FACES: AtomicU64 = AtomicU64::new(0);

/// Read and reset the count of bounded B-spline faces tessellated over their
/// whole surface because their bounds could not be applied (a loop off the
/// surface, on two sheets, wound round it alone, a failed triangulation, a
/// spent work budget). Counted in every build, with or without diagnostics.
/// Only tests read it for now; nothing surfaces it in a per-item report.
#[cfg(test)]
pub(crate) fn take_untrimmed_bspline_faces() -> u64 {
    UNTRIMMED_BSPLINE_FACES.swap(0, Ordering::Relaxed)
}

/// A known approximation, recorded rather than silent (#7687, PROC-S20): a
/// B-spline face tessellated over the surface's whole knot domain, its
/// `Bounds` (outer trim and holes) not applied, so a trimmed NURBS patch
/// renders untrimmed and its holes closed. A curved face reaches this only
/// when its loops cannot be placed on its surface (`bspline_trim.rs`).
fn note_untrimmed_bspline_face(face_id: u32, bound_count: usize) {
    if bound_count == 0 {
        return;
    }
    UNTRIMMED_BSPLINE_FACES.fetch_add(1, Ordering::Relaxed);
    #[cfg(not(any(feature = "debug_geometry", feature = "observability")))]
    let _ = face_id;
    crate::diag::diag_debug!(
        { face_id = face_id, bounds = bound_count,
          "advanced_face: B-spline face bounds not applied, tessellating the untrimmed surface" }
        else {
            #[cfg(feature = "debug_geometry")]
            eprintln!(
                "[ifc-lite][advanced_face] B-spline face #{} untrimmed ({} bounds ignored)",
                face_id, bound_count
            );
        }
    );
}

/// Process a single `IfcAdvancedFace` or `IfcFaceSurface` by lowering it to a
/// [`FacePlan`] and evaluating that plan.
///
/// Returns (positions, indices) for the tessellated face. With
/// `rtc_file_units`, every surface handler removes the offset in f64 BEFORE
/// narrowing to f32, so a national-grid face keeps detail below one f32 ULP
/// (#5698). `None` is the historical unshifted output.
#[cfg(test)]
pub(super) fn process_advanced_face(
    face: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Result<(Vec<f32>, Vec<u32>)> {
    lower_face(face, decoder, quality, rtc_file_units)?.evaluate()
}
