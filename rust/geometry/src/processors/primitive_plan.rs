// SPDX-License-Identifier: MPL-2.0
//! Owned production primitive parameters before router scale and placement.

use crate::{
    extrusion::apply_transform, scale_segments, Error, Mesh, Point2, Point3, Profile2D, ProfileProcessor, Result,
    TessellationQuality, Vector3,
};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Matrix4;

/// Raw IFC file-unit dimensions and optional primitive-local Position.
#[derive(Debug, Clone)]
pub(crate) struct BlockPlan {
    pub dimensions: [f64; 3],
    pub position: Option<Matrix4<f64>>,
}

/// Raw IFC file-unit radius with the production quality's segment counts.
#[derive(Debug, Clone)]
pub(crate) struct SpherePlan {
    pub radius: f64,
    pub slices: usize,
    pub stacks: usize,
    pub position: Option<Matrix4<f64>>,
}

pub(super) fn lower_block(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<BlockPlan> {
    let x = entity
        .real_at(slot::IfcBlock::X_LENGTH)
        .ok_or_else(|| Error::geometry("IfcBlock missing XLength".to_string()))?;
    let y = entity
        .real_at(slot::IfcBlock::Y_LENGTH)
        .ok_or_else(|| Error::geometry("IfcBlock missing YLength".to_string()))?;
    let z = entity
        .real_at(slot::IfcBlock::Z_LENGTH)
        .ok_or_else(|| Error::geometry("IfcBlock missing ZLength".to_string()))?;
    if !(x.is_finite() && y.is_finite() && z.is_finite() && x > 0.0 && y > 0.0 && z > 0.0) {
        return Err(Error::geometry(format!(
            "IfcBlock requires finite positive lengths, got ({}, {}, {})",
            x, y, z
        )));
    }
    let position = primitive_position(entity, decoder)?;
    Ok(BlockPlan {
        dimensions: [x, y, z],
        position,
    })
}

pub(in crate::processors) fn lower_sphere(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<SpherePlan> {
    let radius = entity
        .real_at(slot::IfcSphere::RADIUS)
        .ok_or_else(|| Error::geometry("IfcSphere missing Radius".to_string()))?;
    if !radius.is_finite() || radius <= 0.0 {
        return Err(Error::geometry(format!(
            "IfcSphere requires finite positive radius, got {radius}"
        )));
    }
    let slices = scale_segments(24, 8, 96, quality);
    let stacks = scale_segments(16, 4, 64, quality);
    let position = primitive_position(entity, decoder)?;
    Ok(SpherePlan {
        radius,
        slices,
        stacks,
        position,
    })
}

fn primitive_position(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Option<Matrix4<f64>>> {
    match decoder.resolve_optional(entity, slot::IfcCsgPrimitive3D::POSITION.index())? {
        Some(position) => Ok(Some(
            crate::placement::Axis2Placement::read_3d(&position, decoder)?.matrix(),
        )),
        None => Ok(None),
    }
}

impl BlockPlan {
    pub(crate) fn evaluate(&self) -> Mesh {
        let [x, y, z] = self.dimensions;
        let mut mesh = super::build_axis_aligned_box(x, y, z);
        if let Some(position) = &self.position {
            apply_transform(&mut mesh, position);
        }
        mesh
    }
}

impl SpherePlan {
    pub(crate) fn evaluate(&self) -> Mesh {
        let mut mesh = super::super::sphere::build_uv_sphere(self.radius, self.slices, self.stacks);
        if let Some(position) = &self.position {
            apply_transform(&mut mesh, position);
        }
        mesh
    }
}

pub(super) fn has_base_profile(kind: &IfcType) -> bool {
    matches!(
        kind,
        IfcType::IfcRightCircularCylinder | IfcType::IfcRightCircularCone | IfcType::IfcRectangularPyramid
    )
}

/// RTC sampling and raw-item rebasing must agree on the same local origin.
/// Look through at most one wrapper, never into a boolean operand tree.
pub(crate) fn base_origin(item: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<(f64, f64, f64)> {
    let root;
    let leaf = if item.ifc_type == IfcType::IfcCsgSolid {
        root = decoder
            .decode_by_id(item.ref_at(slot::IfcCsgSolid::TREE_ROOT_EXPRESSION)?)
            .ok()?;
        &root
    } else {
        item
    };
    if !has_base_profile(&leaf.ifc_type) {
        return None;
    }
    let p = primitive_position(leaf, decoder).ok()??;
    Some((p[(0, 3)], p[(1, 3)], p[(2, 3)]))
}

/// A convex base in file units. An absent apex means a straight extrusion.
#[derive(Debug, Clone)]
pub(crate) struct PrimitivePlan {
    base: Profile2D,
    height: f64,
    apex: Option<Point2<f64>>,
    rtc_applied: bool,
    position: Option<Matrix4<f64>>,
}

pub(super) fn lower_primitive(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: Option<(f64, f64, f64)>,
) -> Result<PrimitivePlan> {
    use slot::{IfcRectangularPyramid as Pyramid, IfcRightCircularCone as Cone, IfcRightCircularCylinder as Cylinder};
    let dimension = |attr: slot::Slot<slot::kind::Real>, name: &str| {
        entity
            .real_at(attr)
            .filter(|&v| (v as f32).is_finite() && v as f32 > 0.0)
            .ok_or_else(|| Error::geometry(format!("{} requires a finite positive {name}", entity.ifc_type)))
    };
    let (base, height, apex) = match entity.ifc_type {
        IfcType::IfcRightCircularCylinder => {
            let height = dimension(Cylinder::HEIGHT, "Height")?;
            let r = dimension(Cylinder::RADIUS, "Radius")?;
            (ProfileProcessor::circle_disk(r, quality), height, None)
        }
        IfcType::IfcRightCircularCone => {
            let height = dimension(Cone::HEIGHT, "Height")?;
            let r = dimension(Cone::BOTTOM_RADIUS, "BottomRadius")?;
            (
                ProfileProcessor::circle_disk(r, quality),
                height,
                Some(Point2::origin()),
            )
        }
        IfcType::IfcRectangularPyramid => {
            // #16095: use the IFC2x3 base corner and IFC4 texture axes. IFC4's
            // conflicting Position description refers to a cone.
            let x = dimension(Pyramid::X_LENGTH, "XLength")?;
            let y = dimension(Pyramid::Y_LENGTH, "YLength")?;
            let height = dimension(Pyramid::HEIGHT, "Height")?;
            let base = Profile2D::new(vec![
                Point2::origin(),
                Point2::new(x, 0.0),
                Point2::new(x, y),
                Point2::new(0.0, y),
            ]);
            (base, height, Some(Point2::new(x * 0.5, y * 0.5)))
        }
        _ => return Err(Error::geometry("Expected a profiled CSG primitive")),
    };
    let mut position = primitive_position(entity, decoder)?;
    if let (Some(m), Some((x, y, z))) = (&mut position, rtc) {
        m[(0, 3)] -= x;
        m[(1, 3)] -= y;
        m[(2, 3)] -= z;
    }
    Ok(PrimitivePlan {
        base,
        height,
        apex,
        rtc_applied: rtc.is_some(),
        position,
    })
}

impl PrimitivePlan {
    pub(crate) fn evaluate(&self) -> Result<Mesh> {
        let mut mesh = match self.apex {
            Some(p) => pointed_solid(&self.base.outer, Point3::new(p.x, p.y, self.height)),
            None => crate::extrusion::extrude_profile(&self.base, self.height, None)?,
        };
        if let Some(position) = &self.position {
            apply_transform(&mut mesh, position);
        }
        // A rounded cap ear can go flat while the bolt still has volume.
        // Leave individual triangles to the same cleanup as a circle extrusion.
        let volume = crate::mesh_check::signed_volume(&mesh);
        if !volume.is_finite() || volume == 0.0 {
            return Err(Error::geometry("CSG primitive has no stored volume"));
        }
        mesh.rtc_applied = self.rtc_applied;
        Ok(mesh)
    }
}

// Keep sharp edges by sharing positions but not normals between faces.
// The base is counterclockwise viewed from above, so reverse its fan.
fn pointed_solid(base: &[Point2<f64>], apex: Point3<f64>) -> Mesh {
    let n = base.len();
    let mut mesh = Mesh::with_capacity(4 * n, 6 * n - 6);
    let point = |i: usize| Point3::new(base[i].x, base[i].y, 0.0);
    for i in 0..n {
        mesh.add_vertex(point(i), -Vector3::z());
        if i >= 2 {
            mesh.add_triangle(0, i as u32, i as u32 - 1);
        }
    }
    for i in 0..n {
        let (a, b) = (point(i), point((i + 1) % n));
        let normal = (b - a).cross(&(apex - a)).normalize();
        let first = mesh.vertex_count() as u32;
        for p in [a, b, apex] {
            mesh.add_vertex(p, normal);
        }
        mesh.add_triangle(first, first + 1, first + 2);
    }
    mesh
}

#[cfg(test)]
#[path = "primitive_plan_tests.rs"]
mod tests;
