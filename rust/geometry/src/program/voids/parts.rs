// SPDX-License-Identifier: MPL-2.0
//! Host part queue, per-component hygiene/placement, and cut-rejoin helpers
//! for [`super::VoidControl`] (#14427).

use super::reach::{
    partition_placed, partition_raw, placed_cut_frame_bounds, raw_cut_frame_bounds, union_aabb,
    Partition,
};
use crate::program::openings::execute::{execute, execute_with_untouched, NumericalOutcome};
use crate::program::openings::protocol;
use crate::program::product::{ProductOutput, Sink};
use crate::router::frame_parts::{frames_mergeable, union_bounds};
use crate::router::processing::SourceHygiene;
use crate::router::transforms::cut_frame::CutFrame;
use crate::router::transforms::ObjectPlacement;
use crate::router::voids::hygiene::clean_void_output;
use crate::router::voids::VoidContext;
use crate::{GeometryRouter, Mesh, Result, styled_parts::CutQueue};

pub(super) enum RebasedSlot {
    Raw(Mesh),
    Placed { reached: Option<Mesh>, untouched: Option<Mesh> },
}

/// The cut host geometry: merged frame parts are cut in place; voided
/// sub-meshes are collected anew, keeping only non-empty ones.
pub(super) enum Parts {
    Merged {
        parts: Vec<Mesh>,
        next: usize,
        placement: Option<ObjectPlacement>,
        rebased: Option<RebasedSlot>,
        pending_placed: Option<(Option<Mesh>, Option<Mesh>)>,
        host_bounds: Option<Option<([f64; 3], [f64; 3])>>,
        single_part_host: bool,
    },
    Styled {
        queue: CutQueue,
        placement: Option<ObjectPlacement>,
        host_bounds: Option<Option<([f64; 3], [f64; 3])>>,
        single_part_host: bool,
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
            ProductOutput::Parts(parts) => {
                let single_part_host = parts.iter().filter(|m| !m.indices.is_empty()).count() <= 1;
                Self::Merged {
                    parts,
                    next: 0,
                    placement: None,
                    rebased: None,
                    pending_placed: None,
                    host_bounds: None,
                    single_part_host,
                }
            }
            // INHERIT the discriminator rather than assuming rep-item ids: a
            // layered producer must never relabel material ids as items (#3199).
            ProductOutput::Styled(sub_meshes) => {
                let single_part_host =
                    sub_meshes.parts.iter().filter(|p| !p.sub.mesh.indices.is_empty()).count() <= 1;
                Self::Styled {
                    queue: CutQueue::new(sub_meshes),
                    placement: None,
                    host_bounds: None,
                    single_part_host,
                }
            }
            ProductOutput::Unfinished(raw) => match raw.sink {
                Sink::Merged(merged) => {
                    let accounted = crate::resource::is_active();
                    if accounted {
                        crate::resource::check_current()?;
                    }
                    let (primary, far, (mut rb, rb_bounds)) = merged.into_raw();
                    let mut parts = Vec::new();
                    if accounted {
                        crate::resource::reserve_headers(&mut parts, 1)?.retain();
                    }
                    parts.push(primary);
                    for (mut part, bounds) in far.into_parts() {
                        part.local_bounds = bounds;
                        if accounted {
                            crate::resource::reserve_headers(&mut parts, 1)?.retain();
                        }
                        parts.push(part);
                    }
                    let rebased = (!rb.positions.is_empty()).then(|| {
                        rb.local_bounds = rb_bounds;
                        RebasedSlot::Raw(rb)
                    });
                    let non_empty = parts.iter().filter(|m| !m.indices.is_empty()).count()
                        + usize::from(matches!(&rebased, Some(RebasedSlot::Raw(m)) if !m.indices.is_empty()));
                    Self::Merged {
                        parts,
                        next: 0,
                        placement: Some(raw.placement),
                        rebased,
                        pending_placed: None,
                        host_bounds: None,
                        single_part_host: non_empty <= 1,
                    }
                }
                Sink::Styled(sub_meshes) => {
                    let single_part_host =
                        sub_meshes.parts.iter().filter(|p| !p.sub.mesh.indices.is_empty()).count() <= 1;
                    Self::Styled {
                        queue: CutQueue::new(sub_meshes),
                        placement: Some(raw.placement),
                        host_bounds: None,
                        single_part_host,
                    }
                }
                Sink::Retained(..) => return Err(protocol("retained opening requires J2")),
            },
        })
    }

    /// The next part to cut, and its geometry id.
    pub(super) fn take_part(&mut self) -> Result<Option<(u32, Mesh)>> {
        match self {
            Self::Merged { parts, next, rebased, pending_placed, .. } => {
                if let Some(part) = parts.get_mut(*next) {
                    return Ok(Some((0, std::mem::take(part))));
                }
                match rebased.take() {
                    Some(RebasedSlot::Raw(rb)) => {
                        if crate::resource::is_active() {
                            crate::resource::reserve_headers(parts, 1)?.retain();
                        }
                        parts.push(Mesh::new());
                        Ok(Some((0, rb)))
                    }
                    Some(RebasedSlot::Placed { reached, untouched }) => {
                        if crate::resource::is_active() {
                            crate::resource::reserve_headers(parts, 1)?.retain();
                        }
                        *pending_placed = Some((reached, untouched));
                        parts.push(Mesh::new());
                        Ok(Some((0, Mesh::new())))
                    }
                    None => Ok(None),
                }
            }
            Self::Styled { queue, .. } => Ok(queue.take()),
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
    ) -> Result<PartOutcome> {
        let whole_bounds = self.ensure_host_bounds(&mesh, router);
        let (placement, rebased, pending_placed, single_part_host) = match self {
            Self::Merged { placement, rebased, pending_placed, single_part_host, .. } => {
                (placement.as_ref(), Some(rebased), pending_placed.take(), *single_part_host)
            }
            Self::Styled { placement, single_part_host, .. } => (placement.as_ref(), None, None, *single_part_host),
        };
        let (mut reached, mut untouched) = match pending_placed {
            Some(pair) => pair,
            None => match placement {
                Some(p) => prepare_raw(mesh, p, context, whole_bounds, single_part_host, router),
                None => partition_placed_pair(mesh, context, whole_bounds, single_part_host),
            },
        };

        // Fold any RTC-rebased item into the first frame part whose placed
        // origin matches, under the router's resource accounting
        // (`GeometryRouter::place_frame_parts`).
        if let (Some(slot), Some(p)) = (rebased, placement) {
            if let Some(target_origin) = reached.as_ref().or(untouched.as_ref()).map(|m| m.origin) {
                if matches!(slot, Some(RebasedSlot::Raw(_))) {
                    if let Some(RebasedSlot::Raw(raw_rb)) = slot.take() {
                        let (rb_r, rb_u) =
                            prepare_raw(raw_rb, p, context, whole_bounds, single_part_host, router);
                        *slot = Some(RebasedSlot::Placed { reached: rb_r, untouched: rb_u });
                    }
                }
                if slot.is_some() && crate::resource::is_active() {
                    crate::resource::charge(crate::resource::Cost { work: 1, ..Default::default() })?;
                }
                let matches = match slot {
                    Some(RebasedSlot::Placed { reached: r, untouched: u }) => r
                        .as_ref()
                        .or(u.as_ref())
                        .is_some_and(|m| frames_mergeable(target_origin, m.origin)),
                    _ => false,
                };
                if matches {
                    if let Some(RebasedSlot::Placed { reached: rb_r, untouched: rb_u }) = slot.take() {
                        merge_opt(&mut reached, rb_r)?;
                        merge_opt(&mut untouched, rb_u)?;
                    }
                }
            }
        }

        Ok(match (reached, untouched) {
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
        })
    }

    /// Compute and cache the whole host's cut-frame AABB across `current` and
    /// all remaining parts/sub-meshes on the first `execute_part` call.
    fn ensure_host_bounds(&mut self, current: &Mesh, router: &GeometryRouter) -> Option<([f64; 3], [f64; 3])> {
        let cached = match self {
            Self::Merged { host_bounds, .. } | Self::Styled { host_bounds, .. } => *host_bounds,
        };
        if let Some(bounds) = cached {
            return bounds;
        }
        let world_frame = router.world_frame();
        let mesh_bounds = |m: &Mesh, placement: Option<&ObjectPlacement>| match placement {
            Some(p) => raw_cut_frame_bounds(m, p, world_frame),
            None => placed_cut_frame_bounds(m),
        };
        let computed = match self {
            Self::Merged { parts, next, placement, rebased, .. } => {
                let p = placement.as_ref();
                let mut acc = mesh_bounds(current, p);
                for m in parts.iter().skip(*next + 1) {
                    acc = acc.and_then(|a| mesh_bounds(m, p).map(|b| union_aabb(a, b)));
                }
                if let Some(RebasedSlot::Raw(rb)) = rebased.as_ref() {
                    acc = acc.and_then(|a| mesh_bounds(rb, p).map(|b| union_aabb(a, b)));
                }
                acc
            }
            Self::Styled { queue, placement, .. } => {
                let p = placement.as_ref();
                let mut acc = mesh_bounds(current, p);
                for part in queue.remaining() {
                    acc = acc.and_then(|a| mesh_bounds(&part.sub.mesh, p).map(|b| union_aabb(a, b)));
                }
                acc
            }
        };
        match self {
            Self::Merged { host_bounds, .. } | Self::Styled { host_bounds, .. } => {
                *host_bounds = Some(computed);
            }
        }
        computed
    }
}

/// Clean opening-seam slivers on the cut portion and rejoin any untouched
/// portion without passing untouched geometry through void cleanup (#14427).
pub(super) fn clean_and_rejoin(mut cut: Mesh, untouched: Option<Mesh>, styled: bool) -> Result<Mesh> {
    clean_void_output(&mut cut);
    if let Some(untouched) = untouched {
        cut = rejoin(cut, untouched)?;
    }
    if !styled {
        cut.instance_meta = None;
    }
    Ok(cut)
}

/// Rejoin the cleaned cut portion with the untouched portion of a split part,
/// charging the active resource account identically to `place_frame_parts`.
fn rejoin(mut cut: Mesh, mut untouched: Mesh) -> Result<Mesh> {
    if cut.is_empty() {
        return Ok(untouched);
    }
    if untouched.is_empty() {
        return Ok(cut);
    }
    let cut_has_normals = cut.normals.len() == cut.positions.len();
    let untouched_has_normals = untouched.normals.len() == untouched.positions.len();
    if cut_has_normals && !untouched_has_normals {
        crate::calculate_normals(&mut untouched);
    } else if !cut_has_normals && untouched_has_normals {
        crate::calculate_normals(&mut cut);
    }
    if crate::resource::is_active() {
        crate::resource::mesh::merge_mesh(&mut cut, &untouched)?.retain();
    } else {
        cut.merge(&untouched);
    }
    cut.plane_tags = None;
    if let Some(bounds) = untouched.local_bounds {
        union_bounds(&mut cut.local_bounds, bounds);
    }
    Ok(cut)
}

fn prepare_raw(
    mesh: Mesh,
    placement: &ObjectPlacement,
    context: &VoidContext,
    host_bounds: Option<([f64; 3], [f64; 3])>,
    single_part_host: bool,
    router: &GeometryRouter,
) -> (Option<Mesh>, Option<Mesh>) {
    // Decide the placement frame and snapped local origin ONCE from the
    // unsplit host so both sides of a split share the exact same frame (#14427).
    let host_origin = router.resolve_mesh_local_origin(&mesh, placement);
    let frame = router.world_frame();
    match partition_raw(mesh, placement, frame, context, host_bounds, single_part_host) {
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
            router.place_mesh_with_origin(&mut reached, placement, host_origin);
            SourceHygiene::Watertight.for_router(router).apply(&mut untouched);
            router.place_mesh_with_origin(&mut untouched, placement, host_origin);
            (Some(reached), Some(untouched))
        }
    }
}

fn partition_placed_pair(
    mesh: Mesh,
    context: &VoidContext,
    host_bounds: Option<([f64; 3], [f64; 3])>,
    single_part_host: bool,
) -> (Option<Mesh>, Option<Mesh>) {
    match partition_placed(mesh, context, host_bounds, single_part_host) {
        Partition::AllReached(m) => (Some(m), None),
        Partition::AllUntouched(m) => (None, Some(m)),
        Partition::Split { reached, untouched } => (Some(reached), Some(untouched)),
    }
}

fn merge_opt(target: &mut Option<Mesh>, incoming: Option<Mesh>) -> Result<()> {
    match (target.as_mut(), incoming) {
        (Some(dst), Some(src)) => *dst = rejoin(std::mem::take(dst), src)?,
        (None, Some(src)) => *target = Some(src),
        (_, None) => {}
    }
    Ok(())
}
