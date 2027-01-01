// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! CSG primitive processors.
//!
//! Handles `IfcCsgSolid` (the solid-model wrapper around a CSG tree) and the
//! `IfcCsgPrimitive3D` subtypes that can sit at the leaves of that tree.
//! The cylinder, cone and pyramid share a base profile and a placement.

use crate::{BoolFailure, Error, Mesh, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use nalgebra::Point3;

use super::boolean::BooleanClippingProcessor;
use super::sphere::SphereProcessor;
use crate::router::GeometryProcessor;

#[path = "primitive_plan.rs"]
pub(crate) mod plan;

/// `IfcBlock` — axis-aligned box CSG primitive.
///
/// Attributes (inherits `IfcCsgPrimitive3D` → Position):
///   0: Position (`IfcAxis2Placement3D`)
///   1: XLength
///   2: YLength
///   3: ZLength
///
/// The block occupies `(0,0,0) .. (XLength, YLength, ZLength)` in the local
/// placement frame, then is transformed by Position into the enclosing CSG
/// tree's coordinate system.
pub struct BlockProcessor;

impl BlockProcessor {
    pub fn new() -> Self {
        Self
    }

    pub(crate) fn lower(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<plan::BlockPlan> {
        plan::lower_block(entity, decoder)
    }
}

impl Default for BlockProcessor {
    fn default() -> Self {
        Self::new()
    }
}

impl GeometryProcessor for BlockProcessor {
    fn lower_owned(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        _quality: crate::TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>)
        -> Option<crate::Result<crate::program::OwnedConstructor>> {
        use crate::program::constructor::Constructor;
        if rtc_file_units.is_some() { return None; }
        Some(self.lower(entity, decoder).map(|plan| crate::program::OwnedConstructor::new(Constructor::Block(plan))))
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        _quality: TessellationQuality,
    ) -> Result<Mesh> {
        Ok(self.lower(entity, decoder)?.evaluate())
    }

    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcBlock]
    }
}

/// `IfcCsgSolid` — wraps a CSG tree (`TreeRootExpression`, an `IfcCsgSelect`).
///
/// Attribute 0 (`TreeRootExpression`) is either an `IfcBooleanResult` /
/// `IfcBooleanClippingResult` or an `IfcCsgPrimitive3D`. This processor
/// resolves the reference and dispatches it to the matching leaf processor,
/// so callers don't need to know that the geometry was wrapped.
pub struct CsgSolidProcessor {
    /// The boolean recorder of the wrapped CSG tree, carrying the per-build
    /// small-cut skip (see `BooleanClippingProcessor::skip_small_cuts`) so a
    /// CSG tree shares one scoped value. Its failures leave through
    /// [`GeometryProcessor::take_bool_failures`] — i.e. through the router that
    /// owns THIS processor — instead of a thread-local a different router
    /// could drain (#3821).
    recorder: BooleanClippingProcessor,
}

impl CsgSolidProcessor {
    pub fn new() -> Self {
        Self::with_skip_small_cuts(false)
    }

    /// Construct with the per-build small-cut skip forwarded to the boolean
    /// processor at the root of the wrapped CSG tree.
    pub fn with_skip_small_cuts(skip_small_cuts: bool) -> Self {
        Self { recorder: BooleanClippingProcessor::with_skip_small_cuts(skip_small_cuts) }
    }

    /// Drain what the wrapped tree's boolean recorder recorded.
    pub fn take_failures(&self) -> Vec<BoolFailure> {
        self.recorder.take_failures()
    }
}

impl Default for CsgSolidProcessor {
    fn default() -> Self {
        Self::new()
    }
}

pub(crate) fn is_tree_root(kind: &IfcType) -> bool {
    matches!(kind, IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult
        | IfcType::IfcBlock | IfcType::IfcSphere) || plan::has_base_profile(kind)
}

/// Resolve and validate `IfcCsgSolid.TreeRootExpression`.
///
/// Per IFC 4.3 (`TreeRootExpression : IfcCsgSelect`), the root must be an
/// `IfcBooleanResult` or an `IfcCsgPrimitive3D`, NEVER another `IfcCsgSolid`.
/// Reject that case explicitly so a malformed (or adversarial) file with a
/// self-reference cannot recurse. That guard is one hop wide; the operand
/// path threaded through the boolean continuation closes the two-hop
/// CSG -> Boolean -> CSG cycle it cannot see (#2866).
pub(crate) fn resolve_tree_root(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<DecodedEntity> {
    let root_attr = entity
        .attr(slot::IfcCsgSolid::TREE_ROOT_EXPRESSION)
        .ok_or_else(|| Error::geometry("IfcCsgSolid missing TreeRootExpression".to_string()))?;
    let root = decoder
        .resolve_ref(root_attr)?
        .ok_or_else(|| Error::geometry("IfcCsgSolid TreeRootExpression unresolved".to_string()))?;
    match root.ifc_type {
        ref kind if is_tree_root(kind) => Ok(root),
        IfcType::IfcCsgSolid => Err(Error::geometry(
            "IfcCsgSolid TreeRootExpression must be IfcBooleanResult or \
             IfcCsgPrimitive3D, not another IfcCsgSolid (spec violation)"
                .to_string(),
        )),
        other if other.is_subtype_of(IfcType::IfcCsgPrimitive3D) => Err(Error::geometry(format!(
            "Unsupported IfcCsgSolid TreeRootExpression: {}",
            other
        ))),
        other => Err(Error::geometry(format!("Invalid IfcCsgSolid TreeRootExpression: {other}"))),
    }
}

/// Mesh a CSG primitive tree root returned by [`resolve_tree_root`].
pub(crate) fn primitive_root_mesh(
    root: &DecodedEntity,
    decoder: &mut EntityDecoder,
    schema: &IfcSchema,
    quality: TessellationQuality,
) -> Result<Mesh> {
    match root.ifc_type {
        IfcType::IfcBlock => BlockProcessor::new().process(root, decoder, schema, quality),
        IfcType::IfcSphere => SphereProcessor::new().process(root, decoder, schema, quality),
        ref kind if plan::has_base_profile(kind) => plan::lower_primitive(root, decoder, quality, None)?.evaluate(),
        ref other => Err(Error::geometry(format!(
            "Unsupported IfcCsgSolid TreeRootExpression: {other}"
        ))),
    }
}

impl GeometryProcessor for CsgSolidProcessor {
    fn lower_owned(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
        rtc_file_units: Option<(f64, f64, f64)>,
    ) -> Option<Result<crate::program::OwnedConstructor>> {
        use crate::program::{constructor::Constructor, OwnedConstructor};
        // Only unwrap a single leaf here for the item's f64 rebase. Other
        // wrappers keep the boolean continuation, recorder and cycle guards.
        let root;
        let leaf = if entity.ifc_type == IfcType::IfcCsgSolid {
            rtc_file_units?;
            root = resolve_tree_root(entity, decoder).ok()?;
            if !plan::has_base_profile(&root.ifc_type) { return None; }
            &root
        } else {
            entity
        };
        Some(plan::lower_primitive(leaf, decoder, quality, rtc_file_units)
            .map(|plan| OwnedConstructor::new(Constructor::Primitive(plan))))
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: TessellationQuality,
    ) -> Result<Mesh> {
        if plan::has_base_profile(&entity.ifc_type) {
            return plan::lower_primitive(entity, decoder, quality, None)?.evaluate();
        }
        // Top-level entry: the program's continuation from the unguarded CSG
        // hop, drained with this processor's recorder. The router drives the
        // same continuation step by step.
        crate::program::BooleanMachine::new(entity, quality).drain(&self.recorder, decoder).map(|(mesh, _)| mesh)
    }

    fn boolean_recorder(&self) -> Option<&BooleanClippingProcessor> {
        Some(&self.recorder)
    }

    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcCsgSolid, IfcType::IfcRightCircularCylinder,
            IfcType::IfcRightCircularCone, IfcType::IfcRectangularPyramid]
    }

    fn take_bool_failures(&self) -> Vec<BoolFailure> {
        self.take_failures()
    }
}

/// Build an axis-aligned box from `(0,0,0)` to `(x, y, z)` with one flat
/// quad per face. Six faces × 4 unique vertices × 2 triangles = 24 verts /
/// 12 tris. Vertices are duplicated per face so per-face normals stay
/// flat-shaded.
fn build_axis_aligned_box(x: f64, y: f64, z: f64) -> Mesh {
    let mut mesh = Mesh::with_capacity(24, 36);

    // Six faces. Each face lists its four corners in CCW order as seen
    // from outside the box, paired with its outward normal.
    let faces: [([Point3<f64>; 4], Vector3<f64>); 6] = [
        // -Z (bottom): viewed from below, CCW is (0,0,0) → (0,y,0) → (x,y,0) → (x,0,0)
        (
            [
                Point3::new(0.0, 0.0, 0.0),
                Point3::new(0.0, y, 0.0),
                Point3::new(x, y, 0.0),
                Point3::new(x, 0.0, 0.0),
            ],
            Vector3::new(0.0, 0.0, -1.0),
        ),
        // +Z (top)
        (
            [
                Point3::new(0.0, 0.0, z),
                Point3::new(x, 0.0, z),
                Point3::new(x, y, z),
                Point3::new(0.0, y, z),
            ],
            Vector3::new(0.0, 0.0, 1.0),
        ),
        // -Y (front)
        (
            [
                Point3::new(0.0, 0.0, 0.0),
                Point3::new(x, 0.0, 0.0),
                Point3::new(x, 0.0, z),
                Point3::new(0.0, 0.0, z),
            ],
            Vector3::new(0.0, -1.0, 0.0),
        ),
        // +Y (back)
        (
            [
                Point3::new(x, y, 0.0),
                Point3::new(0.0, y, 0.0),
                Point3::new(0.0, y, z),
                Point3::new(x, y, z),
            ],
            Vector3::new(0.0, 1.0, 0.0),
        ),
        // -X (left)
        (
            [
                Point3::new(0.0, y, 0.0),
                Point3::new(0.0, 0.0, 0.0),
                Point3::new(0.0, 0.0, z),
                Point3::new(0.0, y, z),
            ],
            Vector3::new(-1.0, 0.0, 0.0),
        ),
        // +X (right)
        (
            [
                Point3::new(x, 0.0, 0.0),
                Point3::new(x, y, 0.0),
                Point3::new(x, y, z),
                Point3::new(x, 0.0, z),
            ],
            Vector3::new(1.0, 0.0, 0.0),
        ),
    ];

    for (corners, normal) in faces {
        let base = (mesh.positions.len() / 3) as u32;
        for p in &corners {
            mesh.add_vertex(*p, normal);
        }
        mesh.add_triangle(base, base + 1, base + 2);
        mesh.add_triangle(base, base + 2, base + 3);
    }

    mesh
}

#[cfg(test)]
#[path = "csg_primitive_tests.rs"]
mod tests;
