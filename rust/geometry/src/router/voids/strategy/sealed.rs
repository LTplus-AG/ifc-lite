// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sealed cavities (stage A, after Bool2d): take the openings that lie wholly
//! inside the host out of the cut, and add them to its result (#14136).

use super::super::prism_cut::sealed::{split, Split};
use super::{Cut, HostStage, VoidContext};
use crate::kernel::budget;
use crate::program::openings::execute::Execution;
use crate::{telemetry_transaction, Mesh};

/// Tried after ParamRect and Bool2d: a plan captured for all the openings
/// describes nothing else, so a host they accept is cut as planned, and the
/// openings left here never lose one. They go on to the stages that remain.
///
/// All or nothing. The cut runs on a provisional execution, and when its result
/// is not certain to hold the cavities the host goes on with every opening,
/// its diagnostics and work counters as if this had not been tried.
#[cfg_attr(target_arch = "wasm32", cold)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn try_cut(execution: &Execution, host: &Mesh, ctx: &VoidContext, element_id: u32) -> Option<Cut> {
    let Split { cavities, rest, closed_host } = split(host, ctx, execution.tessellation_quality)?;
    let host_is_cut = !rest.is_noop();
    let counters = budget::snapshot_counters();
    let provisional = Execution::new(execution.tessellation_quality);
    let (mesh, telemetry) = telemetry_transaction::capture(|| {
        let mut mesh = closed_host.unwrap_or_else(|| host.clone());
        if host_is_cut {
            mesh = provisional.run_stages(&[HostStage::Prism], mesh, &rest, element_id);
        }
        cavities.rejoin(mesh, host_is_cut)
    });
    let Some(mesh) = mesh else {
        budget::restore_counters(counters);
        return None;
    };
    execution.accept(provisional);
    telemetry.commit();
    execution.record_host_cut_effect(
        element_id,
        host.triangle_count(),
        mesh.triangle_count(),
        ctx.rect_opening_count(),
        super::world_host_bounds(host),
    );
    Some(Cut::Whole { mesh, residual: None })
}
