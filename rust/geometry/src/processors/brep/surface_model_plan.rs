// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Ordered owned surface-model faces before triangulation, including the
//! intentional per-face skipping and a terminal collection error. RTC stays
//! f64 until output narrowing.
//!
//! Source admission (loop reads, advanced-face tessellation) runs while
//! lowering, with its refusal reports captured per face. Evaluation replays
//! each face's reports and then triangulates, so the report order is the
//! authored face order, exactly as the single-pass walk produced it.

use super::super::advanced_face::{bounded::is_bounded_surface, note_face_refused};
use super::super::advanced_face::shared_steps::{self, ShellFace};
use super::super::advanced_face::{conform, lower_face, step_bare_strip, FacePlan};
use super::super::diagnostic_capture;
use super::super::helpers::FaceData;
use super::faceted::FacetedBrepProcessor;
use super::super::helpers::PointMemo;
use super::surface_model::{read_simple_face_bounds_memo, trace_capped_face};
use crate::{construction::ConstructionReports, Error, Mesh, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

#[derive(Debug, Clone)]
enum SurfaceFace {
    Simple {
        face_type: IfcType,
        outer: Vec<Point3<f64>>,
        holes: Vec<Vec<Point3<f64>>>,
    },
    /// The advanced face's owned plan, kept for ordered replay.
    Advanced { face_id: u32, plan: FacePlan },
    /// The advanced face's source refusal, kept for ordered replay.
    RefusedAdvanced { face_id: u32, error: String },
}

#[derive(Debug, Clone)]
struct FaceEntry {
    face: Option<SurfaceFace>,
    source_reports: ConstructionReports,
}

impl FaceEntry {
    fn seen(&mut self) -> Option<ShellFace<'_>> {
        match self.face.as_mut()? {
            SurfaceFace::Advanced { plan, .. } => Some(ShellFace::Planned(plan)),
            SurfaceFace::Simple { outer, holes, .. } => Some(ShellFace::Plain { outer, holes }),
            SurfaceFace::RefusedAdvanced { .. } => None,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct SurfaceModelPlan {
    faces: Vec<FaceEntry>,
    shells: Vec<conform::Shell>,
    rtc_file_units: Option<(f64, f64, f64)>,
    // An invalid later collection must still return the original error after
    // earlier admitted faces have had their refusal diagnostics.
    terminal_collection_error: Option<String>,
}

/// Lower a surface model whose attribute 0 lists its face collections.
/// `collection_slot` is the attribute holding the collections; `names` is the (missing-attribute message, collection noun) for errors.
pub(super) fn lower(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
    names: (&str, &str),
    collection_slot: usize,
) -> Result<SurfaceModelPlan> {
    let (missing_attribute, collection_noun) = names;
    let collections = entity
        .get(collection_slot)
        .ok_or_else(|| Error::geometry(missing_attribute.to_string()))?
        .as_list()
        .ok_or_else(|| Error::geometry(format!("Expected {collection_noun} list")))?;
    let mut plan = SurfaceModelPlan {
        faces: Vec::new(),
        shells: Vec::new(),
        rtc_file_units,
        terminal_collection_error: None,
    };
    // Faces of one model share their CartesianPoints; read each once per
    // lowering. Scoped to this call and this decoder (see `PointMemo`).
    let mut points = PointMemo::default();
    for collection_ref in collections {
        let Some(collection_id) = collection_ref.as_entity_ref() else {
            plan.terminal_collection_error =
                Some(format!("Expected entity reference for {collection_noun}"));
            break;
        };
        // Face IDs straight from the collection's raw bytes (attribute 0)
        let Some(face_ids) = decoder.get_entity_ref_list_fast(collection_id) else {
            continue;
        };
        let first = plan.faces.len();
        let round = face_ids.iter().any(|&id| shared_steps::is_on_round_surface(id, decoder));
        let (faces, even) = shared_steps::lower_shell(
            round,
            quality,
            || {
                let mut lower = |&face_id: &u32| {
                    let (face, source_reports) = diagnostic_capture::capture(|| {
                        lower_entry(face_id, decoder, quality, rtc_file_units, &mut points)
                    });
                    FaceEntry { face, source_reports }
                };
                face_ids.iter().map(&mut lower).collect()
            },
            FaceEntry::seen,
        );
        plan.faces.extend(faces);
        if even {
            continue;
        }
        for entry in &mut plan.faces[first..] {
            if let Some(SurfaceFace::Advanced { plan, .. }) = &mut entry.face {
                step_bare_strip(plan, quality);
            }
        }
        let mut advanced = Vec::new();
        for (index, entry) in plan.faces.iter().enumerate().skip(first) {
            if let Some(SurfaceFace::Advanced { face_id, plan }) = &entry.face {
                advanced.push((index, *face_id, plan));
            }
        }
        if let Some(shell) = conform::prepare(&advanced, decoder) {
            plan.shells.push(shell);
        }
    }
    Ok(plan)
}

fn lower_entry(
    face_id: u32,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
    points: &mut PointMemo,
) -> Option<SurfaceFace> {
    // Only the face's type is read from its decode: some exporters use
    // IfcAdvancedFace here, which requires surface processing. A plain
    // `IFCFACE((..))` record is proven an `IfcFace` from its bytes, so the
    // decode (and its allocations) is skipped for it; it would decode to the
    // same type and could not fail.
    let face_type = if decoder.is_plain_face(face_id) {
        IfcType::IfcFace
    } else {
        let face = decoder.decode_by_id(face_id).ok()?;
        let bounded = face.ifc_type == IfcType::IfcFaceSurface
            && face.attr(slot::IfcFaceSurface::FACE_SURFACE)
                .and_then(|value| value.as_entity_ref())
                .and_then(|id| decoder.decode_by_id(id).ok())
                .is_some_and(|surface| is_bounded_surface(&surface.ifc_type));
        if face.ifc_type == IfcType::IfcAdvancedFace || bounded {
            // A capped B-spline curve EDGE (#4901) inside a still-OK face is
            // deliberately NOT drained here: the router owns the single
            // authoritative drain, and the captured report is replayed in order.
            return Some(match lower_face(&face, decoder, quality, rtc_file_units) {
                Ok(plan) => SurfaceFace::Advanced { face_id, plan },
                Err(error) => SurfaceFace::RefusedAdvanced { face_id, error: error.to_string() },
            });
        }
        face.ifc_type
    };
    let bound_ids = decoder.get_entity_ref_list_fast(face_id)?;
    let (outer, holes) = read_simple_face_bounds_memo(&face_type, bound_ids, decoder, points)?;
    let outer = outer.filter(|points| points.len() >= 3)?;
    Some(SurfaceFace::Simple {
        face_type,
        outer,
        holes,
    })
}

impl SurfaceModelPlan {
    /// Eager graph compilation can retain admission reports without emitting
    /// them on the production path before preceding numeric work has run.
    pub(crate) fn source_reports(&self) -> ConstructionReports {
        let mut reports = ConstructionReports::default();
        for entry in &self.faces {
            reports.merge(entry.source_reports.clone());
        }
        reports
    }

    pub(crate) fn evaluate(self) -> Result<Mesh> {
        let mut all_positions = Vec::new();
        let mut all_indices = Vec::new();
        // Only shells with shared sloping cylinder trims need per-face buffers.
        let mut staged = Vec::new();
        if !self.shells.is_empty() {
            staged.resize_with(self.faces.len(), || None);
        }
        let mut append = |positions: Vec<f32>, indices: Vec<u32>| {
            if !positions.is_empty() {
                let base_idx = (all_positions.len() / 3) as u32;
                all_positions.extend(positions);
                all_indices.extend(indices.into_iter().map(|index| base_idx + index));
            }
        };
        for (index, entry) in self.faces.into_iter().enumerate() {
            diagnostic_capture::restore(&entry.source_reports);
            let Some(face) = entry.face else { continue };
            let (positions, indices) = match face {
                SurfaceFace::Simple {
                    face_type,
                    outer,
                    holes,
                } => {
                    // Triangulate through the shared FacetedBrep face
                    // triangulator (tri/quad fast paths, convexity test, and
                    // ear-clipping with hole support).
                    let face_data = FaceData {
                        outer_points: outer,
                        hole_points: holes,
                    };
                    let result = FacetedBrepProcessor::triangulate_face(
                        &face_data,
                        self.rtc_file_units.unwrap_or((0.0, 0.0, 0.0)),
                    );
                    if result.refused {
                        note_face_refused(&face_type);
                    }
                    (result.positions, result.indices)
                }
                SurfaceFace::RefusedAdvanced { face_id, error } => {
                    trace_capped_face(face_id, &error);
                    continue;
                }
                SurfaceFace::Advanced { face_id, plan } => match plan.evaluate() {
                    Ok(result) => result,
                    Err(error) => {
                        trace_capped_face(face_id, &error);
                        continue;
                    }
                },
            };
            match staged.get_mut(index) {
                Some(held) => *held = Some((positions, indices)),
                None => append(positions, indices),
            }
        }
        for shell in self.shells {
            shell.apply(&mut staged);
        }
        for (positions, indices) in staged.into_iter().flatten() {
            append(positions, indices);
        }
        if let Some(error) = self.terminal_collection_error {
            return Err(Error::geometry(error));
        }
        Ok(Mesh {
            positions: all_positions,
            normals: Vec::new(),
            indices: all_indices,
            rtc_applied: self.rtc_file_units.is_some(),
            welded_in_object_frame: false,
            plane_tags: None,
            restored_needles: Vec::new(),
            origin: [0.0; 3],
            instance_meta: None,
            local_bounds: None,
            local_to_world: None,
        })
    }
}

#[cfg(test)]
#[path = "surface_model_plan_tests.rs"]
mod tests;
