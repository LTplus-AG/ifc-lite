// SPDX-License-Identifier: MPL-2.0
//! Owned face surface inputs; curve sampling precedes triangle evaluation.
use super::analytic_plan::{CylinderPlan, PlanarPlan, RevolutionPlan};
use super::bspline_plan::BSplinePlan;
use super::{bounds, note_untrimmed_bspline_face, parse_rational_weights};
use crate::{Error, Mesh, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

#[derive(Debug, Clone)]
pub(crate) struct FacePlan {
    geometry: FaceGeometry,
    reverse: bool,
    #[cfg(any(feature = "debug_geometry", feature = "observability"))]
    face_id: u32,
    #[cfg(any(feature = "debug_geometry", feature = "observability"))]
    surface_type: String,
}

#[derive(Debug, Clone)]
pub(super) enum FaceGeometry {
    Empty,
    Planar(PlanarPlan),
    /// A planar face of several disjoint outer-bound regions (#9945), meshed region by region.
    PlanarRegions(Vec<PlanarPlan>),
    BSpline(BSplinePlan),
    Cylinder(CylinderPlan),
    Revolution(RevolutionPlan),
}
impl FaceGeometry {
    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        match self {
            Self::Empty => Ok((Vec::new(), Vec::new())),
            Self::Planar(plan) => plan.evaluate(),
            Self::PlanarRegions(plans) => {
                let (mut positions, mut indices) = (Vec::new(), Vec::new());
                for plan in plans {
                    let (region_positions, region_indices) = plan.evaluate()?;
                    let offset = (positions.len() / 3) as u32;
                    positions.extend(region_positions);
                    indices.extend(region_indices.into_iter().map(|i| i + offset));
                }
                Ok((positions, indices))
            }
            Self::BSpline(plan) => plan.evaluate(),
            Self::Cylinder(plan) => Ok(plan.evaluate()),
            Self::Revolution(plan) => Ok(plan.evaluate()),
        }
    }
}
impl FacePlan {
    #[cfg(any(feature = "debug_geometry", feature = "observability"))]
    pub(crate) fn surface_kind(&self) -> &str {
        &self.surface_type
    }
    pub(crate) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let result = self.geometry.evaluate().map(|(positions, mut indices)| {
            if self.reverse {
                for triangle in indices.chunks_exact_mut(3) {
                    triangle.swap(0, 2);
                }
            }
            (positions, indices)
        });
        #[cfg(any(feature = "debug_geometry", feature = "observability"))]
        if let Ok((ref pos, ref idx)) = result {
            if pos.is_empty() || idx.is_empty() {
                crate::diag::diag_debug!(
                    { face_id = self.face_id, surface = %self.surface_type,
                      verts = pos.len() / 3, indices = idx.len() / 3,
                      "advanced_face: face produced zero triangles" }
                    else {
                        #[cfg(feature = "debug_geometry")]
                        eprintln!("[ifc-lite][advanced_face] face #{} surface={} produced 0 tris (verts={}, idx={})",
                            self.face_id, self.surface_type, pos.len() / 3, idx.len() / 3);
                    }
                );
            }
        }
        result
    }

    /// The face as a closed slab `thickness` thick, centred on it
    /// (`planar_slab`). Only a planar face has one.
    pub(crate) fn evaluate_slab(self, thickness: f64) -> Result<Mesh> {
        match self.geometry {
            FaceGeometry::Empty => Ok(Mesh::new()),
            FaceGeometry::Planar(plan) => plan.evaluate_slab(thickness),
            FaceGeometry::PlanarRegions(plans) => {
                let mut mesh = Mesh::new();
                for plan in plans {
                    mesh.merge(&plan.evaluate_slab(thickness)?);
                }
                Ok(mesh)
            }
            _ => Err(Error::geometry("a structural slab needs a planar face")),
        }
    }
}

pub(crate) fn lower_face(
    face: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Result<FacePlan> {
    // Shell face references were historically read by attribute shape even
    // when their entity class was wrong. Preserve recovery instead of adding
    // a typed-slot owner assertion before the missing-surface error.
    let surface_attr = face
        .get(slot::IfcFaceSurface::FACE_SURFACE.index())
        .ok_or_else(|| Error::geometry("FaceSurface missing FaceSurface".to_string()))?;
    let surface = decoder
        .resolve_ref(surface_attr)?
        .ok_or_else(|| Error::geometry("Failed to resolve FaceSurface".to_string()))?;
    let surface_type = surface.ifc_type.as_str().to_uppercase();
    let rtc = rtc_file_units.unwrap_or((0.0, 0.0, 0.0));
    let (geometry, parameterized) = match surface_type.as_str() {
        "IFCPLANE" => (
            super::surfaces::lower_planar(face, decoder, quality, rtc_file_units)?,
            false,
        ),
        "IFCBSPLINESURFACEWITHKNOTS" | "IFCRATIONALBSPLINESURFACEWITHKNOTS" => {
            // Every B-spline face is admitted first, flat or not, so the flat
            // case refuses exactly what the surface path refuses (#10590).
            let plan = admit_bspline(face, &surface, &surface_type, decoder, quality, rtc)?;
            // A flat B-spline is its plane: triangulate its bounds, as for an
            // `IfcPlane`, rather than the whole untrimmed control patch. The
            // bounds' winding carries the face's sense, so nothing reverses
            // it, and bounds it cannot read refuse the face (`?`) as they
            // refuse a plane face. Bounds with no outer ring trim nothing, so
            // the face keeps the surface's own extent, as a curved one does.
            // Knots the evaluator cannot use keep it a B-spline plan, which
            // draws nothing, as on every B-spline face before.
            let trimmed = if has_bounds(face) && plan.is_evaluable() && plan.is_planar() {
                super::surfaces::lower_planar(face, decoder, quality, rtc_file_units)?
            } else {
                FaceGeometry::Empty
            };
            if matches!(trimmed, FaceGeometry::Empty) {
                note_untrimmed_bspline_face(face);
                (FaceGeometry::BSpline(plan), true)
            } else {
                (trimmed, false)
            }
        }
        "IFCCYLINDRICALSURFACE" => (
            super::surfaces::lower_cylindrical(face, &surface, decoder, quality, rtc)?
                .map_or(FaceGeometry::Empty, FaceGeometry::Cylinder),
            true,
        ),
        "IFCSURFACEOFREVOLUTION" => (
            super::revolution::lower_revolution(face, &surface, decoder, quality, rtc)?,
            true,
        ),
        "IFCSURFACEOFLINEAREXTRUSION"
        | "IFCCONICALSURFACE"
        | "IFCSPHERICALSURFACE"
        | "IFCTOROIDALSURFACE" => (
            super::surfaces::lower_planar(face, decoder, quality, rtc_file_units)?,
            false,
        ),
        _ => {
            crate::diag::diag_debug!(
                { face_id = face.id, surface = %surface_type,
                  "advanced_face: unsupported surface type, emitting empty geometry" }
                else {
                    #[cfg(feature = "debug_geometry")]
                    eprintln!("[ifc-lite][advanced_face] face #{} unsupported surface {}", face.id, surface_type);
                }
            );
            (FaceGeometry::Empty, false)
        }
    };
    Ok(FacePlan {
        geometry,
        reverse: parameterized
            && !face
                .get(slot::IfcFaceSurface::SAME_SENSE.index())
                .and_then(|value| value.as_bool())
                .unwrap_or(true),
        #[cfg(any(feature = "debug_geometry", feature = "observability"))]
        face_id: face.id,
        #[cfg(any(feature = "debug_geometry", feature = "observability"))]
        surface_type,
    })
}

/// A planar structural face (on an `IfcPlane`, or a bare `IfcFace`), one plan
/// per region (`surfaces::lower_planar_regions`). GeometryGym writes bare
/// faces, AxisVM faces of many disjoint outer bounds (#9668).
pub(crate) fn lower_planar_regions(
    face: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Result<Vec<FacePlan>> {
    Ok(super::surfaces::lower_planar_regions(face, decoder, quality, rtc_file_units)?
        .into_iter()
        .map(|geometry| FacePlan {
            geometry,
            reverse: false,
            #[cfg(any(feature = "debug_geometry", feature = "observability"))]
            face_id: face.id,
            #[cfg(any(feature = "debug_geometry", feature = "observability"))]
            surface_type: format!("{} (planar region)", face.ifc_type.as_str().to_uppercase()),
        })
        .collect())
}

/// Whether the face lists any bounds to trim its surface by.
fn has_bounds(face: &DecodedEntity) -> bool {
    face.get(slot::IfcFaceSurface::BOUNDS.index())
        .and_then(|a| a.as_list())
        .is_some_and(|bounds| !bounds.is_empty())
}

/// The face's B-spline surface, admitted by every check the surface path
/// applies (degree, sample-work bound before decoding, control points,
/// weights, knots), with a refusal noted against the face when one fails.
fn admit_bspline(
    face: &DecodedEntity,
    surface: &DecodedEntity,
    surface_type: &str,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<BSplinePlan> {
    bounds::noting_refusal(
        face,
        (|| {
            let weights = if surface_type == "IFCRATIONALBSPLINESURFACEWITHKNOTS" {
                Some(parse_rational_weights(surface)?)
            } else {
                None
            };
            super::bspline_plan::lower_bspline(surface, decoder, weights, quality, rtc)
        })(),
    )
}
