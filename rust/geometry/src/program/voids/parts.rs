// SPDX-License-Identifier: MPL-2.0
//! Host part queue, per-component hygiene/placement, and cut-rejoin helpers
//! for [`super::VoidControl`] (#14427).

use nalgebra::Point3;

use super::reach::{partition_placed, partition_raw, Partition};
use crate::program::openings::execute::{execute, execute_with_untouched, NumericalOutcome};
use crate::program::openings::protocol;
use crate::program::product::{ProductOutput, Sink};
use crate::router::frame_parts::{frames_mergeable, position_extent, union_bounds};
use crate::router::processing::SourceHygiene;
use crate::router::transforms::cut_frame::CutFrame;
use crate::router::transforms::{ObjectPlacement, LARGE_MAPPED_ORIGIN_M};
use crate::router::voids::hygiene::clean_void_output;
use crate::router::voids::VoidContext;
use crate::{GeometryRouter, Mesh, Result, styled_parts::CutQueue};

/// The cut host geometry: merged frame parts are cut in place; voided
/// sub-meshes are collected anew, keeping only non-empty ones.
pub(super) enum Parts {
    Merged {
        parts: Vec<Mesh>,
        next: usize,
        placement: Option<ObjectPlacement>,
        rebased: Option<Mesh>,
    },
    Styled {
        queue: CutQueue,
        placement: Option<ObjectPlacement>,
    },
}

/// Output of executing one host part in `VoidControl`.
pub(super) struct PartOutcome {
    pub(super) outer_bounds: Option<((f32, f32, f32), (f32, f32, f32))>,
    pub(super) outcome: NumericalOutcome,
    pub(super) untouched: Option<Mesh>,
    pub(super) was_cut: bool,
}

impl Parts {
    pub(super) fn from_hosts(hosts: ProductOutput) -> Result<Self> {
        Ok(match hosts {
            ProductOutput::Retained(..) => return Err(protocol("retained opening requires J2")),
            ProductOutput::Parts(parts) => Self::Merged { parts, next: 0, placement: None, rebased: None },
            // INHERIT the discriminator rather than assuming rep-item ids: a
            // layered producer must never relabel material ids as items (#3199).
            ProductOutput::Styled(sub_meshes) => Self::Styled { queue: CutQueue::new(sub_meshes), placement: None },
            ProductOutput::Unfinished(raw) => match raw.sink {
                Sink::Merged(merged) => {
                    let (primary, far, (mut rb, rb_bounds)) = merged.into_raw();
                    let mut parts = vec![primary];
                    for (mut part, bounds) in far.into_parts() {
                        part.local_bounds = bounds;
                        parts.push(part);
                    }
                    let rebased = (!rb.positions.is_empty()).then(|| {
                        rb.local_bounds = rb_bounds;
                        rb
                    });
                    Self::Merged { parts, next: 0, placement: Some(raw.placement), rebased }
                }
                Sink::Styled(sub_meshes) => {
                    Self::Styled { queue: CutQueue::new(sub_meshes), placement: Some(raw.placement) }
                }
                Sink::Retained(..) => return Err(protocol("retained opening requires J2")),
            },
        })
    }

    /// The next part to cut, and its geometry id.
    pub(super) fn take_part(&mut self) -> Option<(u32, Mesh)> {
        match self {
            Self::Merged { parts, next, rebased, .. } => {
                if let Some(part) = parts.get_mut(*next) {
                    return Some((0, std::mem::take(part)));
                }
                if let Some(rb) = rebased.take() {
                    parts.push(Mesh::new());
                    return Some((0, rb));
                }
                None
            }
            Self::Styled { queue, .. } => queue.take(),
        }
    }

    /// Keep a finished part.
    pub(super) fn keep_cut(&mut self, id: u32, mesh: Mesh) {
        match self {
            Self::Merged { parts, next, .. } => {
                if let Some(slot) = parts.get_mut(*next) {
                    *slot = mesh;
                }
                *next += 1;
            }
            Self::Styled { queue, .. } => queue.keep(id, mesh),
        }
    }

    pub(super) fn into_output(self) -> ProductOutput {
        match self {
            Self::Merged { parts, .. } => ProductOutput::Parts(parts),
            Self::Styled { queue, .. } => ProductOutput::Styled(queue.into_done()),
        }
    }

    /// Partition, apply per-component source hygiene and placement (when raw),
    /// and cut only the reached components of `mesh`.
    pub(super) fn execute_part(
        &mut self,
        mesh: Mesh,
        frame: &CutFrame,
        context: &VoidContext,
        host_id: u32,
        router: &GeometryRouter,
    ) -> PartOutcome {
        let (placement, rebased) = match self {
            Self::Merged { placement, rebased, .. } => (placement.as_ref(), Some(rebased)),
            Self::Styled { placement, .. } => (placement.as_ref(), None),
        };
        let (mut reached, mut untouched) = match placement {
            Some(p) => prepare_raw(mesh, p, context, router),
            None => partition_placed_pair(mesh, context),
        };

        // Fold any RTC-rebased item into the matching frame part, mirroring
        // `GeometryRouter::place_frame_parts`.
        if let (Some(slot), Some(p)) = (rebased, placement) {
            let part_origin = reached.as_ref().or(untouched.as_ref()).map(|m| m.origin);
            let rb_origin = slot.as_ref().map(|raw_rb| placed_origin_estimate(raw_rb, p, router));
            if let (Some(target_origin), Some(rb_origin)) = (part_origin, rb_origin) {
                if frames_mergeable(target_origin, rb_origin) {
                    if let Some(raw_rb) = slot.take() {
                        let (rb_reached, rb_untouched) = prepare_raw(raw_rb, p, context, router);
                        merge_opt(&mut reached, rb_reached);
                        merge_opt(&mut untouched, rb_untouched);
                    }
                }
            }
        }

        match (reached, untouched) {
            (Some(r), None) => {
                let outer_bounds = frame.outer_bounds(&r);
                let outcome = execute(r, context, host_id, router.tessellation_quality());
                PartOutcome { outer_bounds, outcome, untouched: None, was_cut: true }
            }
            (Some(r), Some(u)) => {
                let outer_bounds = frame.outer_bounds(&r);
                let outcome = execute_with_untouched(r, context, host_id, router.tessellation_quality());
                PartOutcome { outer_bounds, outcome, untouched: Some(u), was_cut: true }
            }
            (None, Some(u)) => {
                let outer_bounds = frame.outer_bounds(&u);
                let outcome = NumericalOutcome::untouched(u, context, host_id);
                PartOutcome { outer_bounds, outcome, untouched: None, was_cut: false }
            }
            (None, None) => PartOutcome {
                outer_bounds: None,
                outcome: NumericalOutcome::untouched(Mesh::new(), context, host_id),
                untouched: None,
                was_cut: false,
            },
        }
    }
}

/// Clean opening-seam slivers on the cut portion and rejoin any untouched
/// portion without passing untouched geometry through void cleanup (#14427).
pub(super) fn clean_and_rejoin(mut cut: Mesh, untouched: Option<Mesh>, styled: bool) -> Mesh {
    clean_void_output(&mut cut);
    if let Some(untouched) = untouched {
        cut = rejoin(cut, untouched);
    }
    if !styled {
        cut.instance_meta = None;
    }
    cut
}

/// Rejoin the cleaned cut portion with the untouched portion of a split part.
fn rejoin(mut cut: Mesh, mut untouched: Mesh) -> Mesh {
    if cut.is_empty() {
        return untouched;
    }
    if untouched.is_empty() {
        return cut;
    }
    let cut_has_normals = cut.normals.len() == cut.positions.len();
    let untouched_has_normals = untouched.normals.len() == untouched.positions.len();
    if cut_has_normals && !untouched_has_normals {
        crate::csg::normals::calculate_normals(&mut untouched);
    } else if !cut_has_normals && untouched_has_normals {
        crate::csg::normals::calculate_normals(&mut cut);
    }
    cut.merge(&untouched);
    cut.plane_tags = None;
    if let Some(bounds) = untouched.local_bounds {
        union_bounds(&mut cut.local_bounds, bounds);
    }
    cut
}

fn prepare_raw(
    mesh: Mesh,
    placement: &ObjectPlacement,
    context: &VoidContext,
    router: &GeometryRouter,
) -> (Option<Mesh>, Option<Mesh>) {
    let frame = router.world_frame();
    match partition_raw(mesh, placement, frame, context) {
        Partition::AllReached(mut m) => {
            SourceHygiene::BooleanOperand.for_router(router).apply(&mut m);
            router.place_mesh(&mut m, placement);
            (Some(m), None)
        }
        Partition::AllUntouched(mut m) => {
            SourceHygiene::Watertight.for_router(router).apply(&mut m);
            router.place_mesh(&mut m, placement);
            (None, Some(m))
        }
        Partition::Split { mut reached, mut untouched } => {
            SourceHygiene::BooleanOperand.for_router(router).apply(&mut reached);
            router.place_mesh(&mut reached, placement);
            SourceHygiene::Watertight.for_router(router).apply(&mut untouched);
            router.place_mesh(&mut untouched, placement);
            (Some(reached), Some(untouched))
        }
    }
}

fn partition_placed_pair(mesh: Mesh, context: &VoidContext) -> (Option<Mesh>, Option<Mesh>) {
    match partition_placed(mesh, context) {
        Partition::AllReached(m) => (Some(m), None),
        Partition::AllUntouched(m) => (None, Some(m)),
        Partition::Split { reached, untouched } => (Some(reached), Some(untouched)),
    }
}

fn merge_opt(target: &mut Option<Mesh>, incoming: Option<Mesh>) {
    match (target.as_mut(), incoming) {
        (Some(dst), Some(src)) => *dst = rejoin(std::mem::take(dst), src),
        (None, Some(src)) => *target = Some(src),
        (_, None) => {}
    }
}

fn placed_origin_estimate(raw: &Mesh, placement: &ObjectPlacement, router: &GeometryRouter) -> [f64; 3] {
    let Some(extent) = position_extent(&raw.positions) else {
        return [0.0; 3];
    };
    let mid = Point3::new(
        raw.origin[0] + (extent[0] as f64 + extent[3] as f64) * 0.5,
        raw.origin[1] + (extent[1] as f64 + extent[4] as f64) * 0.5,
        raw.origin[2] + (extent[2] as f64 + extent[5] as f64) * 0.5,
    );
    let t = placement.transform.transform_point(&mid);
    let frame = router.world_frame();
    let rtc = frame.pending_rtc_offset(raw);
    let centre = [t.x - rtc.0, t.y - rtc.1, t.z - rtc.2];
    let framed = router.local_frame_enabled()
        || frame.mapped_origin_needs_local_frame(raw, &placement.transform)
        || centre.iter().any(|v| v.abs() >= LARGE_MAPPED_ORIGIN_M);
    if framed { centre } else { [0.0; 3] }
}
