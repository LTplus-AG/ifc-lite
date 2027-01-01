// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Geometry Processors - P0 implementations
//!
//! High-priority processors for common IFC geometry types.
//! Each sub-module handles a category of geometry processors:
//!
//! - `extrusion`: ExtrudedAreaSolid (most common - extruded profiles)
//! - `tessellated`: TriangulatedFaceSet, PolygonalFaceSet (pre-tessellated meshes)
//! - `brep`: FacetedBrep, FaceBasedSurfaceModel, ShellBasedSurfaceModel (boundary representations)
//! - `surface`: SurfaceOfLinearExtrusion (swept surfaces)
//! - `boolean`: BooleanClippingResult (CSG operations)
//! - `swept`: SweptDiskSolid, RevolvedAreaSolid (swept geometry)
//! - `advanced`: AdvancedBrep (NURBS/B-spline)
//! - `advanced_face`: Shared IfcAdvancedFace processing (B-spline, planar, cylindrical)
//! - `helpers`: Shared parse functions used by multiple processors

mod advanced;
mod advanced_face;
mod bounded_surface;
pub(crate) use bounded_surface::BoundedSurfaceProcessor;
pub(crate) mod advanced_plan;
pub(crate) mod alignment;
pub(crate) mod diagnostic_capture;
pub(crate) mod boolean;
mod brep;
pub(crate) mod csg_primitive;
mod sphere;
pub(crate) mod extrusion;
pub(crate) mod extrusion_frame;
pub(crate) mod extrusion_params;
pub(crate) mod extrusion_tapered;
mod helpers;
pub(crate) mod sectioned;
pub(crate) mod structural_edge;
mod structural_face;
mod structural_member;
pub(crate) mod structural_face_plan;
pub(crate) mod surface;
pub(crate) mod swept;
mod tessellated;
pub(crate) use tessellated::{polygonal_plan, referenced_point_centre, triangulated_plan};
#[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
pub(crate) use tessellated::{read_point_list_f64, PolygonalFaceSetProcessor as PolygonalFaces, SourceTriangles};
pub(crate) use brep::{faceted_plan, SurfaceModelPlan};
pub(crate) use swept::{SurfaceCurveSweepPlan, SweptDiskPlan};
pub mod texture;

#[cfg(test)]
mod tests;

// Re-export all processor types
pub use advanced::{AdvancedBrepProcessor, BSplineSurfaceProcessor};
// Drained by the router once per representation item to report a capped
// B-spline curve edge (#4901); see `advanced_face::bspline_budget`.
pub(crate) use advanced_face::{
    restore_reports, sample_bspline_profile_curve, take_curve_capped, take_face_refused,
};
#[cfg(test)]
pub(crate) use advanced_face::take_untrimmed_bspline_faces;
pub use alignment::IfcAlignmentProcessor;
pub use boolean::BooleanClippingProcessor;
pub use brep::{
    FaceBasedSurfaceModelProcessor, FacetedBrepProcessor, ShellBasedSurfaceModelProcessor,
};
pub use csg_primitive::{BlockProcessor, CsgSolidProcessor};
pub use sphere::SphereProcessor;
pub use extrusion::ExtrudedAreaSolidProcessor;
pub use extrusion_tapered::ExtrudedAreaSolidTaperedProcessor;
pub(crate) use sectioned::{note_line_cuts, take_line_cuts, LineCut};
pub use sectioned::SectionedSolidHorizontalProcessor;
pub use structural_edge::IfcEdgeProcessor;
pub use structural_face::IfcFaceSurfaceProcessor;
pub(crate) use structural_face::MEMBER_FACE_TYPES;
pub(crate) use structural_member::{StructuralMemberItem, StructuralMemberProcessor};
pub use surface::SurfaceOfLinearExtrusionProcessor;
pub use swept::{
    RevolvedAreaSolidProcessor, SurfaceCurveSweptAreaSolidProcessor, SweptDiskSolidProcessor,
};
pub use tessellated::{PolygonalFaceSetProcessor, TriangulatedFaceSetProcessor};
pub use texture::{
    binary_textures_refused, build_texture_index, build_texture_index_with_vertex_lists, embedded_raster_dimensions, MAX_TEXTURE_DIMENSION, ImageTextureRef, MeshTexture, ResolvedTextureMap, TextureAttachment,
    TextureSource,
};
