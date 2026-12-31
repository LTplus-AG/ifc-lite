// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The triangles that the tunnel cut writes.

use super::super::checks::result_volume_within_bounds;
use super::super::kit::{cross, norm, normalize, scale, sub, V3};
use super::super::opening_prism::weld_points;
use super::super::ptri::{mesh_from_ptris, PTri};
use super::joined::trimmed;
use super::outline::{Face, Ring, Tunnel, View};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::mesh::Mesh;

/// The walls of an opening between its outlines on two stops, facing inwards.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn walls(front: &[Ring], back: &[Ring], out: &mut Vec<PTri>) -> Option<()> {
    for (front, back) in front.iter().zip(back) {
        for i in 0..front.len() {
            let j = (i + 1) % front.len();
            let [a, b, c, d] = [back[i], back[j], front[j], front[i]];
            let n = normalize(cross(sub(b, a), sub(d, a)))?;
            out.push(PTri { p: [a, b, c], n: [n; 3] });
            out.push(PTri { p: [a, c, d], n: [n; 3] });
        }
    }
    Some(())
}

/// The face with its new holes. Its own edges and the outlines stay whole, so
/// it still meets the untouched triangles around it and the opening's walls.
/// The triangulation counts rings, so a face may be in several pieces, and two
/// of its holes may touch in a corner.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn triangulate(view: &View, face: &Face, out: &mut Vec<PTri>) -> Option<()> {
    let mut raw: Vec<V3> = Vec::new();
    for ring in face.rings.iter().chain(&face.holes) {
        raw.extend_from_slice(ring);
    }
    let (points, ids) = weld_points(&raw, |c| (c + 0.0).to_bits() as i64);
    let mut segments = Vec::with_capacity(ids.len());
    let mut rest = &ids[..];
    for ring in face.rings.iter().chain(&face.holes) {
        let (ring, others) = rest.split_at(ring.len());
        rest = others;
        for i in 0..ring.len() {
            segments.push((ring[i], ring[(i + 1) % ring.len()]));
        }
    }
    let (_, indices) = crate::cdt::triangulate_region(view.seen(&points), &segments)?;
    let own = view.area(&face.rings).abs();
    let mut left = own - view.area(&face.holes).abs();
    let n = if face.along { view.n } else { scale(view.n, -1.0) };
    for t in indices.chunks_exact(3) {
        let [a, b, c] = [points[t[0]], points[t[1]], points[t[2]]];
        left -= norm(cross(sub(b, a), sub(c, a))) / 2.0;
        // The triangulation turns every triangle the same way.
        let p = if face.along == view.turns_along() { [a, b, c] } else { [a, c, b] };
        out.push(PTri { p, n: [n; 3] });
    }
    (left.abs() <= SNAP_GRID * own).then_some(())
}

/// The host again, a straight sweep itself, without what the openings over its
/// edge enclose. `None` if they enclose none of it, or if more than that is gone.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn around(view: &View, whole: &Tunnel, openings: &[Ring], host: &Mesh) -> Option<Mesh> {
    let left = trimmed(view, &whole.rings, openings)?;
    let gone = view.area(&whole.rings) - view.area(&left);
    if gone <= SNAP_GRID * view.area(&whole.rings) {
        return None;
    }
    let [front, back] = [whole.lo[0], whole.hi[1]].map(|at| view.onto(&left, at));
    let mut out = Vec::new();
    walls(&back, &front, &mut out)?;
    for (at, along, rings) in [(whole.lo[0], false, front), (whole.hi[1], true, back)] {
        triangulate(view, &Face::new(at, along, rings), &mut out)?;
    }
    let mesh = mesh_from_ptris(&out, host);
    result_volume_within_bounds(host, &mesh, gone * (whole.hi[1] - whole.lo[0])).then_some(mesh)
}
