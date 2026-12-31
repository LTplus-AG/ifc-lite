// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Idle openings (stage A, after Bool2d): a host whose openings have nothing
//! left to remove is finished as it is (#964, #14136).

use super::super::prism_cut::idle::all_idle;
use super::super::prism_cut::tjunction_close::close_dropped_slivers;
use super::{world_host_bounds, Cut, VoidContext};
use crate::program::openings::execute::Execution;
use crate::Mesh;

#[cfg_attr(target_arch = "wasm32", cold)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn try_cut(execution: &Execution, host: &Mesh, ctx: &VoidContext, element_id: u32) -> Option<Cut> {
    if !all_idle(host, ctx) {
        return None;
    }
    // A cut would have closed the seams a host comes with.
    let mut mesh = close_dropped_slivers(host).unwrap_or_else(|| host.clone());
    execution.record_host_cut_effect(
        element_id, host.triangle_count(), mesh.triangle_count(), 0, world_host_bounds(host),
    );
    // As after any cut: a host with openings is not shared.
    mesh.instance_meta = None;
    mesh.plane_tags = None;
    Some(Cut::Whole { mesh, residual: None })
}
