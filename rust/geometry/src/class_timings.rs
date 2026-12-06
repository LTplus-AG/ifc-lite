// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opt-in per-geometry-class CPU timing and count telemetry (`class_timings` feature).
//! Compiled out completely in default builds (zero cost).

use ifc_lite_core::IfcType;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(usize)]
pub enum GeomClass {
    Extrusion = 0, TaperedExtrusion = 1, Revolved = 2, SweptDisk = 3, SweptArea = 4,
    Block = 5, Sphere = 6, Triangles = 7, Polygons = 8, FacetedBrep = 9,
    SectionedSolid = 10, AdvancedBrep = 11, BSplineSurface = 12, SurfaceModel = 13,
    Alignment = 14, Edge = 15, FaceSurface = 16, LinearExtrusionSurface = 17,
    Boolean = 18, Empty = 19, Other = 20,
}

pub const GEOM_CLASS_COUNT: usize = 21;

impl GeomClass {
    pub const ALL: [Self; GEOM_CLASS_COUNT] = [
        Self::Extrusion, Self::TaperedExtrusion, Self::Revolved, Self::SweptDisk, Self::SweptArea,
        Self::Block, Self::Sphere, Self::Triangles, Self::Polygons, Self::FacetedBrep,
        Self::SectionedSolid, Self::AdvancedBrep, Self::BSplineSurface, Self::SurfaceModel,
        Self::Alignment, Self::Edge, Self::FaceSurface, Self::LinearExtrusionSurface,
        Self::Boolean, Self::Empty, Self::Other,
    ];

    pub const fn name(self) -> &'static str {
        match self {
            Self::Extrusion => "IfcExtrudedAreaSolid",
            Self::TaperedExtrusion => "IfcExtrudedAreaSolidTapered",
            Self::Revolved => "IfcRevolvedAreaSolid",
            Self::SweptDisk => "IfcSweptDiskSolid",
            Self::SweptArea => "IfcSurfaceCurveSweptAreaSolid",
            Self::Block => "IfcBlock",
            Self::Sphere => "IfcSphere",
            Self::Triangles => "IfcTriangulatedFaceSet",
            Self::Polygons => "IfcPolygonalFaceSet",
            Self::FacetedBrep => "IfcFacetedBrep",
            Self::SectionedSolid => "IfcSectionedSolidHorizontal",
            Self::AdvancedBrep => "IfcAdvancedBrep",
            Self::BSplineSurface => "IfcBSplineSurface",
            Self::SurfaceModel => "SurfaceModel",
            Self::Alignment => "IfcAlignment",
            Self::Edge => "IfcEdge",
            Self::FaceSurface => "IfcFaceSurface",
            Self::LinearExtrusionSurface => "IfcSurfaceOfLinearExtrusion",
            Self::Boolean => "IfcBooleanClippingResult",
            Self::Empty => "Empty",
            Self::Other => "Other",
        }
    }

    pub fn from_ifc_type(ty: &IfcType) -> Self {
        match ty {
            IfcType::IfcExtrudedAreaSolid => Self::Extrusion,
            IfcType::IfcExtrudedAreaSolidTapered => Self::TaperedExtrusion,
            IfcType::IfcRevolvedAreaSolid | IfcType::IfcRevolvedAreaSolidTapered => Self::Revolved,
            IfcType::IfcSweptDiskSolid | IfcType::IfcSweptDiskSolidPolygonal => Self::SweptDisk,
            IfcType::IfcSurfaceCurveSweptAreaSolid | IfcType::IfcFixedReferenceSweptAreaSolid => Self::SweptArea,
            IfcType::IfcBlock | IfcType::IfcRightCircularCylinder | IfcType::IfcRightCircularCone
            | IfcType::IfcRectangularPyramid => Self::Block,
            IfcType::IfcSphere => Self::Sphere,
            IfcType::IfcTriangulatedFaceSet | IfcType::IfcTriangulatedIrregularNetwork => Self::Triangles,
            IfcType::IfcPolygonalFaceSet => Self::Polygons,
            IfcType::IfcFacetedBrep | IfcType::IfcFacetedBrepWithVoids => Self::FacetedBrep,
            IfcType::IfcSectionedSolidHorizontal | IfcType::IfcSectionedSpine => Self::SectionedSolid,
            IfcType::IfcAdvancedBrep | IfcType::IfcAdvancedBrepWithVoids => Self::AdvancedBrep,
            IfcType::IfcBSplineSurfaceWithKnots | IfcType::IfcRationalBSplineSurfaceWithKnots => Self::BSplineSurface,
            IfcType::IfcFaceBasedSurfaceModel | IfcType::IfcShellBasedSurfaceModel => Self::SurfaceModel,
            IfcType::IfcAlignment => Self::Alignment,
            IfcType::IfcEdge | IfcType::IfcEdgeCurve => Self::Edge,
            IfcType::IfcFaceSurface | IfcType::IfcAdvancedFace => Self::FaceSurface,
            IfcType::IfcSurfaceOfLinearExtrusion => Self::LinearExtrusionSurface,
            IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult | IfcType::IfcCsgSolid => Self::Boolean,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(usize)]
pub enum ProfileKind {
    Rectangle = 0, RectangleHollow = 1, RoundedRectangle = 2, Circle = 3, CircleHollow = 4,
    Ellipse = 5, IShape = 6, AsymmetricIShape = 7, LShape = 8, TShape = 9,
    UShape = 10, CShape = 11, ZShape = 12, Trapezium = 13, ArbitraryClosed = 14,
    ArbitraryWithVoids = 15, Composite = 16, Derived = 17, Mirrored = 18, Other = 19,
}

pub const PROFILE_KIND_COUNT: usize = 20;

impl ProfileKind {
    pub const ALL: [Self; PROFILE_KIND_COUNT] = [
        Self::Rectangle, Self::RectangleHollow, Self::RoundedRectangle, Self::Circle, Self::CircleHollow,
        Self::Ellipse, Self::IShape, Self::AsymmetricIShape, Self::LShape, Self::TShape,
        Self::UShape, Self::CShape, Self::ZShape, Self::Trapezium, Self::ArbitraryClosed,
        Self::ArbitraryWithVoids, Self::Composite, Self::Derived, Self::Mirrored, Self::Other,
    ];

    pub const fn name(self) -> &'static str {
        match self {
            Self::Rectangle => "IfcRectangleProfileDef",
            Self::RectangleHollow => "IfcRectangleHollowProfileDef",
            Self::RoundedRectangle => "IfcRoundedRectangleProfileDef",
            Self::Circle => "IfcCircleProfileDef",
            Self::CircleHollow => "IfcCircleHollowProfileDef",
            Self::Ellipse => "IfcEllipseProfileDef",
            Self::IShape => "IfcIShapeProfileDef",
            Self::AsymmetricIShape => "IfcAsymmetricIShapeProfileDef",
            Self::LShape => "IfcLShapeProfileDef",
            Self::TShape => "IfcTShapeProfileDef",
            Self::UShape => "IfcUShapeProfileDef",
            Self::CShape => "IfcCShapeProfileDef",
            Self::ZShape => "IfcZShapeProfileDef",
            Self::Trapezium => "IfcTrapeziumProfileDef",
            Self::ArbitraryClosed => "IfcArbitraryClosedProfileDef",
            Self::ArbitraryWithVoids => "IfcArbitraryProfileDefWithVoids",
            Self::Composite => "IfcCompositeProfileDef",
            Self::Derived => "IfcDerivedProfileDef",
            Self::Mirrored => "IfcMirroredProfileDef",
            Self::Other => "OtherProfile",
        }
    }

    pub fn from_ifc_type(ty: &IfcType) -> Self {
        match ty {
            IfcType::IfcRectangleProfileDef => Self::Rectangle,
            IfcType::IfcRectangleHollowProfileDef => Self::RectangleHollow,
            IfcType::IfcRoundedRectangleProfileDef => Self::RoundedRectangle,
            IfcType::IfcCircleProfileDef => Self::Circle,
            IfcType::IfcCircleHollowProfileDef => Self::CircleHollow,
            IfcType::IfcEllipseProfileDef => Self::Ellipse,
            IfcType::IfcIShapeProfileDef => Self::IShape,
            IfcType::IfcAsymmetricIShapeProfileDef => Self::AsymmetricIShape,
            IfcType::IfcLShapeProfileDef => Self::LShape,
            IfcType::IfcTShapeProfileDef => Self::TShape,
            IfcType::IfcUShapeProfileDef => Self::UShape,
            IfcType::IfcCShapeProfileDef => Self::CShape,
            IfcType::IfcZShapeProfileDef => Self::ZShape,
            IfcType::IfcTrapeziumProfileDef => Self::Trapezium,
            IfcType::IfcArbitraryClosedProfileDef => Self::ArbitraryClosed,
            IfcType::IfcArbitraryProfileDefWithVoids => Self::ArbitraryWithVoids,
            IfcType::IfcCompositeProfileDef => Self::Composite,
            IfcType::IfcDerivedProfileDef => Self::Derived,
            IfcType::IfcMirroredProfileDef => Self::Mirrored,
            _ => Self::Other,
        }
    }
}

struct AtomicClassCounters {
    lower_count: AtomicU64, lower_ns: AtomicU64, eval_count: AtomicU64, eval_ns: AtomicU64,
    vertices: AtomicU64, triangles: AtomicU64, bool_op_count: AtomicU64, bool_op_ns: AtomicU64,
    bool_op_tris: AtomicU64,
}
impl AtomicClassCounters {
    const fn new() -> Self {
        Self {
            lower_count: AtomicU64::new(0), lower_ns: AtomicU64::new(0), eval_count: AtomicU64::new(0),
            eval_ns: AtomicU64::new(0), vertices: AtomicU64::new(0), triangles: AtomicU64::new(0),
            bool_op_count: AtomicU64::new(0), bool_op_ns: AtomicU64::new(0), bool_op_tris: AtomicU64::new(0),
        }
    }
}

struct AtomicProfileCounters {
    count: AtomicU64, profile_ns: AtomicU64, params_ns: AtomicU64, eval_ns: AtomicU64,
    vertices: AtomicU64, triangles: AtomicU64,
}
impl AtomicProfileCounters {
    const fn new() -> Self {
        Self {
            count: AtomicU64::new(0), profile_ns: AtomicU64::new(0), params_ns: AtomicU64::new(0),
            eval_ns: AtomicU64::new(0), vertices: AtomicU64::new(0), triangles: AtomicU64::new(0),
        }
    }
}

static CLASSES: [AtomicClassCounters; GEOM_CLASS_COUNT] =
    [const { AtomicClassCounters::new() }; GEOM_CLASS_COUNT];
static PROFILES: [AtomicProfileCounters; PROFILE_KIND_COUNT] =
    [const { AtomicProfileCounters::new() }; PROFILE_KIND_COUNT];
static SCALARS: [AtomicU64; 15] = [const { AtomicU64::new(0) }; 15];
const S_CACHE_HITS: usize = 0;
const S_CACHE_MISSES: usize = 1;
const S_CACHE_ADMIT_NS: usize = 2;
const S_CACHE_HASH_NS: usize = 3;
const S_BOOL_SRC_NS: usize = 4;
const S_BOOL_NUM_NS: usize = 5;
const S_VOID_CUT_CNT: usize = 6;
const S_VOID_CUT_NS: usize = 7;
const S_VOID_CLEAN_NS: usize = 8;
const S_HYGIENE_NS: usize = 9;
const S_PLACE_NS: usize = 10;
const S_WELD_NS: usize = 11;
const S_NORMALS_NS: usize = 12;
const S_DEGEN_NS: usize = 13;
const S_BUILD_MESH_NS: usize = 14;

#[derive(Debug, Clone, Default)]
pub struct ClassStats {
    pub lower_count: u64, pub lower_ns: u64, pub eval_count: u64, pub eval_ns: u64,
    pub vertices: u64, pub triangles: u64, pub bool_op_count: u64, pub bool_op_ns: u64,
    pub bool_op_tris: u64,
}

#[derive(Debug, Clone, Default)]
pub struct ProfileStats {
    pub count: u64, pub profile_ns: u64, pub params_ns: u64, pub eval_ns: u64,
    pub vertices: u64, pub triangles: u64,
}

#[derive(Debug, Clone)]
pub struct ClassTimingsSnapshot {
    pub classes: Vec<(GeomClass, ClassStats)>,
    pub profiles: Vec<(ProfileKind, ProfileStats)>,
    pub cache_hits: u64, pub cache_misses: u64, pub cache_admit_ns: u64, pub cache_hash_ns: u64,
    pub bool_source_ns: u64, pub bool_num_ns: u64, pub void_cut_count: u64, pub void_cut_ns: u64,
    pub void_clean_ns: u64, pub hygiene_ns: u64, pub place_ns: u64,
    pub weld_ns: u64, pub normals_ns: u64, pub degen_ns: u64, pub build_mesh_ns: u64,
}

pub fn reset() {
    for c in &CLASSES {
        for a in [&c.lower_count, &c.lower_ns, &c.eval_count, &c.eval_ns, &c.vertices,
            &c.triangles, &c.bool_op_count, &c.bool_op_ns, &c.bool_op_tris] {
            a.store(0, Ordering::Relaxed);
        }
    }
    for p in &PROFILES {
        for a in [&p.count, &p.profile_ns, &p.params_ns, &p.eval_ns, &p.vertices, &p.triangles] {
            a.store(0, Ordering::Relaxed);
        }
    }
    for s in &SCALARS { s.store(0, Ordering::Relaxed); }
}

pub fn snapshot() -> ClassTimingsSnapshot {
    let classes = GeomClass::ALL.iter().map(|&cls| {
        let c = &CLASSES[cls as usize];
        (cls, ClassStats {
            lower_count: c.lower_count.load(Ordering::Relaxed),
            lower_ns: c.lower_ns.load(Ordering::Relaxed),
            eval_count: c.eval_count.load(Ordering::Relaxed),
            eval_ns: c.eval_ns.load(Ordering::Relaxed),
            vertices: c.vertices.load(Ordering::Relaxed),
            triangles: c.triangles.load(Ordering::Relaxed),
            bool_op_count: c.bool_op_count.load(Ordering::Relaxed),
            bool_op_ns: c.bool_op_ns.load(Ordering::Relaxed),
            bool_op_tris: c.bool_op_tris.load(Ordering::Relaxed),
        })
    }).collect();
    let profiles = ProfileKind::ALL.iter().map(|&pk| {
        let p = &PROFILES[pk as usize];
        (pk, ProfileStats {
            count: p.count.load(Ordering::Relaxed),
            profile_ns: p.profile_ns.load(Ordering::Relaxed),
            params_ns: p.params_ns.load(Ordering::Relaxed),
            eval_ns: p.eval_ns.load(Ordering::Relaxed),
            vertices: p.vertices.load(Ordering::Relaxed),
            triangles: p.triangles.load(Ordering::Relaxed),
        })
    }).collect();
    let ld = |i: usize| SCALARS[i].load(Ordering::Relaxed);
    ClassTimingsSnapshot {
        classes, profiles,
        cache_hits: ld(S_CACHE_HITS), cache_misses: ld(S_CACHE_MISSES),
        cache_admit_ns: ld(S_CACHE_ADMIT_NS), cache_hash_ns: ld(S_CACHE_HASH_NS),
        bool_source_ns: ld(S_BOOL_SRC_NS), bool_num_ns: ld(S_BOOL_NUM_NS),
        void_cut_count: ld(S_VOID_CUT_CNT), void_cut_ns: ld(S_VOID_CUT_NS),
        void_clean_ns: ld(S_VOID_CLEAN_NS), hygiene_ns: ld(S_HYGIENE_NS), place_ns: ld(S_PLACE_NS),
        weld_ns: ld(S_WELD_NS), normals_ns: ld(S_NORMALS_NS),
        degen_ns: ld(S_DEGEN_NS), build_mesh_ns: ld(S_BUILD_MESH_NS),
    }
}

pub(crate) fn record_lower(cls: GeomClass, ns: u64) {
    let c = &CLASSES[cls as usize];
    c.lower_count.fetch_add(1, Ordering::Relaxed);
    c.lower_ns.fetch_add(ns, Ordering::Relaxed);
}
pub(crate) fn record_eval(cls: GeomClass, ns: u64, verts: u64, tris: u64) {
    let c = &CLASSES[cls as usize];
    c.eval_count.fetch_add(1, Ordering::Relaxed);
    c.eval_ns.fetch_add(ns, Ordering::Relaxed);
    c.vertices.fetch_add(verts, Ordering::Relaxed);
    c.triangles.fetch_add(tris, Ordering::Relaxed);
}
pub(crate) fn record_bool_operand(cls: GeomClass, ns: u64, tris: u64) {
    let c = &CLASSES[cls as usize];
    c.bool_op_count.fetch_add(1, Ordering::Relaxed);
    c.bool_op_ns.fetch_add(ns, Ordering::Relaxed);
    c.bool_op_tris.fetch_add(tris, Ordering::Relaxed);
}
pub(crate) fn record_profile_lower(kind: ProfileKind, profile_ns: u64, params_ns: u64) {
    let p = &PROFILES[kind as usize];
    p.count.fetch_add(1, Ordering::Relaxed);
    p.profile_ns.fetch_add(profile_ns, Ordering::Relaxed);
    p.params_ns.fetch_add(params_ns, Ordering::Relaxed);
}
pub(crate) fn record_profile_eval(kind: ProfileKind, eval_ns: u64, verts: u64, tris: u64) {
    let p = &PROFILES[kind as usize];
    p.eval_ns.fetch_add(eval_ns, Ordering::Relaxed);
    p.vertices.fetch_add(verts, Ordering::Relaxed);
    p.triangles.fetch_add(tris, Ordering::Relaxed);
}
pub(crate) fn record_cache_admit(hit: bool, ns: u64) {
    SCALARS[if hit { S_CACHE_HITS } else { S_CACHE_MISSES }].fetch_add(1, Ordering::Relaxed);
    SCALARS[S_CACHE_ADMIT_NS].fetch_add(ns, Ordering::Relaxed);
}
pub(crate) fn record_cache_hash(ns: u64) { SCALARS[S_CACHE_HASH_NS].fetch_add(ns, Ordering::Relaxed); }
pub(crate) fn record_bool_step(num: bool, ns: u64) {
    SCALARS[if num { S_BOOL_NUM_NS } else { S_BOOL_SRC_NS }].fetch_add(ns, Ordering::Relaxed);
}
pub(crate) fn record_void_cut(ns: u64) {
    SCALARS[S_VOID_CUT_CNT].fetch_add(1, Ordering::Relaxed);
    SCALARS[S_VOID_CUT_NS].fetch_add(ns, Ordering::Relaxed);
}
pub(crate) fn record_void_clean(ns: u64) { SCALARS[S_VOID_CLEAN_NS].fetch_add(ns, Ordering::Relaxed); }
pub(crate) fn record_hygiene(ns: u64) { SCALARS[S_HYGIENE_NS].fetch_add(ns, Ordering::Relaxed); }
pub(crate) fn record_place(ns: u64) { SCALARS[S_PLACE_NS].fetch_add(ns, Ordering::Relaxed); }
pub fn record_weld(ns: u64) { SCALARS[S_WELD_NS].fetch_add(ns, Ordering::Relaxed); }
pub fn record_normals(ns: u64) { SCALARS[S_NORMALS_NS].fetch_add(ns, Ordering::Relaxed); }
pub fn record_degen(ns: u64) { SCALARS[S_DEGEN_NS].fetch_add(ns, Ordering::Relaxed); }
pub fn record_build_mesh(ns: u64) { SCALARS[S_BUILD_MESH_NS].fetch_add(ns, Ordering::Relaxed); }
