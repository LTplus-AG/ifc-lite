// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Put back a dropped needle where dropping it left a gap.
//!
//! `emit_region` drops a needle whose short edge lies on a ring, because the two
//! rim vertices there are near-duplicates and the neighbours close the seam
//! without it. That holds only while no neighbour keeps the short edge. On a long
//! steel member the edge can be a real piece of a cut's rim, 0.45 mm long: the cut
//! face keeps both of its ends, and dropping the needle leaves a gap as long as
//! the member.
//!
//! No width tells the two apart (see `tri_is_needle`), but the finished mesh does:
//! the gap is there when each edge of the needle is open, and three open edges in
//! a ring have one triangle that closes them. That triangle comes from the cut
//! face's own triangulation, so it covers no opening.
//!
//! Corners are compared as they are stored, bit for bit. So every edge a needle
//! brings is closed, and the mesh ends up with fewer open edges, never with more.
//!
//! Not covered: a needle that never went through a region (`emit_triangle` drops
//! it: one alone on its plane, which is what removes the #1007 flap, or any on a
//! plane whose 2D union came back empty), a neighbour that splits one of the long
//! edges or has a corner a rounding step away, and rim vertices the ring weld
//! already merged.

use crate::csg::consolidate::supported_cells;
use crate::exact_topology::strict_closed_mesh;
use crate::mesh::Mesh;
use crate::mesh_check::{bits_zero_folded, Degenerate, EdgeLedger, Key3, VertexKey};
use nalgebra::{Point3, Vector3};
use rustc_hash::FxHashSet;

/// A dropped triangle and the normal of its face.
pub(in crate::csg::consolidate) type Needle = ([Point3<f64>; 3], Vector3<f64>);

/// How many needles all rounds together may look at. A chain with a loose end loses
/// one needle per round; past this the mesh stays as it is.
const MAX_LOOKS: usize = 1 << 18;

/// Append the needles of `dropped` whose every edge is then used exactly once each
/// way, by `output` or by another needle that goes back. Every other needle stays
/// out, so this closes edges and never puts a third triangle on one.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::csg::consolidate) fn close_needle_gaps(output: &mut Mesh, dropped: &[Needle]) {
    // Two consolidations of one input can drop the same needle: take it once.
    let mut seen = FxHashSet::default();
    let mut needles: Vec<([Key3; 3], &Needle)> = Vec::new();
    for needle in dropped {
        let [a, b, c] = needle.0.map(|p| bits_zero_folded([p.x as f32, p.y as f32, p.z as f32]));
        let ids = if a < b && a < c { [a, b, c] } else if b < c { [b, c, a] } else { [c, a, b] };
        if a != b && b != c && c != a && seen.insert(ids) {
            needles.push((ids, needle));
        }
    }
    let Some(closed) = with_needles(output, needles.clone(), false) else { return };
    // An element's last cleanup takes the longest needles out of a mesh that is not
    // closed (`Mesh::drop_degenerate_triangles_unless_closed`). Count on none of
    // them there: a chain that loses one ends up with more open edges than before.
    let safe = strict_closed_mesh(&closed) || !triangles(&closed).any(|t| closed.is_degenerate_triangle(t));
    if let Some(closed) = if safe { Some(closed) } else { with_needles(output, needles, true) } {
        *output = closed;
    }
}

fn triangles(mesh: &Mesh) -> impl Iterator<Item = [u32; 3]> + '_ {
    mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]])
}

/// `mesh` with the needles that fit, or `None` where none does. `cleaned` leaves
/// out what the last cleanup drops, needles and triangles of the mesh alike.
fn with_needles(mesh: &Mesh, mut needles: Vec<([Key3; 3], &Needle)>, cleaned: bool) -> Option<Mesh> {
    if cleaned {
        needles.retain(|(_, (v, normal))| {
            let mut alone = Mesh::new();
            supported_cells::append(&mut alone, v, normal);
            !alone.is_degenerate_triangle([0, 1, 2])
        });
    }
    if needles.is_empty() {
        return None;
    }
    let corners: FxHashSet<Key3> = needles.iter().flat_map(|(ids, _)| *ids).collect();
    let empty = || EdgeLedger::build_raw(&[], &[], VertexKey::Index, Degenerate::SkipTriangle);
    let mut around = empty();
    let mut copies = FxHashSet::default();
    for t in triangles(mesh) {
        let ids = t.map(|i| {
            let at = i as usize * 3;
            bits_zero_folded([mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]])
        });
        let known = ids.map(|id| corners.contains(&id));
        if known.iter().filter(|&&k| k).count() < 2 || cleaned && mesh.is_degenerate_triangle(t) {
            continue;
        }
        for (a, b) in sides(&ids) {
            if a != b {
                around.record_edge(a, b);
            }
        }
        if known == [true; 3] {
            copies.insert(sorted(ids));
        }
    }
    // A needle beside its own copy would only make a sheet without thickness.
    needles.retain(|&(ids, _)| !copies.contains(&sorted(ids)));

    let mut looks = 0;
    // First without the needles that would leave an edge open, so none of them
    // stands in the way of a good one; then without any that crowds an edge.
    // Each round drops all it finds at once: the order of `dropped` is no input.
    let rules: [fn((u32, u32)) -> bool; 2] = [|(_, back)| back > 0, |uses| uses == (1, 1)];
    for fits in rules {
        loop {
            let before = needles.len();
            looks += before;
            if looks > MAX_LOOKS {
                return None;
            }
            let mut own = empty();
            for (a, b) in needles.iter().flat_map(|(ids, _)| sides(ids)) {
                own.record_edge(a, b);
            }
            needles.retain(|(ids, _)| {
                sides(ids).iter().all(|&(a, b)| {
                    let (mesh, needle) = (around.directed_uses(a, b), own.directed_uses(a, b));
                    fits((mesh.0 + needle.0, mesh.1 + needle.1))
                })
            });
            if needles.len() == before {
                break;
            }
        }
    }
    // Needles that only close each other are a loose sheet, not a gap in the mesh.
    // One that goes back is part of the mesh around the next.
    let mut closed = None;
    loop {
        let before = needles.len();
        looks += before;
        if looks > MAX_LOOKS {
            return None;
        }
        needles.retain(|&(ids, (v, normal))| {
            let joined = sides(&ids).iter().any(|&(a, b)| around.directed_uses(b, a).0 > 0);
            if joined {
                for (a, b) in sides(&ids) {
                    around.record_edge(a, b);
                }
                let closed = closed.get_or_insert_with(|| mesh.clone());
                supported_cells::append(closed, v, normal);
                closed.plane_tags = None; // one per triangle
            }
            !joined
        });
        if needles.len() == before {
            return closed;
        }
    }
}

/// The directed edges of a triangle.
fn sides(&[a, b, c]: &[Key3; 3]) -> [(Key3, Key3); 3] {
    [(a, b), (b, c), (c, a)]
}

/// The corners in one order for every winding.
fn sorted(mut ids: [Key3; 3]) -> [Key3; 3] {
    ids.sort_unstable();
    ids
}

#[cfg(test)]
#[path = "needle_gaps_tests.rs"]
mod tests;
