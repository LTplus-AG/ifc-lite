// SPDX-License-Identifier: MPL-2.0
//! Independent authored expectations from the canonical analytic source walk.
use super::math::{extend_bbox, transform, IDENTITY};
use ifc_lite_geometry::analytic::{AnalyticCurveSegment, AnalyticExtrusion, AnalyticStatus};
use ifc_lite_processing::{extrusion_nominal_quantities, AnalyticQuantitySources};

pub fn expected(
    sources: &AnalyticQuantitySources,
    id: u32,
    parts: usize,
) -> Option<(f64, Option<[f64; 6]>)> {
    let definitions = &sources.extrusion_definitions;
    let instances = definitions.instances.get(&id)?;
    if instances.len() != parts
        || instances
            .iter()
            .any(|i| i.source_modified || i.status != AnalyticStatus::Complete)
    {
        return None;
    }
    let mut volume = 0.;
    let mut bbox = Some([
        f64::INFINITY,
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ]);
    for instance in instances {
        let definition = definitions
            .sources
            .iter()
            .find(|s| s.key == instance.source)?;
        let source = &definition.source;
        let frame = instance.world_from_source?;
        let det = frame[0] * (frame[5] * frame[10] - frame[9] * frame[6])
            - frame[4] * (frame[1] * frame[10] - frame[9] * frame[2])
            + frame[8] * (frame[1] * frame[6] - frame[5] * frame[2]);
        volume += extrusion_nominal_quantities(source)?.nominal_volume * det.abs();
        match solid_vertices(source) {
            Some(vertices) => if let Some(bounds) = &mut bbox {
                for p in vertices { extend_bbox(bounds, transform(&frame, p)); }
            },
            None => bbox = None,
        }
    }
    Some((volume, bbox))
}

/// Both caps' vertices of a linear-profile extrusion, in its definition's frame: they bound
/// the solid under any affine map. `None` for an arc (no vertex bound) or a missing input.
pub(super) fn solid_vertices(source: &AnalyticExtrusion) -> Option<Vec<[f64; 3]>> {
    let profile = source.profile.as_ref()?;
    let solid = source.position_matrix.as_ref().unwrap_or(&IDENTITY);
    let profile_frame = profile.profile_position.as_ref().unwrap_or(&IDENTITY);
    let axis = source.axis_unit_vector?;
    let depth = source.depth?;
    let mut vertices = Vec::new();
    for segment in profile.loops.iter().flat_map(|boundary| &boundary.segments) {
        let AnalyticCurveSegment::Line { start, end } = segment else { return None; };
        for point in [*start, *end] {
            let p = transform(profile_frame, point);
            for height in [0., depth] {
                vertices.push(transform(solid, std::array::from_fn(|i| p[i] + height * axis[i])));
            }
        }
    }
    Some(vertices)
}
