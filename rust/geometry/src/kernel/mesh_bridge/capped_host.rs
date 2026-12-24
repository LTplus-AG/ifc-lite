// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings in a host whose surface is not closed (#14572).
//!
//! The kernel asks for each triangle, by one ray, whether it lies inside the
//! host. Where faces of the host are missing, that ray can leave through the gap,
//! and nothing splits an opening's face where the host ends. A face that is half
//! in the host is then kept or dropped as a whole.
//!
//! Here each flat gap gets a cap for the length of the cut. The caps are not part
//! of the result: it is open where the host was.

use super::solid_boolean::{cross3, dot3, is_thin, next_ring, open_edges, sub3, Pairs, WIDEST_GAP};
use super::{mesh_to_tris, orient_outward, promote_subtract_cutter_onto_host_faces, tris_to_mesh_without_plane_tags};
use crate::kernel::abutting::merge_abutting_components;
use crate::kernel::arrangement::{difference_capped, Tri};
use crate::kernel::budget;
use crate::Mesh;

/// `host` minus the openings `cutters`, as [`super::subtract_many`] takes them,
/// with the gaps in the host's surface capped. `None` when the host has no gap,
/// when one is not flat, and when the kernel gives no sure cut.
///
/// Caller-managed budget, as [`super::subtract_with_change`].
pub(crate) fn subtract_from_capped(host: &Mesh, cutters: &[&Mesh]) -> Option<Mesh> {
    let mut capped = mesh_to_tris(host);
    let owned = capped.len();
    capped.extend(caps(&capped)?);
    let capped = orient_outward(capped);
    let mut parts = Vec::with_capacity(cutters.len());
    for cutter in cutters {
        let mut part = mesh_to_tris(cutter);
        // Only the host's own faces: a cap is not a face to weld to.
        promote_subtract_cutter_onto_host_faces(&mut part, &capped[..owned]);
        parts.push(orient_outward(part));
    }
    if budget::tripped() {
        return None;
    }
    let parts = merge_abutting_components(parts);
    let refs: Vec<&[Tri]> = parts.iter().map(Vec::as_slice).collect();
    let (cut, changed) = difference_capped(&capped, owned, &refs)?;
    changed.then(|| tris_to_mesh_without_plane_tags(&cut))
}

/// The triangles that close every gap of `host`. `None` when there is no gap to
/// close or one is not flat.
fn caps(host: &[Tri]) -> Option<Vec<Tri>> {
    let mut open = open_edges(host);
    let mut pairs = Pairs::default();
    let mut caps = Vec::new();
    while let Some(ring) = next_ring(&mut open, &mut pairs).ok()? {
        // A seam that one side splits and the other does not.
        if is_thin(&ring) {
            continue;
        }
        let normal = flat_normal(&ring)?;
        // The ring runs the way the surface does, so the cap runs the other way.
        // A fan is right for a ring with a notch too: a ray that crosses two of
        // its triangles outside the ring counts none.
        for k in 1..ring.len() - 1 {
            let cap = [ring[0], ring[k + 1], ring[k]];
            if dot3(cross3(sub3(cap[1], cap[0]), sub3(cap[2], cap[0])), normal) != 0.0 {
                caps.push(cap);
            }
        }
    }
    (!caps.is_empty()).then_some(caps)
}

/// The normal of a ring whose corners lie in one plane, within [`WIDEST_GAP`].
fn flat_normal(ring: &[[f64; 3]]) -> Option<[f64; 3]> {
    let mut normal = [0.0; 3];
    for k in 1..ring.len() - 1 {
        let twice_area = cross3(sub3(ring[k], ring[0]), sub3(ring[k + 1], ring[0]));
        normal = std::array::from_fn(|i| normal[i] + twice_area[i]);
    }
    let most = WIDEST_GAP * WIDEST_GAP * dot3(normal, normal);
    let flat = most > 0.0
        && ring.iter().all(|&p| {
            let off = dot3(sub3(p, ring[0]), normal);
            off * off <= most
        });
    flat.then_some(normal)
}
