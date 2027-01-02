// SPDX-License-Identifier: MPL-2.0
//! Owned face surface inputs; curve sampling precedes triangle evaluation.
use super::analytic_plan::{CylinderPlan, PlanarPlan, RevolutionPlan};
use super::bspline_plan::BSplinePlan;
use super::bspline_trim::TrimmedBSplinePlan;
use super::extrusion::ExtrusionMesh;
use super::{bounds, note_untrimmed_bspline_face, parse_rational_weights};
use crate::{Error, Mesh, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

#[derive(Debug, Clone)]
pub(crate) struct FacePlan {
    pub(super) geometry: FaceGeometry,
    pub(super) reverse: bool,
    #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
    face_id: u32,
    #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
    surface_type: String,
}

#[derive(Debug, Clone)]
pub(super) enum FaceGeometry {
    Empty,
    /// A face that fills an opening of another one, which has it as a hole now (`openings.rs`).
    Opening,
    Planar(PlanarPlan),
    /// A planar face of several disjoint outer-bound regions (#9945), meshed region by region.
    PlanarRegions(Vec<PlanarPlan>),
    BSpline(BSplinePlan),
    /// A curved B-spline face and its loops, trimmed in parameter space.
    TrimmedBSpline(TrimmedBSplinePlan),
    Cylinder(CylinderPlan),
    Patch(Box<super::parametric::Patch>),
    Revolution(RevolutionPlan),
    /// A round face stepped evenly, whatever its neighbours do.
    Even(super::even_steps::EvenGrid),
    /// A face on a surface of linear extrusion, meshed on that surface.
    Extrusion(ExtrusionMesh),
}
impl FaceGeometry {
    /// One region is a face as before; several are the disjoint outer bounds of one face (#9945).
    pub(super) fn of_plane(mut plans: Vec<PlanarPlan>) -> Self {
        match plans.len() {
            0 => Self::Empty,
            1 => Self::Planar(plans.remove(0)),
            _ => Self::PlanarRegions(plans),
        }
    }

    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        match self {
            Self::Empty | Self::Opening => Ok((Vec::new(), Vec::new())),
            Self::Planar(plan) => plan.evaluate(),
            Self::PlanarRegions(plans) => evaluate_regions(&plans),
            Self::BSpline(plan) => plan.evaluate(),
            Self::TrimmedBSpline(plan) => plan.evaluate(),
            Self::Cylinder(plan) => plan.evaluate(),
            Self::Patch(plan) => plan.evaluate(),
            Self::Revolution(plan) => plan.evaluate(),
            Self::Even(grid) => Ok(grid.evaluate()),
            Self::Extrusion(mesh) => Ok(mesh.evaluate()),
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn evaluate_regions(plans: &[PlanarPlan]) -> Result<(Vec<f32>, Vec<u32>)> {
    let (mut positions, mut indices) = (Vec::new(), Vec::new());
    for plan in plans {
        let (region_positions, region_indices) = plan.evaluate()?;
        let offset = (positions.len() / 3) as u32;
        positions.extend(region_positions);
        indices.extend(region_indices.into_iter().map(|i| i + offset));
    }
    Ok((positions, indices))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn turned((positions, mut indices): (Vec<f32>, Vec<u32>), reverse: bool) -> (Vec<f32>, Vec<u32>) {
    if reverse {
        for triangle in indices.chunks_exact_mut(3) {
            triangle.swap(0, 2);
        }
    }
    (positions, indices)
}

impl FacePlan {
    #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
    pub(crate) fn surface_kind(&self) -> &str {
        &self.surface_type
    }

    /// Whether `openings.rs` made this face a hole of another one.
    pub(in crate::processors) fn is_opening(&self) -> bool {
        matches!(self.geometry, FaceGeometry::Opening)
    }

    /// The triangles of a face on a plane or a cylinder, which stays as it is.
    pub(in crate::processors) fn draw(&self) -> Option<(Vec<f32>, Vec<u32>)> {
        let drawn = match &self.geometry {
            FaceGeometry::Empty | FaceGeometry::Opening => Ok((Vec::new(), Vec::new())),
            FaceGeometry::Planar(plan) => plan.evaluate(),
            FaceGeometry::PlanarRegions(plans) => evaluate_regions(plans),
            FaceGeometry::Cylinder(plan) => plan.evaluate(),
            _ => return None,
        };
        drawn.ok().map(|drawn| turned(drawn, self.reverse))
    }

    pub(crate) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let result = self.geometry.evaluate().map(|drawn| turned(drawn, self.reverse));
        #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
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
            FaceGeometry::Empty | FaceGeometry::Opening => Ok(Mesh::new()),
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
    let (geometry, parameterized, flipped) = lower_surface(face, &surface, &surface_type, decoder, quality, rtc_file_units)?;
    Ok(FacePlan {
        geometry,
        // SameSense is relative to the face's own surface, whose normal a
        // bounded surface may reverse against the basis it is meshed on.
        reverse: parameterized
            && face
                .get(slot::IfcFaceSurface::SAME_SENSE.index())
                .and_then(|value| value.as_bool())
                .unwrap_or(true)
                == flipped,
        #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
        face_id: face.id,
        #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
        surface_type,
    })
}

/// The face's geometry on `surface`, whether its triangles follow the
/// surface's parameterisation (so `SameSense` applies), and whether a bounded
/// surface reverses the normal of the basis the face is meshed on.
fn lower_surface(
    face: &DecodedEntity,
    surface: &DecodedEntity,
    surface_type: &str,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Result<(FaceGeometry, bool, bool)> {
    let rtc = rtc_file_units.unwrap_or((0.0, 0.0, 0.0));
    let (geometry, parameterized) = match surface_type {
        // The face's own loops bound it. On an elementary curved basis they
        // are projected into its parameters and the sheet follows the basis
        // normal, so SameSense applies as on a curved face directly on its
        // surface; on any other basis the face meshes as a face directly on
        // it does. A basis that is itself bounded is not unwrapped again.
        "IFCCURVEBOUNDEDPLANE" | "IFCCURVEBOUNDEDSURFACE" | "IFCRECTANGULARTRIMMEDSURFACE" => {
            let Some(basis) = bounds::noting_refusal(face, super::bounded::face_basis(surface, decoder))? else {
                return Ok((FaceGeometry::Empty, false, false));
            };
            let elementary = super::bounded::lower_elementary_face(face, &basis, decoder, quality, rtc);
            if let Some(geometry) = bounds::noting_refusal(face, elementary)? {
                return Ok((geometry, true, basis.flipped()));
            }
            let basis_type = basis.surface.ifc_type.as_str().to_uppercase();
            let (geometry, parameterized, _) =
                lower_surface(face, &basis.surface, &basis_type, decoder, quality, rtc_file_units)?;
            return Ok((geometry, parameterized, basis.flipped()));
        }
        "IFCPLANE" => (
            super::surfaces::lower_planar(face, decoder, quality, rtc_file_units)?,
            false,
        ),
        "IFCBSPLINESURFACEWITHKNOTS" | "IFCRATIONALBSPLINESURFACEWITHKNOTS" => {
            // Every B-spline face is admitted first, flat or not, so the flat
            // case refuses exactly what the surface path refuses (#10590).
            let plan = admit_bspline(face, surface, surface_type, decoder, quality, rtc)?;
            // A flat B-spline is its plane: triangulate its bounds, as for an
            // `IfcPlane`, rather than the whole untrimmed control patch. The
            // bounds' winding carries the face's sense, so nothing reverses
            // it, and bounds it cannot read refuse the face (`?`) as they
            // refuse a plane face. Bounds with no outer ring trim nothing, so
            // the face keeps the surface's own extent.
            // Knots the evaluator cannot use keep it a B-spline plan, which
            // draws nothing, as on every B-spline face before.
            let bound_count = bound_count(face);
            let planar = bound_count > 0 && plan.is_evaluable() && plan.is_planar();
            let trimmed = if planar {
                super::surfaces::lower_planar(face, decoder, quality, rtc_file_units)?
            } else {
                FaceGeometry::Empty
            };
            if !matches!(trimmed, FaceGeometry::Empty) {
                (trimmed, false)
            } else if bound_count > 0 && plan.is_evaluable() && !planar {
                // A curved face is trimmed in its surface's parameter space
                // (`bspline_trim.rs`). Its loops are read as a plane face's
                // are, so loops that do not read refuse it the same way.
                let rings = super::bounds::face_regions(face, decoder, quality)?
                    .into_iter()
                    .flat_map(|region| region.outer.into_iter().chain(region.holes))
                    .map(|ring| ring.into_iter().map(|p| Point3::new(p.x - rtc.0, p.y - rtc.1, p.z - rtc.2)).collect())
                    .collect();
                let plan = TrimmedBSplinePlan { surface: plan, rings, face_id: face.id, bound_count };
                (FaceGeometry::TrimmedBSpline(plan), true)
            } else {
                note_untrimmed_bspline_face(face.id, bound_count);
                (FaceGeometry::BSpline(plan), true)
            }
        }
        "IFCCYLINDRICALSURFACE" => (
            super::surfaces::lower_cylindrical(face, surface, decoder, quality, rtc)?
                .map_or(FaceGeometry::Empty, FaceGeometry::Cylinder),
            true,
        ),
        "IFCSURFACEOFREVOLUTION" => (
            super::revolution::lower_revolution(face, surface, decoder, quality, rtc)?,
            true,
        ),
        // Curved along its swept curve, or the planar boundary when the
        // curve or loops cannot be placed. Either way the loops' winding
        // carries the face's sense, so nothing reverses it.
        "IFCSURFACEOFLINEAREXTRUSION" => (
            match super::extrusion::lower_extrusion(face, surface, decoder, quality, rtc)? {
                Some(mesh) => FaceGeometry::Extrusion(mesh),
                None => super::surfaces::lower_planar(face, decoder, quality, rtc_file_units)?,
            },
            false,
        ),
        "IFCCONICALSURFACE"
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
    Ok((geometry, parameterized, false))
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
            #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
            face_id: face.id,
            #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
            surface_type: format!("{} (planar region)", face.ifc_type.as_str().to_uppercase()),
        })
        .collect())
}

/// How many bounds the face lists to trim its surface by.
fn bound_count(face: &DecodedEntity) -> usize {
    face.get(slot::IfcFaceSurface::BOUNDS.index())
        .and_then(|a| a.as_list())
        .map_or(0, <[_]>::len)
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

pub(in crate::processors) fn lower_bounded_item(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<FacePlan> {
    Ok(FacePlan {
        geometry: super::bounded::lower_item_geometry(surface, decoder, quality, rtc)?,
        reverse: false,
        #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
        face_id: surface.id,
        #[cfg(any(feature = "observability", all(feature = "debug_geometry", not(all(target_arch = "wasm32", target_os = "unknown")))))]
        surface_type: surface.ifc_type.as_str().to_owned(),
    })
}
