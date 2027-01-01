// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whole flush faces or single corners: the less torn cut counts (#14475).
//!
//! Moving a flush face onto the host as a whole closes most cuts that moving its
//! corners one by one leaves torn, but not every one. No rule on the operands
//! tells which, so a cut that is still torn is compared with the other one.

use super::{
    difference_all_lenient_with_conformity, mesh_to_tris, orient_outward,
    promote_cutter_verts_onto_host_faces, tris_to_mesh_without_plane_tags, Tri,
};
use crate::kernel::budget;
use crate::mesh::Mesh;
use crate::mesh_check::unpaired_edges;

/// The cut, whether it changed the host, and whether the arrangement conformed.
type Cut = (Mesh, bool, bool);

/// `cut` of `host` by `welded`, or the cut by `cutter` with only its corners moved
/// if that leaves no more unpaired edges. `cut` stands where it is closed, where
/// no whole face moved, and where the element has no work left for a second cut
/// ([`budget::second_try`]).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn less_torn(host: &[Tri], cutter: &Mesh, welded: &[Tri], cut: Cut) -> Cut {
    let torn = unpaired_edges(&cut.0);
    if torn == 0 || budget::tripped() { return cut; }
    let mut corners = mesh_to_tris(cutter);
    budget::second_try(host.len().saturating_mul(corners.len()), || {
        promote_cutter_verts_onto_host_faces(&mut corners, host);
        let corners = orient_outward(corners);
        if budget::tripped() || corners == welded { return None; }
        let (tris, changed, conforming) = difference_all_lenient_with_conformity(host, &[&corners]);
        let second = tris_to_mesh_without_plane_tags(&tris);
        (!budget::tripped() && unpaired_edges(&second) <= torn).then_some((second, changed, conforming))
    })
    .unwrap_or(cut)
}
