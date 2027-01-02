// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The void-cut stages after classification, each statically dispatched:
//! the whole-host strategies of stage A (`HOST_STAGES`), the frame-local
//! driver (`inner.rs`, `Execution::cut_in_frame`) with stage B's
//! WallLocalFrame and RectFast, and the exact tail (`exact`).
//!
//! A strategy accepts the host (a [`Cut`]) or returns `None`, leaving
//! the host untouched for the next one. Each owns its flag gate and the
//! diagnostics it records on acceptance; nothing is recorded on a miss.
//!
//! Adding a strategy is one variant or one call in the place that owns the
//! order (`HOST_STAGES`, `cut_in_frame`, `ExactTail::run` or `post::finish`)
//! plus one file. Inserting it anywhere changes some host's geometry, so it
//! comes with a stage-order guard in `stage_order_tests.rs` and re-pinned
//! determinism manifests if any output moves.

use super::{flat_contact, world_host_bounds, VoidContext};
use crate::program::openings::execute::Execution;
use crate::Mesh;

mod bool2d;
mod exact;
mod idle;
mod inner;
pub(super) use inner::HostPose;
mod param_rect;
mod partition;
mod prism;
mod rect_fast;
mod sealed;
mod vertical_recess;
mod wall_local_frame;
pub(super) use wall_local_frame::openings_in_frame;

pub(super) use exact::prepare::triangle_intersects_inset_box;

/// A whole-host strategy, tried on the host as it reached
/// [`Execution::apply_void_context`], before any frame change.
#[derive(Clone, Copy)]
pub(super) enum HostStage {
    Partition,
    ParamRect,
    Bool2d,
    Idle,
    Sealed,
    Prism,
}

/// Only the original host can prove a recess from both authored layers.
/// Once the retry transaction starts, a partition, residual or bounds
/// retry must never be mistaken for that original pair (#14853).
pub(super) struct HostStages {
    original: fn(&Mesh, &VoidContext, crate::TessellationQuality) -> Option<Mesh>,
    pub(super) retryable: [HostStage; 6],
}

/// The order of stage A. Partition may forward one body to the remaining
/// strategies. The first completed cut ends stage A.
/// Reordering this list changes which cut a host gets, and so its geometry
/// and diagnostics: it is a determinism-contract change, not a refactor
/// (`docs/architecture/mesh-determinism.md`).
pub(super) const HOST_STAGES: HostStages = HostStages {
    original: vertical_recess::cut,
    retryable: [
        HostStage::Partition,
        HostStage::ParamRect,
        HostStage::Bool2d,
        HostStage::Idle,
        HostStage::Sealed,
        HostStage::Prism,
    ],
};

/// What a cut's residual openings still go through. They carry no plan, and a
/// host whose sealed cavities could not be taken out is not asked again.
const RESIDUAL_STAGES: [HostStage; 2] = [HostStage::Partition, HostStage::Prism];

/// A completed cut, or one shell to pass to the remaining stages of this cut.
enum Cut {
    Whole { mesh: Mesh, residual: Option<VoidContext> },
    OneBody { mesh: Mesh, sibling: partition::PreservedBody },
}

impl Execution {
    /// Try the authored section before capturing the first retryable cut.
    pub(crate) fn cut_original_host(&self, host: Mesh, ctx: &VoidContext, element_id: u32) -> Mesh {
        if let Some(mesh) = (HOST_STAGES.original)(&host, ctx, self.tessellation_quality) {
            self.record_host_cut_effect(
                element_id, host.triangle_count(), mesh.triangle_count(),
                ctx.rect_opening_count(), world_host_bounds(&host),
            );
            return mesh;
        }
        super::closed_cut::cut(self, host, ctx, element_id)
    }

    /// Apply the classified openings before changing the host's coordinate frame.
    pub(crate) fn apply_void_context(&self, mesh: Mesh, ctx: &VoidContext, element_id: u32) -> Mesh {
        self.run_stages(&HOST_STAGES.retryable, mesh, ctx, element_id)
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn run_stages(&self, stages: &[HostStage], mut mesh: Mesh, ctx: &VoidContext, element_id: u32) -> Mesh {
        let mut preserved = None;
        let settled = std::cell::OnceCell::new();
        let mut ctx = ctx;
        let result = 'cut: {
            for stage in stages {
                // Skip Sealed while Partition holds a sibling body: rejoin only
                // checks the active body, and merging a touching sibling back
                // afterwards creates non-manifold shared edges that make later
                // outward orientation flip the cavity (#14136).
                if matches!(stage, HostStage::Sealed) && preserved.is_some() {
                    continue;
                }
                // The stages before the prism read the authored boxes.
                if let HostStage::Prism = stage {
                    let authored = ctx;
                    ctx = settled
                        .get_or_init(|| flat_contact::as_bounds(&mesh, authored))
                        .as_ref()
                        .unwrap_or(authored);
                }
                match stage.try_cut(self, &mesh, ctx, element_id) {
                    Some(Cut::OneBody { mesh: active, sibling }) => {
                        mesh = active;
                        preserved = Some(sibling);
                    }
                    Some(Cut::Whole { mesh, residual }) => break 'cut match residual {
                        Some(rest) => self.run_stages(&RESIDUAL_STAGES, mesh, &rest, element_id),
                        None => mesh,
                    },
                    None => {}
                }
            }
            self.cut_in_host_frame(mesh, ctx, element_id)
        };
        match preserved {
            Some(sibling) => sibling.rejoin(result, self, ctx, element_id),
            None => result,
        }
    }

    /// Cut every opening of `ctx` in the prism stage without invoking any
    /// downstream stage or the exact kernel, or `None` when any opening is
    /// left for a later stage (including a guarded partial cut).
    pub(super) fn cut_all_as_prisms(
        &self,
        host: &Mesh,
        ctx: &VoidContext,
        element_id: u32,
    ) -> Option<Mesh> {
        let settled = flat_contact::as_bounds(host, ctx);
        let ctx = settled.as_ref().unwrap_or(ctx);
        prism::try_cut_prism_only(self, host, ctx, element_id)
    }
}

impl HostStage {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn try_cut(self, execution: &Execution, host: &Mesh, ctx: &VoidContext, element_id: u32) -> Option<Cut> {
        match self {
            Self::Partition => partition::try_cut(execution, host, ctx, element_id),
            Self::ParamRect => param_rect::try_cut(execution, host, ctx),
            Self::Bool2d => bool2d::try_cut(execution, host, ctx, element_id),
            Self::Idle => idle::try_cut(execution, host, ctx, element_id),
            Self::Sealed => sealed::try_cut(execution, host, ctx, element_id),
            Self::Prism => prism::try_cut(execution, host, ctx, element_id),
        }
    }
}
