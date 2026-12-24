// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded candidate selection for the 3D opening-union consumer (#3925).

use super::{mesh_is_closed_exact, UnionCand};
use super::super::admission::{accept_cut, cut_retains_triangles};
use super::super::sweep::mesh_to_keep;
use super::super::synthesis::BAND_FRACTION;
use crate::kernel::mesh_bridge::{mesh_to_tris, SNAP_GRID};
use crate::kernel::signed_volume::{signed_volume6_about, volume_reference};
use crate::mesh_check::surface_area;
use crate::{ClippingProcessor, GeometryRouter, Mesh};
use rustc_hash::FxHashSet;

/// Run a speculative cut and, unless it is kept, discard the failures it
/// recorded. The cluster then falls back to the sequential exact path, which
/// records its own; a refused attempt's failures reached `post::finish` as
/// phantoms and blocked the cut cache (#14048).
pub(super) fn rolled_back(clipper: &ClippingProcessor, attempt: impl FnOnce() -> bool) -> bool {
    let checkpoint = clipper.failure_count();
    let kept = attempt();
    if !kept {
        clipper.truncate_failures(checkpoint);
    }
    kept
}

pub(super) fn subtract(
    result: &mut Mesh,
    cands: &[UnionCand],
    members: &[usize],
    clipper: &ClippingProcessor,
) -> bool {
    rolled_back(clipper, || subtract_union(result, cands, members, clipper))
}

fn subtract_union(
    result: &mut Mesh,
    cands: &[UnionCand],
    members: &[usize],
    clipper: &ClippingProcessor,
) -> bool {
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| c.coaxial_union_attempts = c.coaxial_union_attempts.saturating_add(1));
    let extended: Vec<Mesh> = members
        .iter()
        .map(|&m| {
            GeometryRouter::extend_opening_mesh_through_host(&cands[m].mesh, result, cands[m].dir)
        })
        .collect();
    let refs: Vec<&Mesh> = extended.iter().collect();
    // Preserve the existing accepted union: choosing an unpromoted candidate
    // first changes valid large-model cuts. Only an unusable union gets a retry.
    let mut union =
        ClippingProcessor::consolidate_coplanar(crate::kernel::mesh_bridge::union_many(&refs));
    if union.is_empty() || !mesh_is_closed_exact(&union) {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.coaxial_promoted_refusals = c.coaxial_promoted_refusals.saturating_add(1));
        // Never conceal an exhausted operation behind another candidate.
        if crate::kernel::budget::tripped() {
            return false;
        }
        union = ClippingProcessor::consolidate_coplanar(
            crate::kernel::mesh_bridge::union_many_preserving_coordinates(&refs),
        );
        if union.is_empty() || !mesh_is_closed_exact(&union) {
            #[cfg(feature = "opening-perf-trace")]
            crate::opening_perf_trace::record(|c| c.coaxial_preserving_refusals = c.coaxial_preserving_refusals.saturating_add(1));
            return false;
        }
    }
    let Some(cut) = mesh_to_keep(clipper.subtract_mesh(result, &union), result) else {
        #[cfg(feature = "opening-perf-trace")]
        crate::opening_perf_trace::record(|c| c.coaxial_subtract_refusals = c.coaxial_subtract_refusals.saturating_add(1));
        return false;
    };
    let accepted = if !cut_retains_triangles(result.triangle_count(), &cut) && hollows_out(result, &union, &cut) {
        *result = cut;
        true
    } else {
        accept_cut(result, cut, f64::INFINITY)
    };
    #[cfg(feature = "opening-perf-trace")]
    crate::opening_perf_trace::record(|c| c.coaxial_commits = c.coaxial_commits.saturating_add(u64::from(accepted)));
    accepted
}

/// Whether `cut` is `host` less the whole of `union`, a closed cavity inside it.
/// Such a cut is kept however few triangles it has left: `refine_dense_host`
/// splits the faces of a host with many openings, and the cut merges them again.
/// Refused for that, the boxes were cut one after another, and one that ends
/// level with a cavity already cut lost `BAND_FRACTION` at each end (#14976).
///
/// The volumes are read on the kernel's grid, where the operands of the cut lie.
/// A face of the cavity is then at most half a step off in the union and half a
/// step in the cut, so the two sides differ by at most a step over its surface.
/// Over a long cavity that adds up to more than 1 mm at the end of one box, but
/// such a box also moves corners. Nothing here touches the host, so the cut has
/// all corners of the union and none that neither of the two has.
fn hollows_out(host: &Mesh, union: &Mesh, cut: &Mesh) -> bool {
    let [host_box, union_box, cut_box] = [host, union, cut].map(|mesh| {
        let (lo, hi) = mesh.bounds();
        [lo.x, lo.y, lo.z, -hi.x, -hi.y, -hi.z].map(f64::from)
    });
    // Nearer to a face than this, an end counts as lying on it.
    let extent = (0..3).map(|k| -union_box[k + 3] - union_box[k]).fold(1.0, f64::max);
    let covered = (0..6).all(|k| union_box[k] - host_box[k] > extent * BAND_FRACTION);
    let same_box = (0..6).all(|k| (cut_box[k] - host_box[k]).abs() <= SNAP_GRID);
    let Some(surface) = surface_area(union).filter(|_| covered && same_box && mesh_is_closed_exact(cut)) else {
        return false;
    };
    let [host, union, cut] = [host, union, cut].map(mesh_to_tris);
    let about = volume_reference(&host);
    let [host_volume, union_volume, cut_volume] =
        [&host, &union, &cut].map(|tris| signed_volume6_about(tris, &about) / 6.0);
    if (host_volume.abs() - cut_volume - union_volume.abs()).abs() > surface * SNAP_GRID {
        return false;
    }
    let [host, union, cut] = [host, union, cut].map(|tris| -> FxHashSet<[u64; 3]> {
        tris.iter().flatten().map(|corner| corner.map(|c| (c + 0.0).to_bits())).collect()
    });
    union.is_subset(&cut) && cut.iter().all(|corner| host.contains(corner) || union.contains(corner))
}

#[cfg(test)]
#[path = "coaxial_union3d_tests.rs"]
mod tests;
