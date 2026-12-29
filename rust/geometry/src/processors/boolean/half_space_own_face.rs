// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A half-space whose plane lies on a face of the host itself (#15161).
//!
//! The plane clip keeps what lies within its tolerance of the plane, so a face
//! on the plane stays even where all its material goes: a flat sheet without
//! volume. What the file leaves there is only what really rises above the plane.
//! [`is_covered`] tells the two apart, far below the clip's tolerance.

use super::halfspace_cap::{contact_section, Section};
use super::polygonal_prism::{half_space_covers_host, is_covered};
use crate::csg::{ClippingProcessor, Plane, Triangle};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::{Mesh, Point3, Result};

#[path = "half_space_topology.rs"]
mod topology;

#[path = "half_space_sections.rs"]
mod sections;
pub(super) use sections::omit_orphan_shafts;

/// A cut between courses can also cross disjoint solids. Reserve edge
/// subdivision for components with a whole face in the classification band.
#[inline(never)]
pub(super) fn clip_contact(
    processor: &ClippingProcessor,
    mesh: &Mesh,
    plane: &Plane,
    eps: f64,
) -> Option<Result<Mesh>> {
    let points = mesh.positions.as_chunks::<3>().0;
    if mesh.positions.iter().any(|c| !c.is_finite()) {
        return None;
    }
    let mut front = false;
    let mut back = false;
    let mut contact = false;
    for &i in &mesh.indices {
        let d = plane.signed_distance(&at(points.get(i as usize)?));
        front |= d > eps;
        back |= d < -eps;
        contact |= d.abs() <= eps;
    }
    if !(contact || front && back) {
        return None;
    }
    let components = topology::components(points, mesh.indices.as_chunks::<3>().0);
    if !contact && components.len() <= 1 {
        return None;
    }
    Some(clip_parts(processor, points, components, plane, eps))
}

#[inline(never)]
fn compact(points: &[[f32; 3]], indices: &[u32]) -> Mesh {
    let mut local = Mesh::new();
    let corners = indices.len();
    local.indices.reserve(corners);
    local.positions.reserve(3 * corners);
    for &i in indices {
        local.indices.push(local.vertex_count() as u32);
        local.positions.extend_from_slice(&points[i as usize]);
    }
    local
}

struct Cut {
    // Only a seam closed on the second pass uses the host grid.
    spacing: Option<f64>,
    mesh: Mesh,
    // The section of `mesh` on its own grid, if the grouping took it, and
    // whether there is one.
    section: Option<Option<Section>>,
    // An open source may be a sheet. Retry with all its faces if the
    // trial removal fails to close the cut.
    original: Option<Mesh>,
}

#[inline(never)]
fn clip_parts(
    processor: &ClippingProcessor,
    points: &[[f32; 3]],
    components: Vec<Vec<[u32; 3]>>,
    plane: &Plane,
    eps: f64,
) -> Result<Mesh> {
    let in_band = |face: &[u32; 3]| {
        face.iter()
            .all(|&i| plane.signed_distance(&at(&points[i as usize])).abs() <= eps)
    };
    let covered = |faces: &[[u32; 3]]| {
        let mut corners = faces.iter().flatten().map(|&i| &points[i as usize]);
        corners
            .clone()
            .any(|p| plane.signed_distance(&at(p)) < -eps)
            && corners.all(|p| is_covered(p, &plane.point, &plane.normal))
    };
    // Keep disjoint rings on local grids even when only a vertex
    // touches the plane. The section pass reunites split cut chains.
    let mut result = Mesh::new();
    let mut cuts = Vec::new();
    for faces in components {
        let parts = if faces.iter().any(in_band) {
            topology::parts(points, &faces)
        } else {
            None
        };
        let Some(parts) = parts else {
            // No contact face, or this component exceeded the seam budget.
            // A deep covered apex clips to degenerate triangles. A real
            // one-step tip inside the same band still has volume.
            if covered(&faces) {
                continue;
            }
            let local = compact(points, faces.as_flattened());
            cuts.push(Cut {
                spacing: None,
                mesh: processor.clip_mesh_at(&local, plane, eps),
                section: None,
                original: None,
            });
            continue;
        };
        for part in parts {
            let mut mesh = compact(points, &part.indices);
            if half_space_covers_host(&mesh, plane.point, plane.normal, true) {
                if !has_material_behind(&mesh, plane, eps) {
                    result.merge(&processor.clip_mesh_at(&mesh, plane, eps));
                }
                continue;
            }
            let deep = mesh
                .positions
                .as_chunks::<3>()
                .0
                .iter()
                .any(|p| plane.signed_distance(&at(p)) < -eps);
            let own = mesh
                .indices
                .as_chunks::<3>()
                .0
                .iter()
                .any(|face| is_own_face(&mesh, face, plane, eps));
            if !deep && (part.open || !own) {
                result.merge(&processor.clip_mesh_at(&mesh, plane, eps));
                continue;
            }
            let saved = (own && part.open).then(|| mesh.indices.clone());
            if own {
                remove_covered(&mut mesh, plane);
            }
            let mut clipped = processor.clip_mesh_at(&mesh, plane, eps);
            if own {
                align_rim(&mut clipped, plane, eps);
            }
            let original = saved.map(|indices| {
                mesh.indices = indices;
                mesh
            });
            cuts.push(Cut {
                spacing: None,
                mesh: clipped,
                section: None,
                original,
            });
        }
    }
    for group in sections::overlapping(cuts, plane, eps) {
        let part = finish(processor, group, plane, eps)?;
        if result.is_empty() {
            result = part;
        } else {
            result.merge(&part);
        }
    }
    Ok(result)
}

#[inline(never)]
fn remove_covered(mesh: &mut Mesh, plane: &Plane) {
    let points = mesh.positions.as_chunks::<3>().0;
    let end = mesh.indices.len() / 3 * 3;
    let mut write = 0;
    for read in (0..end).step_by(3) {
        let face = [mesh.indices[read], mesh.indices[read + 1], mesh.indices[read + 2]];
        if face.iter().any(|&i| !is_covered(&points[i as usize], &plane.point, &plane.normal)) {
            mesh.indices[write..write + 3].copy_from_slice(&face);
            write += 3;
        }
    }
    mesh.indices.truncate(write);
}

/// A clamped edge intersection can still be behind the cut. Give
/// both open and closed walls the cap's rim. Never flatten a real
/// retained layer on the positive side.
#[inline(never)]
fn align_rim(mesh: &mut Mesh, plane: &Plane, eps: f64) {
    for p in mesh.positions.as_chunks_mut::<3>().0 {
        let point = at(p);
        let d = plane.signed_distance(&point);
        if (-eps..0.0).contains(&d) {
            let rim = point - plane.normal * d;
            *p = [rim.x as f32, rim.y as f32, rim.z as f32];
        }
    }
}

/// Assess the actual joint cap. A missing top elsewhere on an open
/// shell does not invalidate a complete cut through its walls.
#[inline(never)]
fn finish(
    processor: &ClippingProcessor,
    mut group: Vec<Cut>,
    plane: &Plane,
    eps: f64,
) -> Result<Mesh> {
    // The common single ring can use its own buffers. A retry of a
    // singleton always rebuilds it from the original open source.
    let mut section = if let [only] = group.as_mut_slice() {
        std::mem::take(&mut only.mesh)
    } else {
        let mut joint = Mesh::new();
        for cut in &group {
            joint.merge(&cut.mesh);
        }
        joint
    };
    let spacing = group.iter().find_map(|cut| cut.spacing);
    let known = match group.as_mut_slice() {
        [only] if spacing.is_none() => only.section.take(),
        _ => None,
    };
    let reopenable = group.iter().any(|cut| cut.original.is_some());
    // Without a section there is nothing to fill, closed or not.
    if !reopenable && matches!(known, Some(None)) {
        return Ok(section);
    }
    if cap(&mut section, plane, eps, &group, spacing, known) || !reopenable {
        return Ok(section);
    }
    let mut retry = Mesh::new();
    for cut in group {
        if let Some(source) = cut.original {
            retry.merge(&processor.clip_mesh_at(&source, plane, eps));
        } else {
            retry.merge(&cut.mesh);
        }
    }
    cap(&mut retry, plane, eps, &[], spacing, None);
    Ok(retry)
}

/// `known`: the section of `mesh`, where it was already computed.
#[inline(never)]
fn cap(
    mesh: &mut Mesh,
    plane: &Plane,
    eps: f64,
    group: &[Cut],
    spacing: Option<f64>,
    known: Option<Option<Section>>,
) -> bool {
    if mesh.is_empty() {
        return false;
    }
    if !topology::leaves_an_opening(mesh, plane) && is_closed(mesh) {
        return true;
    }
    let Some(mut section) = known.unwrap_or_else(|| contact_section(mesh, plane, eps, spacing))
    else {
        return false;
    };
    let omitted = sections::omit_orphan_shafts(&mut section, plane);
    let local_trial =
        !omitted && !section.complete() && ledges_on_rings(&section, group, plane, eps);
    let clipped = mesh.positions.clone();
    let capped = section.fill(mesh, plane.point, eps, local_trial);
    let put_back = put_back_layers(mesh, &clipped, plane);
    (capped && !put_back) || is_closed(mesh)
}

/// A partial fill is evidence for removing an open ledge only when
/// each removed patch actually borders a closed ring. A loose chain
/// touching that patch or ring makes the trial inconclusive.
#[cold] #[inline(never)]
fn ledges_on_rings(section: &Section, group: &[Cut], plane: &Plane, eps: f64) -> bool {
    use crate::mesh_check::bits_zero_folded;
    use rustc_hash::FxHashSet;

    if !group.iter().any(|part| part.original.is_some()) { return false; }
    let key = |p: Point3<f64>| bits_zero_folded([p.x as f32, p.y as f32, p.z as f32]);
    let loose: FxHashSet<_> = section.loose_ids().iter().map(|&i| key(section.pos(i))).collect();
    let mut edges: topology::EdgeMap = Default::default();
    for ring in section.ring_ids() {
        for k in 0..ring.len() {
            let a = key(section.pos(ring[k]));
            let b = key(section.pos(ring[if k + 1 < ring.len() { k + 1 } else { 0 }]));
            if loose.contains(&a) { return false; }
            edges.insert(topology::pack_ordered(a, b), [0; 3]);
        }
    }
    for source in group.iter().filter_map(|part| part.original.as_ref()) {
        let points = source.positions.as_chunks::<3>().0;
        let ledges: Vec<_> = source.indices.as_chunks::<3>().0.iter().copied()
            .filter(|face| is_own_face(source, face, plane, eps))
            .collect();
        for patch in topology::components(points, &ledges) {
            let mut meets = false;
            for face in patch {
                let [a, b, c] = face.map(|i| bits_zero_folded(points[i as usize]));
                for (u, v) in [(a, b), (b, c), (c, a)] {
                    if loose.contains(&u) { return false; }
                    meets |= edges.contains_key(&topology::pack_ordered(u, v));
                }
            }
            if !meets { return false; }
        }
    }
    true
}

/// Whether a host that the half-space covers has material behind the plane. One
/// that reaches deeper than the tolerance has. A thinner one can also be an open
/// sheet, which has none. It has material if it is closed and some corner lies
/// behind the plane by more than its rounding.
#[inline(never)]
fn has_material_behind(mesh: &Mesh, plane: &Plane, clip_eps: f64) -> bool {
    let away = -plane.normal;
    let is_deep = |p: &[f32; 3]| plane.signed_distance(&at(p)) < -clip_eps;
    let is_behind = |p: &[f32; 3]| !is_covered(p, &plane.point, &away);
    let mut corners = mesh.indices.iter().filter_map(|&i| corner(mesh, i));
    corners.clone().any(is_deep) || (corners.any(is_behind) && is_closed(mesh))
}

/// The cap moves corners near the plane onto its weld. Beside a wide part that is
/// coarser than a thin layer, and would press the layer flat. Such corners go back
/// to where they were in `clipped`, the positions before the cap.
#[inline(never)]
fn put_back_layers(mesh: &mut Mesh, clipped: &[f32], plane: &Plane) -> bool {
    let mut restored = false;
    let corners = mesh.positions.as_chunks_mut::<3>().0;
    for (now, before) in corners.iter_mut().zip(clipped.as_chunks::<3>().0) {
        if now != before
            && is_covered(now, &plane.point, &plane.normal)
            && !is_covered(before, &plane.point, &plane.normal)
        {
            *now = *before;
            restored = true;
        }
    }
    restored
}

/// Closed up to exact edge subdivisions and signed zero. Repeated corners are
/// no faces. An empty mesh is not closed, nor one with a corner that is no number:
/// its bits would pair with themselves.
#[inline(never)]
fn is_closed(mesh: &Mesh) -> bool {
    if mesh.positions.iter().any(|c| !c.is_finite()) {
        return false;
    }
    let edges = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    !edges.is_empty() && (edges.directed_closed() || topology::balanced_seams(&edges))
}

/// Whether the triangle lies on the plane and its material behind it. Faces point
/// away from their material. One that stands on the plane bounds neither side.
#[inline(never)]
fn is_own_face(mesh: &Mesh, triangle: &[u32; 3], plane: &Plane, clip_eps: f64) -> bool {
    let on_plane = |i: u32| {
        corner(mesh, i)
            .filter(|p| is_covered(p, &plane.point, &plane.normal))
            .map(at)
            .filter(|p| plane.signed_distance(p) >= -clip_eps)
    };
    let [Some(a), Some(b), Some(c)] = triangle.map(on_plane) else {
        return false;
    };
    let normal = Triangle::new(a, b, c).cross_product();
    let facing = normal.dot(&plane.normal);
    // Within 45 degrees of the plane's own normal.
    facing > 0.0 && 2.0 * facing * facing > normal.norm_squared()
}

fn corner(mesh: &Mesh, index: u32) -> Option<&[f32; 3]> {
    mesh.positions.as_chunks::<3>().0.get(index as usize)
}

fn at(p: &[f32; 3]) -> Point3<f64> {
    Point3::from(p.map(f64::from))
}
