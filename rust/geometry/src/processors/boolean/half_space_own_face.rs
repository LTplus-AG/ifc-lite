// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A half-space whose plane lies on a face of the host itself (#15161).
//!
//! The plane clip keeps what lies within its tolerance of the plane, so a face
//! on the plane stays even where all its material goes: a flat sheet without
//! volume. What the file leaves there is only what really rises above the plane.
//! [`is_covered`] tells the two apart, far below the clip's tolerance.

use super::halfspace_cap::cap_clipped_section;
use super::polygonal_prism::{half_space_covers_host, is_covered};
use crate::csg::{ClippingProcessor, Plane, Triangle};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::{Mesh, Point3, Result};

/// The part of `mesh` in front of `plane`, without the faces on the plane whose
/// material lies behind it. `None` where the plain clip stands: there is no such
/// face, or without it the cut does not close. `clip_eps`: the epsilon of that clip.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn clip_off_own_faces(
    processor: &ClippingProcessor,
    mesh: &Mesh,
    plane: &Plane,
    clip_eps: f64,
) -> Result<Option<Mesh>> {
    if half_space_covers_host(mesh, plane.point, plane.normal, true) {
        return Ok(has_material_behind(mesh, plane, clip_eps).then(Mesh::new));
    }
    let triangles = mesh.indices.as_chunks::<3>().0;
    if !triangles
        .iter()
        .any(|t| is_own_face(mesh, t, plane, clip_eps))
    {
        return Ok(None);
    }

    // Whatever does not rise above the plane goes, whichever way it faces. The
    // cap closes what that opens, along the plane.
    let rises = |t: &&[u32; 3]| {
        t.iter()
            .any(|&i| corner(mesh, i).is_some_and(|p| !is_covered(p, &plane.point, &plane.normal)))
    };
    let mut above = mesh.clone();
    above.indices = triangles.iter().filter(rises).flatten().copied().collect();
    let (mut rest, _) = processor.clip_mesh_with_eps(&above, plane)?;

    // Nothing was cut open. A cap has nothing to close, and its weld could still
    // press a thin layer flat.
    if is_closed(&rest) {
        return Ok(Some(rest));
    }
    let clipped = rest.positions.clone();
    let capped = cap_clipped_section(&mut rest, plane.point, plane.normal, clip_eps);
    // Corners that were put back no longer lie where the cap's verdict saw them.
    let put_back = put_back_layers(&mut rest, &clipped, plane);
    let closed = (capped && !put_back) || is_closed(&rest);
    Ok(closed.then_some(rest))
}

/// Whether a host that the half-space covers has material behind the plane. One
/// that reaches deeper than the tolerance has. A thinner one can also be an open
/// sheet, which has none. It has material if it is closed and some corner lies
/// behind the plane by more than its rounding.
fn has_material_behind(mesh: &Mesh, plane: &Plane, clip_eps: f64) -> bool {
    let away = -plane.normal;
    let is_deep = |p: &[f32; 3]| plane.signed_distance(&at(p)) < -clip_eps;
    let is_behind = |p: &[f32; 3]| !is_covered(p, &plane.point, &away);
    let mut corners = mesh.indices.iter().filter_map(|&i| corner(mesh, i));
    corners.clone().any(is_deep) || (corners.any(is_behind) && is_closed(mesh))
}

/// The cap moves corners near the plane onto its weld. Beside a wide part that is
/// coarser than a thin layer, and would press the layer flat. Such corners go back
/// to where they were in `clipped`, the positions before the cap. Whether any did.
fn put_back_layers(mesh: &mut Mesh, clipped: &[f32], plane: &Plane) -> bool {
    let mut any = false;
    let corners = mesh.positions.as_chunks_mut::<3>().0;
    for (now, before) in corners.iter_mut().zip(clipped.as_chunks::<3>().0) {
        if is_covered(now, &plane.point, &plane.normal)
            && !is_covered(before, &plane.point, &plane.normal)
        {
            *now = *before;
            any = true;
        }
    }
    any
}

/// Closed bit for bit, with both zeros the same. Triangles with a corner twice are
/// no faces. An empty mesh is not closed, nor one with a corner that is no number:
/// its bits would pair with themselves.
fn is_closed(mesh: &Mesh) -> bool {
    if mesh.positions.iter().any(|c| !c.is_finite()) {
        return false;
    }
    let edges = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    !edges.is_empty() && edges.directed_closed()
}

/// Whether the triangle lies on the plane and its material behind it. Faces point
/// away from their material. One that stands on the plane bounds neither side.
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
