/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

#[path = "terrain_constraints.rs"]
mod terrain_constraints;
#[path = "terrain_filter.rs"]
mod terrain_filter;
#[path = "terrain_topology.rs"]
mod terrain_topology;

use self::terrain_constraints::{
    collect_constraints, preflight_constraint_work, CollectedConstraints,
};
use self::terrain_filter::point_is_in_permitted_region;
use self::terrain_topology::{canonical_vertices, ring_edges, TopologyValidationError};
use crate::terrain_validation::{validate_split_elevations, SplitElevationValidationError};
use crate::{
    xml::error, LandXmlCancellation, LandXmlDiagnosticCode as Code, LandXmlError, LandXmlLimits,
    LandXmlSurfaceKind, LandXmlTerrainDiagnostic, LandXmlTerrainDiagnosticCode as TerrainCode,
};
use ifc_lite_geometry::{triangulate_terrain_pslg_with_progress, TerrainCdtError};

fn diagnostic(code: TerrainCode, message: impl Into<String>) -> LandXmlTerrainDiagnostic {
    LandXmlTerrainDiagnostic {
        code,
        message: message.into(),
    }
}

/// One home for what a CDT or work-callback error means for the surface
/// (EDGE-LXMATH-22, #7677). The match is exhaustive, so a new
/// `TerrainCdtError` variant is a compile error here rather than a reachable
/// `unreachable!` that aborts the wasm instance.
fn cdt_outcome(value: TerrainCdtError) -> Result<LandXmlTerrainDiagnostic, LandXmlError> {
    match value {
        TerrainCdtError::IntersectingConstraints => Ok(diagnostic(
            TerrainCode::IntersectingConstraints,
            "terrain constraints intersect or overlap",
        )),
        TerrainCdtError::InvalidInput | TerrainCdtError::ConstraintsUnrecoverable => {
            Ok(diagnostic(
                TerrainCode::DegenerateConstraints,
                "terrain constraints cannot form a valid constrained triangulation",
            ))
        }
        TerrainCdtError::WorkLimitExceeded => Ok(diagnostic(
            TerrainCode::WorkLimitExceeded,
            "terrain constraint work limit exceeded",
        )),
        TerrainCdtError::Cancelled => Err(error(
            Code::Cancelled,
            "LandXML terrain triangulation cancelled",
        )),
    }
}

fn build_constraint_segments(
    constraints: &CollectedConstraints,
    segment_count: usize,
    charge_work: &mut impl FnMut() -> Result<(), TerrainCdtError>,
) -> Result<std::result::Result<Vec<(usize, usize)>, LandXmlTerrainDiagnostic>, LandXmlError> {
    let mut segments = Vec::with_capacity(segment_count);
    for ring in constraints.outer.iter().chain(&constraints.holes) {
        match ring_edges(ring, &constraints.vertices, &mut segments, charge_work) {
            Ok(()) => {}
            Err(TopologyValidationError::Diagnostic(value)) => return Ok(Err(value)),
            Err(TopologyValidationError::Progress(value)) => return Ok(Err(cdt_outcome(value)?)),
        }
    }
    for line in &constraints.breaklines {
        for pair in line.windows(2) {
            if let Err(value) = charge_work() {
                return Ok(Err(cdt_outcome(value)?));
            }
            if pair[0] == pair[1] {
                return Ok(Err(diagnostic(
                    TerrainCode::DegenerateConstraints,
                    "breakline is degenerate",
                )));
            }
            segments.push((pair[0], pair[1]));
        }
    }
    let mut vertex_elevations = Vec::with_capacity(constraints.vertices.len());
    for vertex in &constraints.vertices {
        if let Err(value) = charge_work() {
            return Ok(Err(cdt_outcome(value)?));
        }
        vertex_elevations.push((vertex.northing, vertex.easting, vertex.elevation));
    }
    if let Err(value) = validate_split_elevations(&vertex_elevations, &segments, charge_work) {
        match value {
            SplitElevationValidationError::Diagnostic(value) => return Ok(Err(value)),
            SplitElevationValidationError::Progress(value) => {
                return Ok(Err(cdt_outcome(value)?))
            }
        }
    }
    Ok(Ok(segments))
}

fn collect_generated_faces(
    indices: &[usize],
    points: &[[f64; 2]],
    constraints: &CollectedConstraints,
    limits: &LandXmlLimits,
    seen: (usize, usize),
    charge_work: &mut impl FnMut() -> Result<(), TerrainCdtError>,
) -> Result<std::result::Result<Vec<[String; 3]>, LandXmlTerrainDiagnostic>, LandXmlError> {
    let (faces_seen, references_seen) = seen;
    let mut generated_faces = Vec::new();
    for triangle in indices.chunks_exact(3) {
        if let Err(value) = charge_work() {
            return Ok(Err(cdt_outcome(value)?));
        }
        let [a, b, c] = [triangle[0], triangle[1], triangle[2]];
        let centroid = [
            (points[a][0] + points[b][0] + points[c][0]) / 3.0,
            (points[a][1] + points[b][1] + points[c][1]) / 3.0,
        ];
        match point_is_in_permitted_region(
            centroid,
            &constraints.outer,
            &constraints.holes,
            &constraints.vertices,
            charge_work,
        ) {
            Ok(true) => {}
            Ok(false) => continue,
            Err(value) => return Ok(Err(cdt_outcome(value)?)),
        }
        let next_faces = generated_faces.len() + 1;
        if faces_seen
            .checked_add(next_faces)
            .is_none_or(|faces| faces > limits.max_faces)
            || references_seen
                .checked_add(next_faces.saturating_mul(3))
                .is_none_or(|references| references > limits.max_references)
        {
            return Ok(Err(diagnostic(
                TerrainCode::WorkLimitExceeded,
                "generated face or reference limit exceeded",
            )));
        }
        generated_faces.push([
            constraints.vertices[a].id.clone(),
            constraints.vertices[b].id.clone(),
            constraints.vertices[c].id.clone(),
        ]);
    }
    if generated_faces.is_empty() {
        return Ok(Err(diagnostic(
            TerrainCode::DegenerateConstraints,
            "constraints enclose no terrain area",
        )));
    }
    Ok(Ok(generated_faces))
}

/// Add generated faces only when every source rule can be proven as a PSLG.
/// The surface changes only on success, when the generated points, their ids,
/// the faces and the canonical vertices are committed together. A refusal
/// (`Ok(Some(_))`) or an error leaves it exactly as it was.
pub(super) fn adapt_faceless_tin(
    surface: &mut super::parser::state::SurfaceBuilder,
    limits: &LandXmlLimits,
    cancelled: Option<&dyn LandXmlCancellation>,
    faces_seen: &mut usize,
    references_seen: &mut usize,
    work_seen: &mut usize,
) -> Result<Option<LandXmlTerrainDiagnostic>, LandXmlError> {
    if surface.kind != LandXmlSurfaceKind::Tin || !surface.faces.is_empty() {
        return Ok(None);
    }
    let constraints = match collect_constraints(&*surface, cancelled)? {
        Ok(constraints) => constraints,
        Err(diag) => return Ok(Some(diag)),
    };
    let segment_count = match preflight_constraint_work(&constraints, limits, *work_seen) {
        Ok(segment_count) => segment_count,
        Err(diag) => return Ok(Some(diag)),
    };
    let mut charge_work = || -> Result<(), TerrainCdtError> {
        if cancelled.is_some_and(LandXmlCancellation::is_cancelled) {
            return Err(TerrainCdtError::Cancelled);
        }
        // Preserve close-tag capacity after an optional terrain refusal.
        if work_seen.saturating_add(64) >= limits.max_work {
            return Err(TerrainCdtError::WorkLimitExceeded);
        }
        *work_seen += 1;
        Ok(())
    };
    let segments = match build_constraint_segments(&constraints, segment_count, &mut charge_work)? {
        Ok(segments) => segments,
        Err(diag) => return Ok(Some(diag)),
    };
    let mut points = Vec::with_capacity(constraints.vertices.len());
    for point in &constraints.vertices {
        if let Err(value) = charge_work() {
            return Ok(Some(cdt_outcome(value)?));
        }
        points.push([point.easting, point.northing]);
    }
    let mesh = match triangulate_terrain_pslg_with_progress(&points, &segments, &mut charge_work) {
        Ok(mesh) => mesh,
        Err(value) => return Ok(Some(cdt_outcome(value)?)),
    };
    let generated_faces = match collect_generated_faces(
        &mesh.indices,
        &points,
        &constraints,
        limits,
        (*faces_seen, *references_seen),
        &mut charge_work,
    )? {
        Ok(faces) => faces,
        Err(diag) => return Ok(Some(diag)),
    };
    let generated_references = generated_faces.len().saturating_mul(3);
    *faces_seen += generated_faces.len();
    *references_seen += generated_references;
    surface
        .face_visibility
        .extend(std::iter::repeat_n(true, generated_faces.len()));
    surface.faces.extend(generated_faces);
    surface
        .ids
        .extend(constraints.vertices.iter().map(|vertex| vertex.id.clone()));
    surface.points.extend(constraints.added_points);
    surface.canonical_vertices = canonical_vertices(constraints.vertices);
    Ok(None)
}
