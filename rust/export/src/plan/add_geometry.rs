// SPDX-License-Identifier: MPL-2.0
//! Geometry for [`super::Disposition::Add`]: an `IfcProductDefinitionShape`
//! from an extrusion or a triangle mesh, with an optional surface colour.
//! Meshes, colours, contexts and the shape around an item are built by
//! [`super::tessellation`], shared with the geometry patch; only the
//! extrusion is Add's own, its profile in [`super::add_profile`].

use super::add_profile::profile;
use super::add_types::{Extrusion, Representation, StyledMesh};
use super::placement::fmt;
use super::tessellation::{body_representation, body_shape, is_closed, is_tessellated, mesh_item, mesh_item_as, styled_item, validate_colour, validate_mesh, Emit};
use super::types::SurfaceColour;

/// Build the product's shape, returning the `IfcProductDefinitionShape` id,
/// or `None` for [`Representation::None`]. A [`Representation::Mapped`] body
/// is built from its type's maps instead (`add_mapped.rs`), a
/// [`Representation::SameAs`] one from its source's (`add_same_as.rs`).
pub(crate) fn product_shape(
    emit: &mut Emit,
    context: u32,
    rep: &Representation,
    colour: Option<&SurfaceColour>,
) -> Result<Option<u32>, String> {
    match body_items(emit, rep)? {
        None => Ok(None),
        Some((items, rep_type)) => body_shape(emit, context, &items, rep_type, colour).map(Some),
    }
}

/// The `Body` `IfcShapeRepresentation` of `rep`, for a type's
/// representation map; `None` for [`Representation::None`].
pub(crate) fn body_representation_of(
    emit: &mut Emit,
    context: u32,
    rep: &Representation,
    colour: Option<&SurfaceColour>,
) -> Result<Option<u32>, String> {
    match body_items(emit, rep)? {
        None => Ok(None),
        Some((items, rep_type)) => body_representation(emit, context, &items, rep_type, colour).map(Some),
    }
}

/// The representation items of `rep` and the `RepresentationType` a shape
/// holding them declares; `None` when it has no geometry of its own.
fn body_items(emit: &mut Emit, rep: &Representation) -> Result<Option<(Vec<u32>, &'static str)>, String> {
    Ok(Some(match rep {
        Representation::None | Representation::Mapped(_) | Representation::SameAs(_) => return Ok(None),
        Representation::Mesh(m) => mesh_item(emit, m).map(|(item, rep_type)| (vec![item], rep_type))?,
        Representation::Meshes(ms) => styled_mesh_items(emit, ms)?,
        Representation::Extrusion(_) | Representation::Extrusions(_) => {
            let solids = rep.extrusions().iter().map(|e| extruded_solid(emit, e)).collect::<Result<_, _>>()?;
            (solids, "SweptSolid")
        }
    }))
}

/// One item per mesh, each followed by its own style. IFC2X3 allows one kind
/// of item per representation, so there one open mesh makes all of them
/// surface models.
fn styled_mesh_items(emit: &mut Emit, meshes: &[StyledMesh]) -> Result<(Vec<u32>, &'static str), String> {
    let closed: Vec<bool> = meshes.iter().map(|m| is_closed(&m.mesh)).collect();
    let all_closed = closed.iter().all(|&c| c);
    let tessellated = is_tessellated(emit.schema);
    let mut items = Vec::with_capacity(meshes.len());
    let mut rep_type = None;
    for (m, closed) in meshes.iter().zip(closed) {
        let (item, kind) = mesh_item_as(emit, &m.mesh, if tessellated { closed } else { all_closed })?;
        if let Some(c) = &m.style {
            styled_item(emit, item, c)?;
        }
        items.push(item);
        rep_type = Some(kind);
    }
    Ok((items, rep_type.ok_or("a representation of meshes needs at least one")?))
}

/// Refuse an empty list, a mesh or colour that cannot be written, and a
/// `style` for the whole beside the meshes' own.
pub(crate) fn validate_meshes(meshes: &[StyledMesh], style: Option<&SurfaceColour>) -> Result<(), String> {
    if meshes.is_empty() {
        return Err("a representation of meshes needs at least one".into());
    }
    if style.is_some() {
        return Err("a representation of meshes takes each mesh's colour, not one for the whole".into());
    }
    for (i, m) in meshes.iter().enumerate() {
        validate_mesh(&m.mesh).and_then(|()| m.style.as_ref().map_or(Ok(()), validate_colour)).map_err(|e| format!("mesh {i}: {e}"))?;
    }
    Ok(())
}

fn extruded_solid(emit: &mut Emit, e: &Extrusion) -> Result<u32, String> {
    let profile = profile(emit, e)?;
    let position = emit.identity_placement()?;
    let [dx, dy, dz] = e.direction;
    let direction = emit.record("IFCDIRECTION", &[("DirectionRatios", format!("({},{},{})", fmt(dx), fmt(dy), fmt(dz)))])?;
    emit.record(
        "IFCEXTRUDEDAREASOLID",
        &[
            ("SweptArea", format!("#{profile}")),
            ("Position", format!("#{position}")),
            ("ExtrudedDirection", format!("#{direction}")),
            ("Depth", fmt(e.depth)),
        ],
    )
}

#[cfg(test)]
#[path = "add_geometry_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "add_meshes_tests.rs"]
mod meshes_tests;
