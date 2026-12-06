// SPDX-License-Identifier: MPL-2.0
//! Common owned payloads used by reached production and optional construction graphs.
use crate::processors::{csg_primitive::plan::{BlockPlan, SpherePlan},
    extrusion::plan::ExtrusionPlan, extrusion_tapered::plan::TaperedExtrusionPlan,
    swept::RevolvedPlan, SweptDiskPlan, SurfaceCurveSweepPlan,
    polygonal_plan::PolygonalFaceSetPlan, triangulated_plan::TriangulatedFaceSetPlan};
use crate::processors::{faceted_plan::FacetedBrepPlan,
    advanced_plan::{AdvancedBrepPlan, BSplineSurfacePlan},
    structural_face_plan::StructuralFacePlan, structural_edge::EdgePlan,
    SurfaceModelPlan, sectioned::plan::SectionedPlan,
    alignment::plan::AlignmentPlan, surface::plan::LinearExtrusionSurfacePlan};

#[derive(Debug, Clone)]
pub(crate) enum Constructor {
    Empty,
    Extrusion(ExtrusionPlan),
    TaperedExtrusion(TaperedExtrusionPlan),
    Revolved(RevolvedPlan),
    SweptDisk(SweptDiskPlan),
    SweptArea(SurfaceCurveSweepPlan),
    Block(BlockPlan),
    Sphere(SpherePlan),
    Triangles(TriangulatedFaceSetPlan),
    Polygons(PolygonalFaceSetPlan),
    FacetedBrep(FacetedBrepPlan),
    SectionedSolid(SectionedPlan),
    AdvancedBrep(AdvancedBrepPlan),
    BSplineSurface(BSplineSurfacePlan),
    SurfaceModel(SurfaceModelPlan),
    Alignment(AlignmentPlan),
    Edge(EdgePlan),
    FaceSurface(StructuralFacePlan),
    LinearExtrusionSurface(LinearExtrusionSurfacePlan),
}

#[cfg(feature = "class_timings")]
impl Constructor {
    pub(crate) fn geom_class(&self) -> crate::class_timings::GeomClass {
        use crate::class_timings::GeomClass;
        match self {
            Self::Empty => GeomClass::Empty,
            Self::Extrusion(_) => GeomClass::Extrusion,
            Self::TaperedExtrusion(_) => GeomClass::TaperedExtrusion,
            Self::Revolved(_) => GeomClass::Revolved,
            Self::SweptDisk(_) => GeomClass::SweptDisk,
            Self::SweptArea(_) => GeomClass::SweptArea,
            Self::Block(_) => GeomClass::Block,
            Self::Sphere(_) => GeomClass::Sphere,
            Self::Triangles(_) => GeomClass::Triangles,
            Self::Polygons(_) => GeomClass::Polygons,
            Self::FacetedBrep(_) => GeomClass::FacetedBrep,
            Self::SectionedSolid(_) => GeomClass::SectionedSolid,
            Self::AdvancedBrep(_) => GeomClass::AdvancedBrep,
            Self::BSplineSurface(_) => GeomClass::BSplineSurface,
            Self::SurfaceModel(_) => GeomClass::SurfaceModel,
            Self::Alignment(_) => GeomClass::Alignment,
            Self::Edge(_) => GeomClass::Edge,
            Self::FaceSurface(_) => GeomClass::FaceSurface,
            Self::LinearExtrusionSurface(_) => GeomClass::LinearExtrusionSurface,
        }
    }
}
