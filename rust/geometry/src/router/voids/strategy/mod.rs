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
//! Ahead of them all, `Execution::apply_void_context` takes out the sealed
//! cavities (`prism_cut::sealed`), which no stage needs to cut.
//!
//! Adding a strategy is one variant or one call in the place that owns the
//! order (`HOST_STAGES`, `cut_in_frame`, `ExactTail::run` or `post::finish`)
//! plus one file. Inserting it anywhere changes some host's geometry, so it
//! comes with a stage-order guard in `stage_order_tests.rs` and re-pinned
//! determinism manifests if any output moves.

use super::prism_cut::sealed;
use super::{flat_contact, world_host_bounds, VoidContext};
use crate::program::openings::execute::Execution;
use crate::Mesh;

mod bool2d;
mod exact;
mod inner;
mod param_rect;
mod partition;
mod prism;
mod rect_fast;
mod wall_local_frame;

/// A whole-host strategy, tried on the host as it reached
/// [`Execution::apply_void_context`], before any frame change.
#[derive(Clone, Copy)]
pub(super) enum HostStage {
    Partition,
    ParamRect,
    Bool2d,
    Prism,
}

/// The order of stage A. Partition may forward one body to the remaining
/// strategies. The first completed cut ends stage A.
/// Reordering this list changes which cut a host gets, and so its geometry
/// and diagnostics: it is a determinism-contract change, not a refactor
/// (`docs/architecture/mesh-determinism.md`).
pub(super) const HOST_STAGES: [HostStage; 4] = [
    HostStage::Partition,
    HostStage::ParamRect,
    HostStage::Bool2d,
    HostStage::Prism,
];

/// A completed cut, or one shell to pass to the remaining stages of this cut.
enum Cut {
    Whole { mesh: Mesh, residual: Option<VoidContext> },
    OneBody { mesh: Mesh, sibling: partition::PreservedBody },
}

impl Execution {
    /// Apply the classified openings before changing the host's coordinate
    /// frame. Sealed cavities are taken out first and added to the finished
    /// cut, so the stages only see openings that reach a host face.
    pub(crate) fn apply_void_context(&self, mesh: Mesh, ctx: &VoidContext, element_id: u32) -> Mesh {
        let Some(sealed::Split { cavities, rest, closed_host }) = sealed::split(&mesh, ctx, self.tessellation_quality) else {
            return self.run_stages(mesh, ctx, element_id);
        };
        let (before, bounds) = (mesh.triangle_count(), world_host_bounds(&mesh));
        let mesh = closed_host.unwrap_or(mesh);
        let cuts_host = !rest.merged_openings.is_empty();
        let cut = if cuts_host { self.run_stages(mesh, &rest, element_id) } else { mesh };
        if cut.is_empty() {
            return cut;
        }
        let (mut cut, reached) = cavities.rejoin(cut, cuts_host);
        if let Some(reached) = reached {
            cut = self.run_stages(cut, &reached, element_id);
        }
        self.record_host_cut_effect(element_id, before, cut.triangle_count(), ctx.rect_opening_count(), bounds);
        cut
    }

    fn run_stages(&self, mut mesh: Mesh, ctx: &VoidContext, element_id: u32) -> Mesh {
        let mut preserved = None;
        let settled = std::cell::OnceCell::new();
        let mut ctx = ctx;
        let result = 'cut: {
            for stage in HOST_STAGES {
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
                        Some(rest) => self.run_stages(mesh, &rest, element_id),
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
}

impl HostStage {
    fn try_cut(self, execution: &Execution, host: &Mesh, ctx: &VoidContext, element_id: u32) -> Option<Cut> {
        match self {
            Self::Partition => partition::try_cut(execution, host, ctx, element_id),
            Self::ParamRect => param_rect::try_cut(execution, host, ctx),
            Self::Bool2d => bool2d::try_cut(execution, host, ctx, element_id),
            Self::Prism => prism::try_cut(execution, host, ctx, element_id),
        }
    }
}
