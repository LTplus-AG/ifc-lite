// SPDX-License-Identifier: MPL-2.0
//! How finely the arc edges of a shell are stepped.
//!
//! A cylindrical or revolved face takes its points from its own edges, so that
//! it meets the faces beside it (#14983). An arc edge alone is stepped more
//! coarsely than such a face was before it followed its edges, and the face
//! would lose roundness. The arcs of a shell with such faces therefore take the
//! finer steps, for both sides of each edge. Every other shell keeps its steps.
use super::super::diagnostic_capture;
use super::{overlap, FacePlan};
use crate::math::tol;
use crate::{scale_segments, TessellationQuality};
use std::cell::Cell;

/// Turning angle of one segment of a round face at `Medium`: 10 degrees.
const ROUND_FACE_ANGLE: f64 = std::f64::consts::PI / 18.0;

/// An arc that turns no more keeps its two steps. More would cut the strips of a
/// wide, shallow bend into slivers.
const SHORT_ARC: f64 = tol::EDGE_SEGMENT_ANGLE / 2.0;

#[derive(Clone, Copy, PartialEq)]
enum Steps {
    Edge,
    /// Finer steps are asked for; nothing has taken them yet.
    Finer,
    /// Finer steps are asked for, and at least one edge or rim took them.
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
    (span / ROUND_FACE_ANGLE + tol::ANGLE_EPS).floor() as usize + 1
}

/// Segments of an arc edge that turns by `delta`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn arc_segments(delta: f64, quality: TessellationQuality) -> usize {
    if STEPS.get() == Steps::Edge || delta <= SHORT_ARC {
        return scale_segments((delta / tol::EDGE_SEGMENT_ANGLE).ceil() as usize, 2, 32, quality);
    }
    STEPS.set(Steps::Used);
    // The floor of a cylindrical face and the ceiling of a revolved one.
    scale_segments(round_base(delta), 6, 48, quality)
}

/// Segments across `gap`, a stretch of a rim that has no edge points, or the
/// `whole` rim: a cylinder ends flat where its edge runs at a slope.
/// A gap of up to one edge step stays undivided, as `conform` expects it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn gap_segments(gap: f64, whole: bool, quality: TessellationQuality) -> usize {
    if STEPS.get() == Steps::Edge || gap <= tol::EDGE_SEGMENT_ANGLE {
        return scale_segments((gap / tol::EDGE_SEGMENT_ANGLE).ceil() as usize, 1, 32, quality);
    }
    if whole {
        return arc_segments(gap, quality);
    }
    STEPS.set(Steps::Used);
    scale_segments(round_base(gap), 1, 48, quality)
}

/// Lower the faces of one shell, with finer arcs if its round faces follow
/// their edges. Only the reports of the faces returned are kept.
pub(in crate::processors) fn lower_shell<F>(
    mut lower: impl FnMut() -> Vec<F>,
    plan: fn(&mut F) -> Option<&mut FacePlan>,
) -> Vec<F> {
    let ((mut faces, used), reports) = diagnostic_capture::capture(|| {
        let _restore = Restore(STEPS.replace(Steps::Finer));
        let faces = lower();
        (faces, STEPS.get() == Steps::Used)
    });
    if used {
        let shell: Vec<_> = faces.iter_mut().filter_map(plan).collect();
        if !overlap::follows_edges(&shell) {
            return lower();
        }
    }
    diagnostic_capture::restore(&reports);
    faces
}

#[cfg(test)]
#[path = "shared_steps_tests.rs"]
mod tests;
