// SPDX-License-Identifier: MPL-2.0
//! M11-F's attributed source plane supplies the exact planar normal (#7955).
//! Verify the whole kernel face before replacing its per-corner facet means.
use super::{cross, dot, length, sub, unit, work, world_vector,
    OwnedResourceContext, RetainedExecutionError, ShapePart};
use ifc_lite_geometry::math::mat4;

// Same registered M11-F faceIncidence, in world metres.
use super::super::super::face_attribution::{INCIDENCE_PLANAR_M as FACE_INCIDENCE, oriented};

fn point(part: &ShapePart, index: u32) -> [f64;3] {
    let i = index as usize * 3;
    [part.positions[i],part.positions[i+1],part.positions[i+2]]
}

pub(in super::super) fn apply(part: &mut ShapePart, from_part: &[f64;16], origin: [f64;3],
    source_normal: [f64;3], triangles: &[usize], resources: &OwnedResourceContext)
    -> Result<bool,RetainedExecutionError> {
    // These are the controller's composed frames, including Boolean lineage.
    // Use the canonical matrix home; no placement walk or new frame derivation.
    // `Ok(true)` means "fell back to the per-corner rule" and is counted in
    // normalPlanarFallbacks; every non-application below reports it.
    let Some(into_part) = mat4::affine_inverse(&mat4::transpose(from_part)) else {return Ok(true);};
    let into_world = mat4::mul(&mat4::transpose(&part.world_from_object),&into_part);
    // Choose the helper relative to the normal's own length: against a bare 0.9 a
    // short normal along X picked X itself and left no tangent. The authored
    // normal still spans the tangents, so unit input keeps its exact bits.
    let helper = if source_normal[0].abs() < 0.9 * length(source_normal) {[1.,0.,0.]} else {[0.,1.,0.]};
    let u = unit(cross(source_normal,helper))?;
    let v = cross(source_normal,u);
    // Transform tangent directions before taking their cross product: scale
    // requires no separate normal matrix. M10 bakes reflections and flips winding;
    // the face orientation vote below aligns this normal with that baked mesh.
    let mut normal = unit(cross(mat4::transform_vector(&into_world,u),mat4::transform_vector(&into_world,v)))?;
    let plane_origin = mat4::transform_point(&into_part,origin);
    let mut majority = 0_i64;
    for &t in triangles {
        work(resources,1)?;
        let p: [[f64;3];3] = std::array::from_fn(|c| point(part,part.indices[t*3+c]));
        for vertex in p {
            // Translation cancels before transforming, including at survey offsets.
            let distance = dot(world_vector(&part.world_from_object,sub(vertex,plane_origin)),normal).abs();
            if !distance.is_finite() || distance > FACE_INCIDENCE {return Ok(true);}
        }
        let facet = cross(world_vector(&part.world_from_object,sub(p[1],p[0])),
            world_vector(&part.world_from_object,sub(p[2],p[0])));
        // A facet exactly perpendicular to the plane normal (or a NaN product)
        // carries no polarity, so it casts no vote.
        let alignment = dot(facet,normal);
        if oriented(&p) && alignment != 0. && !alignment.is_nan() {majority += if alignment > 0. {1} else {-1};}
    }
    // Cancelling orientation votes (inconsistent winding, or no oriented facet)
    // cannot choose a polarity: keep the per-corner rule and report the fallback.
    if majority == 0 {return Ok(true);}
    if majority < 0 {normal = normal.map(|v| -v);}
    // No corner is changed until every face vertex has passed. On failure the
    // original per-corner rule remains, and the independent source gate judges it.
    let normals = part.normals.as_mut().ok_or_else(super::invalid)?;
    for &t in triangles {
        work(resources,1)?;
        for c in 0..3 {normals[t*9+c*3..t*9+c*3+3].copy_from_slice(&normal);}
    }
    Ok(false)
}

/// A source-exact row the plane rule declined: each triangle keeps its own facet normal,
/// and one too thin to have any takes the row's. Every corner ends unit length.
pub(in super::super) fn apply_row_facets(part: &mut ShapePart, row_normal: [f64;3], triangles: &[usize],
    resources: &OwnedResourceContext) -> Result<(),RetainedExecutionError> {
    let row = unit(world_vector(&part.world_from_object,row_normal))?;
    for &t in triangles {
        work(resources,1)?;
        let p: [[f64;3];3] = std::array::from_fn(|c| point(part,part.indices[t*3+c]));
        let facet = cross(world_vector(&part.world_from_object,sub(p[1],p[0])),
            world_vector(&part.world_from_object,sub(p[2],p[0])));
        let normal = if oriented(&p) { unit(facet).unwrap_or(row) } else { row };
        let normals = part.normals.as_mut().ok_or_else(super::invalid)?;
        for c in 0..3 {normals[t*9+c*3..t*9+c*3+3].copy_from_slice(&normal);}
    }
    Ok(())
}
