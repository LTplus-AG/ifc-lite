// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Extrusion operations - converting 2D profiles to 3D meshes.
//!
//! Tapered/lofted extrusions live in [`crate::extrusion_loft`] and are
//! re-exported here as [`extrude_profile_lofted`].

use crate::error::{Error, Result};
use crate::extrusion_generic::{
    apply_transform_generic, create_cap_mesh, create_side_walls, extrude_rings_into, Ring,
};
use crate::math::tol::PARTIAL_VOID_EPS as PARTIAL_VOID_EPSILON;
use crate::mesh::Mesh;
use crate::profile::{Profile2D, Profile2DWithVoids, Triangulation, VoidInfo};
use crate::scalar::GeomScalar;
use nalgebra::{Matrix4, Point2, Vector3};

pub use crate::extrusion_loft::extrude_profile_lofted;

/// Refuse an extrusion the f32 mesh cannot hold: a depth that is not positive
/// (NaN included) or past `f32::MAX`, or a profile point with a NaN or out-of-
/// range coordinate. Unchecked, a unit square at depth 1e39 came back `Ok`
/// with infinite positions, and a NaN outer corner, which the aspect-ratio
/// bounding box ignores, skipped the caps and emitted NaN walls (#14048).
pub(crate) fn validate_extrusion<'a, S: GeomScalar + 'a>(
    depth: f64,
    points: impl IntoIterator<Item = &'a Point2<S>>,
) -> Result<()> {
    const F32_RANGE: f64 = f32::MAX as f64;
    if !(depth > 0.0) {
        return Err(Error::InvalidExtrusion("Depth must be positive".to_string()));
    }
    if !(depth <= F32_RANGE) {
        return Err(Error::InvalidExtrusion("Depth exceeds the f32 mesh range".to_string()));
    }
    let in_range = |p: &Point2<S>| p.x.value().abs() <= F32_RANGE && p.y.value().abs() <= F32_RANGE;
    if points.into_iter().all(in_range) {
        Ok(())
    } else {
        Err(Error::InvalidProfile("Profile point is not finite in f32".to_string()))
    }
}

/// Extrude a 2D profile along the Z axis
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn extrude_profile(
    profile: &Profile2D,
    depth: f64,
    transform: Option<Matrix4<f64>>,
) -> Result<Mesh> {
    let mut mesh = Mesh::new();
    extrude_rings_into(&profile.outer, &profile.holes, depth, transform, &mut mesh)?;
    Ok(mesh)
}

/// Extrude every region of a profile (see
/// [`ProfileProcessor::process_regions`](crate::ProfileProcessor::process_regions))
/// as its own solid, merged into one mesh. A single region is exactly
/// [`extrude_profile`].
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn extrude_regions(
    regions: &[Profile2D],
    depth: f64,
    transform: Option<Matrix4<f64>>,
) -> Result<Mesh> {
    if let [region] = regions {
        return extrude_profile(region, depth, transform);
    }
    let mut mesh = Mesh::new();
    for region in regions {
        mesh.merge(&extrude_profile(region, depth, transform)?);
    }
    Ok(mesh)
}

/// Watertight polygon-with-holes extrude for the 2D opening-subtraction path
/// ([`crate::router`]'s `bool2d_path`). The caps are triangulated by the
/// boundary-preserving constrained triangulator
/// ([`crate::cdt::triangulate_constrained`]) instead of earcut: an earcut cap
/// over a many-hole profile sprouts hole-bridge slivers that leave it
/// non-manifold and that `clean_degenerate` later drops into cracks. The
/// constrained triangulator performs NO refinement and adds NO Steiner points;
/// it keeps every profile-ring edge un-subdivided, so the caps close bit-for-bit
/// against the side walls and the cap↔wall seam stays watertight.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn extrude_profile_watertight(
    profile: &Profile2D,
    depth: f64,
    transform: Option<Matrix4<f64>>,
) -> Result<Mesh> {
    validate_extrusion(depth, profile.outer.iter().chain(profile.holes.iter().flatten()))?;
    if profile.outer.len() < 3 {
        return Err(Error::InvalidExtrusion(
            "Outer boundary needs >= 3 vertices".to_string(),
        ));
    }
    // Reject degenerate hole rings BEFORE triangulation: `triangulate_constrained`
    // silently drops a < 3-vertex ring from the cap, but `create_side_walls` below
    // would still emit its walls (cap/wall mismatch → cracked mesh). Erroring here
    // defers the whole cut to the exact kernel (`bool2d_path`'s `.ok()?`).
    if profile.holes.iter().any(|h| h.len() < 3) {
        return Err(Error::InvalidExtrusion(
            "Hole ring needs >= 3 vertices".to_string(),
        ));
    }
    // Unrefined CDT caps: manifold (no earcut hole-bridge slivers) and fast (no
    // Ruppert refinement, which dominates on a large multi-hole face). Fall back
    // to the earcut polygon-with-holes triangulation if the CDT declines.
    let (points, indices) =
        match crate::cdt::triangulate_constrained(&profile.outer, &profile.holes) {
            Some(t) => t,
            None => {
                let mut all: Vec<nalgebra::Point2<f64>> = profile.outer.clone();
                for h in &profile.holes {
                    all.extend_from_slice(h);
                }
                let idx = crate::triangulation::triangulate_polygon_with_holes(
                    &profile.outer,
                    &profile.holes,
                )
                .map_err(|e| Error::InvalidExtrusion(format!("cap triangulation failed: {e}")))?;
                (all, idx)
            }
        };
    let tri = Triangulation { points, indices };

    let mut mesh = Mesh::new();
    create_cap_mesh(&tri, 0.0, Vector3::new(0.0, 0.0, -1.0), &mut mesh);
    create_cap_mesh(&tri, depth, Vector3::new(0.0, 0.0, 1.0), &mut mesh);
    create_side_walls(&profile.outer, 0.0, depth, Ring::Outer, &mut mesh);
    for hole in &profile.holes {
        create_side_walls(hole, 0.0, depth, Ring::Hole, &mut mesh);
    }
    // The CDT emits cap triangles in arbitrary orientation, so the assembled
    // solid closes as a 2-manifold but with INCONSISTENT winding — harmless for
    // the (undirected) watertight check and for per-vertex-normal rendering, but
    // it breaks the divergence volume that downstream consumers (and the #1297
    // local-frame regression test) compute. Flood-fill a consistent OUTWARD
    // orientation across the closed surface; this only flips triangle winding
    // (per-face vertices are never welded, so creases / flat shading are intact).
    crate::mesh_orient::orient_mesh_outward(&mut mesh);
    if let Some(mat) = transform {
        apply_transform(&mut mesh, &mat);
    }
    Ok(mesh)
}

/// Extrude a 2D profile with void awareness
///
/// This function handles both through-voids and partial-depth voids:
/// - Through voids: Added as holes to the profile before extrusion
/// - Partial-depth voids: Generate internal caps at depth boundaries
///
/// # Arguments
/// * `profile_with_voids` - Profile with classified void information
/// * `depth` - Total extrusion depth
/// * `transform` - Optional transformation matrix
///
/// # Returns
/// The extruded mesh with voids properly handled
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn extrude_profile_with_voids(
    profile_with_voids: &Profile2DWithVoids,
    depth: f64,
    transform: Option<Matrix4<f64>>,
) -> Result<Mesh> {
    let base = &profile_with_voids.profile;
    let voids = profile_with_voids.voids.iter().flat_map(|v| &v.contour);
    validate_extrusion(depth, base.outer.iter().chain(base.holes.iter().flatten()).chain(voids))?;

    // Create profile with through-voids as holes
    let profile_with_holes = profile_with_voids.profile_with_through_holes();

    // Each outer cap is also opened by the partial voids that reach it: a
    // pocket entering from the bottom face is a hole in the bottom cap (#5410;
    // a full cap there left the pocket's walls hanging off a closed lid).
    let cap_profile = |at_bottom: bool| {
        let mut p = profile_with_holes.clone();
        for v in profile_with_voids.partial_voids() {
            let reaches = if at_bottom {
                v.depth_start <= PARTIAL_VOID_EPSILON
            } else {
                v.depth_end >= depth - PARTIAL_VOID_EPSILON
            };
            if reaches && v.contour.len() >= 3 {
                p.add_hole(v.contour.clone());
            }
        }
        p
    };
    let bottom_triangulation = cap_profile(true).triangulate()?;
    let triangulation = cap_profile(false).triangulate()?;

    // Estimate capacity
    let partial_void_count = profile_with_voids.partial_voids().count();

    let vertex_count = triangulation.points.len() * 2;
    let side_vertex_count = profile_with_holes.outer.len() * 2
        + profile_with_holes
            .holes
            .iter()
            .map(|h| h.len() * 2)
            .sum::<usize>();
    let partial_void_vertices = partial_void_count * 100; // Estimate
    let total_vertices = vertex_count + side_vertex_count + partial_void_vertices;

    let mut mesh = Mesh::with_capacity(
        total_vertices,
        triangulation.indices.len() * 2 + profile_with_holes.outer.len() * 6,
    );

    // Create top and bottom caps (with through-void holes included)
    create_cap_mesh(&bottom_triangulation, 0.0, Vector3::new(0.0, 0.0, -1.0), &mut mesh);
    create_cap_mesh(
        &triangulation,
        depth,
        Vector3::new(0.0, 0.0, 1.0),
        &mut mesh,
    );

    // Create side walls for outer boundary
    create_side_walls(&profile_with_holes.outer, 0.0, depth, Ring::Outer, &mut mesh);

    // Create side walls for holes (including through-voids)
    for hole in &profile_with_holes.holes {
        create_side_walls(hole, 0.0, depth, Ring::Hole, &mut mesh);
    }

    // Handle partial-depth voids
    for void in profile_with_voids.partial_voids() {
        create_partial_void_geometry(void, depth, &mut mesh)?;
    }

    // Apply transformation if provided
    if let Some(mat) = transform {
        apply_transform(&mut mesh, &mat);
    }

    Ok(mesh)
}

/// Create geometry for a partial-depth void: its side walls between its two
/// depths, and an internal cap at each depth that is inside the solid. Every
/// face is wound out of the solid, i.e. into the void: the walls as a
/// [`Ring::Hole`], the floor at `depth_start` facing +Z and the ceiling at
/// `depth_end` facing -Z (#5410; they faced the other way).
fn create_partial_void_geometry(void: &VoidInfo, total_depth: f64, mesh: &mut Mesh) -> Result<()> {
    if void.contour.len() < 3 {
        return Ok(());
    }
    let void_triangulation = match Profile2D::new(void.contour.clone()).triangulate() {
        Ok(t) => t,
        Err(_) => return Ok(()), // Skip if triangulation fails
    };
    // Floor: the triangulation's own (CCW, +Z) winding at a non-zero depth.
    if void.depth_start > PARTIAL_VOID_EPSILON {
        create_cap_mesh(&void_triangulation, void.depth_start, Vector3::new(0.0, 0.0, 1.0), mesh);
    }
    // Ceiling: the same cap, mirrored to face -Z.
    if void.depth_end < total_depth - PARTIAL_VOID_EPSILON {
        let first = mesh.indices.len();
        create_cap_mesh(&void_triangulation, void.depth_end, Vector3::new(0.0, 0.0, -1.0), mesh);
        for tri in mesh.indices[first..].chunks_exact_mut(3) {
            tri.swap(1, 2);
        }
    }
    if void.depth_end - void.depth_start > PARTIAL_VOID_EPSILON {
        create_side_walls(&void.contour, void.depth_start, void.depth_end, Ring::Hole, mesh);
    }
    Ok(())
}

/// Apply transformation matrix to mesh
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn apply_transform(mesh: &mut Mesh, transform: &Matrix4<f64>) {
    apply_transform_generic(mesh, transform);
}

#[cfg(test)]
#[path = "extrusion_watertight_tests.rs"]
mod watertight_tests;

#[cfg(test)]
#[path = "extrusion_byte_identity_tests.rs"]
mod byte_identity_tests;

#[cfg(test)]
#[path = "extrusion_tests.rs"]
mod tests;
