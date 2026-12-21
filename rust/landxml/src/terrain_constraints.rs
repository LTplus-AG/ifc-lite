/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Constraint collection and preprocessing budget checks for faceless TIN synthesis.

use super::terrain_topology::{
    add_vertex, line_vertices, terrain_work_fits, CandidateVertex, Vertex,
};
use crate::{
    xml::error, LandXmlCancellation, LandXmlDiagnosticCode as Code, LandXmlError, LandXmlLimits,
    LandXmlPoint, LandXmlTerrainDiagnostic, LandXmlTerrainDiagnosticCode as TerrainCode,
};

pub(super) struct CollectedConstraints {
    pub(super) vertices: Vec<Vertex>,
    pub(super) outer: Vec<Vec<usize>>,
    pub(super) holes: Vec<Vec<usize>>,
    pub(super) breaklines: Vec<Vec<usize>>,
    /// Points generated from source data and constraint lines. They join the
    /// surface only together with the generated faces, so a refused synthesis
    /// leaves the surface exactly as authored.
    pub(super) added_points: Vec<LandXmlPoint>,
}

fn diagnostic(code: TerrainCode, message: impl Into<String>) -> LandXmlTerrainDiagnostic {
    LandXmlTerrainDiagnostic {
        code,
        message: message.into(),
    }
}

fn check_cancelled(cancelled: Option<&dyn LandXmlCancellation>) -> Result<(), LandXmlError> {
    if cancelled.is_some_and(LandXmlCancellation::is_cancelled) {
        return Err(error(
            Code::Cancelled,
            "LandXML terrain triangulation cancelled",
        ));
    }
    Ok(())
}

pub(super) fn collect_constraints(
    surface: &crate::parser::state::SurfaceBuilder,
    cancelled: Option<&dyn LandXmlCancellation>,
) -> Result<std::result::Result<CollectedConstraints, LandXmlTerrainDiagnostic>, LandXmlError> {
    let mut vertices = Vec::new();
    let mut locations = std::collections::BTreeMap::new();
    let mut added_points = Vec::new();
    for point in &surface.points {
        if let Err(value) = add_vertex(
            &mut vertices,
            &mut locations,
            &mut added_points,
            CandidateVertex {
                northing: point.northing,
                easting: point.easting,
                elevation: point.elevation,
                id: point.id.clone(),
                source_id: point.source_id.clone(),
            },
            false,
        ) {
            return Ok(Err(value));
        }
    }
    for point in &surface.source_data_points {
        if point.coordinate_dimension == 3 {
            if let Err(value) = add_vertex(
                &mut vertices,
                &mut locations,
                &mut added_points,
                CandidateVertex {
                    northing: point.coordinates[0],
                    easting: point.coordinates[1],
                    elevation: point.coordinates[2],
                    id: format!("terrain:{}", point.source_id.0),
                    source_id: point.source_id.clone(),
                },
                true,
            ) {
                return Ok(Err(value));
            }
        }
    }
    let mut outer = Vec::new();
    let mut holes = Vec::new();
    let mut breaklines = Vec::new();
    for line in &surface.boundaries {
        check_cancelled(cancelled)?;
        let ring = match line_vertices(line, &mut vertices, &mut locations, &mut added_points) {
            Ok(ring) => ring,
            Err(value) => return Ok(Err(value)),
        };
        match line.kind.as_deref().map(str::to_ascii_lowercase).as_deref() {
            Some("outer") => outer.push(ring),
            Some("hole") | Some("inner") => holes.push(ring),
            _ => {
                return Ok(Err(diagnostic(
                    TerrainCode::UnsupportedBoundarySemantics,
                    "boundary bndType must explicitly be outer, hole, or inner",
                )))
            }
        }
    }
    if outer.is_empty() {
        return Ok(Err(diagnostic(
            TerrainCode::MissingOuterBoundary,
            "faceless TIN has no explicit outer boundary",
        )));
    }
    for line in &surface.breaklines {
        check_cancelled(cancelled)?;
        if !matches!(
            line.kind.as_deref().map(str::to_ascii_lowercase).as_deref(),
            None | Some("standard")
        ) {
            return Ok(Err(diagnostic(
                TerrainCode::UnsupportedBreaklineSemantics,
                "only standard breaklines have supported constrained semantics",
            )));
        }
        let line = match line_vertices(line, &mut vertices, &mut locations, &mut added_points) {
            Ok(line) => line,
            Err(value) => return Ok(Err(value)),
        };
        breaklines.push(line);
    }
    check_cancelled(cancelled)?;
    Ok(Ok(CollectedConstraints {
        vertices,
        outer,
        holes,
        breaklines,
        added_points,
    }))
}

pub(super) fn preflight_constraint_work(
    constraints: &CollectedConstraints,
    limits: &LandXmlLimits,
    work_seen: usize,
) -> std::result::Result<usize, LandXmlTerrainDiagnostic> {
    let mut boundary_segments = 0usize;
    let mut ring_validation_work = 0usize;
    for ring in constraints.outer.iter().chain(&constraints.holes) {
        let ring_len = if ring.len() > 1 && ring.first() == ring.last() {
            ring.len() - 1
        } else {
            ring.len()
        };
        let pair_checks = ring_len
            .checked_mul(ring_len.saturating_sub(1))
            .map(|value| value / 2);
        boundary_segments = boundary_segments.saturating_add(ring_len);
        ring_validation_work = pair_checks
            .and_then(|pairs| {
                ring_len
                    .checked_mul(2)
                    .and_then(|linear| pairs.checked_add(linear))
            })
            .and_then(|work| ring_validation_work.checked_add(work))
            .unwrap_or(usize::MAX);
    }
    let breakline_segments = constraints.breaklines.iter().try_fold(0usize, |count, line| {
        count.checked_add(line.len().saturating_sub(1))
    });
    let segment_count = breakline_segments.and_then(|count| count.checked_add(boundary_segments));
    let terrain_preprocessing_work = segment_count
        .and_then(|count| count.checked_mul(constraints.vertices.len()))
        .and_then(|work| {
            constraints
                .vertices
                .len()
                .checked_mul(2)
                .and_then(|linear| work.checked_add(linear))
        })
        .and_then(|work| work.checked_add(ring_validation_work));
    if terrain_preprocessing_work.is_none_or(|work| !terrain_work_fits(limits, work_seen, work)) {
        return Err(diagnostic(
            TerrainCode::WorkLimitExceeded,
            "terrain constraint work limit exceeded",
        ));
    }
    Ok(segment_count.unwrap_or(0))
}
