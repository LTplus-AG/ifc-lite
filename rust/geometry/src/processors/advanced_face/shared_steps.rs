// SPDX-License-Identifier: MPL-2.0
//! How finely the arc edges of a shell are stepped.
//!
//! A cylindrical or revolved face takes its points from its own edges, so that
//! it meets the faces beside it (#14983). An arc edge alone is stepped more
//! coarsely than such a face was before it followed its edges, and the face
//! would lose roundness. The arcs of a shell with such faces therefore take the
//! finer steps, for both sides of each edge. Every other shell keeps its steps.
use super::super::diagnostic_capture;
use super::bounded::is_bounded_surface;
use super::{overlap, FacePlan};
use crate::math::tol;
use crate::trial_counts::Trial;
use crate::{scale_segments, Point3, TessellationQuality};
use ifc_lite_core::{slot, EntityDecoder, IfcType};
use std::cell::Cell;

/// Turning angle of one segment of a round face at `Medium`: 10 degrees.
const ROUND_FACE_ANGLE: f64 = std::f64::consts::PI / 18.0;

/// An arc that turns no more keeps its two steps. More would cut the strips of a
/// wide, shallow bend into slivers. An angle read from points can miss its value
/// by a hair, and not by the same one on every platform: the limit has a margin.
const SHORT_ARC: f64 = tol::EDGE_SEGMENT_ANGLE / 2.0 + tol::ANGLE_EPS;

/// The widest gap that stays undivided, and the widest strip `conform` fits,
/// with the same margin.
pub(super) const SHORT_GAP: f64 = tol::EDGE_SEGMENT_ANGLE + tol::ANGLE_EPS;

#[derive(Clone, Copy, PartialEq)]
enum Steps {
    Edge,
    /// Finer steps are asked for; nothing has taken them yet.
    Finer,
    /// Finer steps are asked for, and at least one edge or rim took them, or a
    /// plane face had an opening cut.
    Used,
}

thread_local! {
    static STEPS: Cell<Steps> = const { Cell::new(Steps::Edge) };
}

/// Puts the steps back, also when sampling unwinds.
struct Restore(Steps);

impl Drop for Restore {
    fn drop(&mut self) {
        STEPS.set(self.0);
    }
}

/// Steps of a round face over `span` at `Medium`, before its limits. A face
/// rounded its own span up, and a half turn read from its points could come out a
/// hair above 18 steps. An exact multiple takes one step more, so that no face
/// has fewer than it had.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn round_base(span: f64) -> usize {
    ((span / ROUND_FACE_ANGLE + tol::ANGLE_EPS).floor() as usize).saturating_add(1)
}

/// Segments of an arc edge that turns by `delta`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn arc_segments(delta: f64, quality: TessellationQuality) -> usize {
    if STEPS.get() == Steps::Edge || delta <= SHORT_ARC || !delta.is_finite() {
        return scale_segments((delta / tol::EDGE_SEGMENT_ANGLE).ceil() as usize, 2, 32, quality);
    }
    STEPS.set(Steps::Used);
    // The floor of a cylindrical face and the ceiling of a revolved one.
    scale_segments(round_base(delta), 6, 48, quality)
}

/// Segments across `gap`, a stretch of a rim that has no edge points, or the
/// `whole` rim: a cylinder ends flat where its edge runs at a slope.
/// A gap of up to one edge step stays undivided: a straight edge may run there.
/// Along a `bare` rim there is none, and one step would flatten the face.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn gap_segments(gap: f64, whole: bool, bare: bool, quality: TessellationQuality) -> usize {
    if STEPS.get() == Steps::Edge || !gap.is_finite() {
        return scale_segments((gap / tol::EDGE_SEGMENT_ANGLE).ceil() as usize, 1, 32, quality);
    }
    if gap <= SHORT_GAP && !bare {
        return scale_segments(1, 1, 32, quality);
    }
    STEPS.set(Steps::Used);
    scale_segments(round_base(gap), if whole { 6 } else { 1 }, 48, quality)
}

/// Whether the edges that are read now take the finer steps.
pub(super) fn takes_finer() -> bool {
    STEPS.get() != Steps::Edge
}

/// Note that the shell differs from one with the steps of its edges.
pub(super) fn take_finer() {
    STEPS.set(Steps::Used);
}

/// Whether a face lies on a surface that can give a cylindrical or revolved
/// face. Reads only records that lowering the face reads as well.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::processors) fn is_on_round_surface(face_id: u32, decoder: &mut EntityDecoder) -> bool {
    if decoder.is_plain_face(face_id) {
        return false;
    }
    let (mut id, mut attribute) = (face_id, slot::IfcFaceSurface::FACE_SURFACE.index());
    // A curve-bounded surface may be bounded a second time, by a rectangle.
    for bounds in 0..3 {
        let surface = decoder.decode_by_id(id).ok().and_then(|owner| owner.get(attribute)?.as_entity_ref());
        let Some(surface) = surface.and_then(|id| decoder.decode_by_id(id).ok()) else {
            return false;
        };
        if !is_bounded_surface(&surface.ifc_type) {
            // A face on a bounded cylinder is meshed in its parameters.
            return surface.ifc_type == IfcType::IfcSurfaceOfRevolution
                || bounds == 0 && surface.ifc_type == IfcType::IfcCylindricalSurface;
        }
        (id, attribute) = (surface.id, slot::IfcCurveBoundedSurface::BASIS_SURFACE.index());
    }
    false
}

/// One face of a shell as the choice of steps sees it.
pub(in crate::processors) enum ShellFace<'a> {
    Planned(&'a mut FacePlan),
    /// A polygon that is meshed without a plan.
    Plain { outer: &'a [Point3<f64>], holes: &'a [Vec<Point3<f64>>] },
}

/// Lower the faces of one shell, and whether they took even steps.
///
/// The round faces of a `round` shell follow their edges, and its arcs take the
/// finer steps. If two of its plane faces cover the same place, it keeps the
/// steps of its edges and its round faces are stepped evenly instead.
/// Only the faces returned leave reports and counts.
pub(in crate::processors) fn lower_shell<F>(
    round: bool,
    quality: TessellationQuality,
    mut lower: impl FnMut() -> Vec<F>,
    seen: fn(&mut F) -> Option<ShellFace<'_>>,
) -> (Vec<F>, bool) {
    if !round {
        return (lower(), false);
    }
    let trial = Trial::start();
    let ((mut faces, used), reports) = diagnostic_capture::capture(|| {
        let _restore = Restore(STEPS.replace(Steps::Finer));
        let faces = lower();
        (faces, STEPS.get() == Steps::Used)
    });
    let shell: Vec<_> = faces.iter_mut().filter_map(seen).collect();
    // A face on a round surface may still have come out flat or been refused.
    let follows = shell.iter().any(|face| matches!(face, ShellFace::Planned(face) if face.geometry.is_round()));
    let even = follows && overlap::plane_faces_overlap(&shell);
    if used && (even || !follows) {
        trial.discard();
        faces = lower();
    } else {
        diagnostic_capture::restore(&reports);
        drop(trial);
    }
    if even {
        for face in faces.iter_mut().filter_map(seen) {
            if let ShellFace::Planned(face) = face {
                face.geometry.step_evenly(quality);
            }
        }
    }
    (faces, even)
}

#[cfg(test)]
#[path = "shared_steps_tests.rs"]
mod tests;
