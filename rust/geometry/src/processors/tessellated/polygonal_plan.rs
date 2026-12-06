// SPDX-License-Identifier: MPL-2.0
//! Owned polygon construction, before global straight-corner agreement and
//! triangulation. Positions retain the existing f32 file-unit admission; an
//! explicit file-unit RTC is removed in f64 before that narrowing. Product
//! placement and unit scaling remain the router's responsibility.
use super::polygonal::PolygonalFaceSetProcessor;
use super::super::advanced_face::note_face_refused;
use crate::triangulation::straight_corners::StraightCorners;
use crate::{Error, Mesh, Point3, Result};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};

type FaceLoops = (IfcType, Vec<u32>, Vec<Vec<u32>>);
// The default engine meshes every face set through this: retained's per-face
// bookkeeping stays in `face_positions`, behind its own gate (#8408).
const _: () = assert!(size_of::<FaceLoops>() == size_of::<(IfcType, Vec<u32>, Vec<Vec<u32>>)>());
#[derive(Debug, Clone)]
pub(crate) enum PolygonalFaceSetPlan {
    Empty,
    Faces {
        positions: Vec<f32>,
        parsed: Vec<FaceLoops>,
        /// Each parsed face's position in the authored `Faces`, for retained rows only.
        #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
        face_positions: Vec<u32>,
        index_capacity: usize,
        orient_outward: bool,
        rtc_applied: bool,
    },
}

/// One face loop as 1-based corners for `triangulate_polygon`, under the
/// shared index rule and `PnIndex` remap; an invalid corner is `0`, which
/// drops the whole face rather than a vertex of it (#7689).
#[inline]
pub(super) fn parse_index_loop(indices: &[AttributeValue], pn_index: Option<&[u32]>) -> Vec<u32> {
    indices
        .iter()
        .map(|value| super::indices::polygon_corner(value, pn_index))
        .collect()
}

#[inline]
pub(super) fn parse_face_inner_indices(
    face_entity: &DecodedEntity,
    pn_index: Option<&[u32]>,
) -> Vec<Vec<u32>> {
    if face_entity.ifc_type != IfcType::IfcIndexedPolygonalFaceWithVoids {
        return Vec::new();
    }

    let Some(inner_attr) = face_entity
        .attr(slot::IfcIndexedPolygonalFaceWithVoids::INNER_COORD_INDICES)
        .and_then(|a| a.as_list())
    else {
        return Vec::new();
    };

    let mut result = Vec::with_capacity(inner_attr.len());
    for loop_attr in inner_attr {
        let Some(loop_values) = loop_attr.as_list() else {
            continue;
        };
        let parsed = parse_index_loop(loop_values, pn_index);
        if parsed.len() >= 3 {
            result.push(parsed);
        }
    }

    result
}

/// Fast raw-byte parser for plain `IfcIndexedPolygonalFace((i1, i2, ...))` records.
/// Returns `None` for `IfcIndexedPolygonalFaceWithVoids`, comments, or unexpected syntax.
fn try_parse_raw_indexed_polygonal_face(raw: &[u8], pn_index: Option<&[u32]>) -> Option<Vec<u32>> {
    #[inline]
    fn skip_ws(mut s: &[u8]) -> &[u8] {
        while s.first().is_some_and(u8::is_ascii_whitespace) { s = &s[1..]; }
        s
    }
    let eq = raw.iter().position(|&b| b == b'=')?;
    const KW: &[u8] = b"IFCINDEXEDPOLYGONALFACE";
    let rest = skip_ws(&raw[eq + 1..]);
    if rest.len() <= KW.len() || !rest[..KW.len()].eq_ignore_ascii_case(KW) { return None; }
    let rest = skip_ws(&rest[KW.len()..]);
    if rest.first() != Some(&b'(') { return None; }
    let rest = skip_ws(&rest[1..]);
    if rest.first() != Some(&b'(') { return None; }
    let (bytes, mut out, mut i) = (&rest[1..], Vec::with_capacity(4), 0);
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() { i += 1; }
        if i >= bytes.len() { return None; }
        if bytes[i] == b')' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() { i += 1; }
            if bytes.get(i) != Some(&b')') { return None; }
            let tail = skip_ws(&bytes[i + 1..]);
            return (tail.is_empty() || (tail[0] == b';' && skip_ws(&tail[1..]).is_empty()))
                .then_some(out);
        }
        let (start, mut val) = (i, 0u64);
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            val = val.checked_mul(10)?.checked_add((bytes[i] - b'0') as u64)?;
            i += 1;
        }
        if i == start || val == 0 || val >= u32::MAX as u64 { return None; }
        out.push(super::indices::through_pn_index((val as u32) - 1, pn_index).checked_add(1).unwrap_or(0));
        while i < bytes.len() && bytes[i].is_ascii_whitespace() { i += 1; }
        match bytes.get(i) {
            Some(b',') => i += 1,
            Some(b')') => {}
            _ => return None,
        }
    }
    None
}

/// Retain decoded rings, not their triangulated output. Preserve source
/// admission order, including the empty-coordinate early return.
pub(crate) fn lower(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Result<PolygonalFaceSetPlan> {
    let coord_entity_id = entity
        .attr(slot::IfcPolygonalFaceSet::COORDINATES)
        .ok_or_else(|| Error::geometry("PolygonalFaceSet missing Coordinates".to_string()))?
        .as_entity_ref()
        .ok_or_else(|| Error::geometry("Expected entity reference for Coordinates".to_string()))?;
    let positions = super::read_point_list(decoder, coord_entity_id, rtc_file_units)?;

    if positions.is_empty() {
        return Ok(PolygonalFaceSetPlan::Empty);
    }

    // Get faces list (attribute 2)
    let faces_attr = entity
        .attr(slot::IfcPolygonalFaceSet::FACES)
        .ok_or_else(|| Error::geometry("PolygonalFaceSet missing Faces".to_string()))?;

    let face_refs = faces_attr
        .as_list()
        .ok_or_else(|| Error::geometry("Expected faces list".to_string()))?;

    // Optional point remapping list (attribute 3): CoordIndex values
    // index it when present.
    let pn_index =
        super::indices::read_pn_index(entity, slot::IfcPolygonalFaceSet::PN_INDEX.index());

    // Pre-allocate indices - estimate 2 triangles per face average
    let index_capacity = face_refs.len() * 6;

    // Parse every face first: which corners are straight is a property of the
    // whole set (see `StraightCorners`), not of any one face.
    let mut parsed = Vec::with_capacity(face_refs.len());
    #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
    let (mut face_positions, mut authored) = (Vec::with_capacity(face_refs.len()), 0u32..);
    for face_ref in face_refs {
        #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
        let face_position = authored.next();
        let face_id = face_ref
            .as_entity_ref()
            .ok_or_else(|| Error::geometry("Expected entity reference for face".to_string()))?;

        if let Some(face_indices) = decoder
            .get_raw_bytes(face_id)
            .and_then(|raw| try_parse_raw_indexed_polygonal_face(raw, pn_index.as_deref()))
        {
            if face_indices.len() >= 3 {
                parsed.push((IfcType::IfcIndexedPolygonalFace, face_indices, Vec::new()));
                #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
                face_positions.extend(face_position);
            }
            continue;
        }

        let face_entity = match decoder.decode_by_id(face_id) {
            Ok(face) => face,
            Err(_) if decoder.get_raw_bytes(face_id).is_none() => {
                // The source record is absent (#7779); its subtype is unknown.
                note_face_refused(&IfcType::IfcIndexedPolygonalFace);
                continue;
            }
            Err(error) => return Err(error.into()),
        };

        // IfcIndexedPolygonalFace has CoordIndex at attribute 0
        // IfcIndexedPolygonalFaceWithVoids has CoordIndex at 0 and InnerCoordIndices at 1
        let coord_index_attr = face_entity
            .attr(slot::IfcIndexedPolygonalFace::COORD_INDEX)
            .ok_or_else(|| {
                Error::geometry("IndexedPolygonalFace missing CoordIndex".to_string())
            })?;

        let coord_indices = coord_index_attr
            .as_list()
            .ok_or_else(|| Error::geometry("Expected coord index list".to_string()))?;

        // Parse face indices (1-based in IFC), with optional PnIndex remapping.
        let face_indices = parse_index_loop(coord_indices, pn_index.as_deref());
        if face_indices.len() < 3 {
            continue;
        }

        // Parse optional inner loops for IfcIndexedPolygonalFaceWithVoids.
        let inner_indices = parse_face_inner_indices(&face_entity, pn_index.as_deref());
        parsed.push((face_entity.ifc_type.clone(), face_indices, inner_indices));
        #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
        face_positions.extend(face_position);
    }

    Ok(PolygonalFaceSetPlan::Faces {
        positions,
        parsed,
        #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
        face_positions,
        index_capacity,
        orient_outward: super::orients_outward(entity.attr(slot::IfcPolygonalFaceSet::CLOSED)),
        rtc_applied: rtc_file_units.is_some(),
    })
}

/// Triangulate every face into `$indices` under one global straight-corner
/// agreement, in face order. `$corners => $after_face` runs after each face with
/// how many corners it appended.
///
/// Statements in the caller's scope rather than a function: the default engine
/// only ever calls this from [`PolygonalFaceSetPlan::evaluate`], and any function
/// boundary here, even an inlined one, changes the code it ships for retained's
/// second caller (+620 brotli bytes, #8408).
macro_rules! triangulate_faces {
    ($indices:ident, $positions:ident, $parsed:ident, $index_capacity:ident $(, $corners:ident => $after_face:block)?) => {
        let mut $indices = Vec::with_capacity($index_capacity);
        let ring_points = |loop_indices: &[u32]| -> Option<Vec<Point3<f64>>> {
            loop_indices
                .iter()
                .map(|&idx| {
                    let base = idx.checked_sub(1)?.checked_mul(3)? as usize;
                    let p = $positions.get(base..base.checked_add(3)?)?;
                    Some(Point3::new(p[0] as f64, p[1] as f64, p[2] as f64))
                })
                .collect()
        };
        // Positions this close may weld downstream; see `StraightCorners::weld`.
        let extent =
            $positions
                .chunks_exact(3)
                .fold([f32::INFINITY, f32::NEG_INFINITY], |[lo, hi], p| {
                    [
                        p.iter().fold(lo, |a, &v| a.min(v)),
                        p.iter().fold(hi, |a, &v| a.max(v)),
                    ]
                });
        let mut corners = StraightCorners::with_weld(1e-5 * f64::from(extent[1] - extent[0]));
        let mut scratch: Vec<Point3<f64>> = Vec::with_capacity(8);
        for (_, outer, inner) in &$parsed {
            let holed = inner.iter().any(|l| l.len() >= 3);
            for (loop_indices, keep_all) in
                std::iter::once((outer, holed)).chain(inner.iter().map(|l| (l, true)))
            {
                scratch.clear();
                let mut valid = true;
                for &idx in loop_indices {
                    if let Some(p) = idx
                        .checked_sub(1)
                        .and_then(|z| z.checked_mul(3))
                        .and_then(|b| $positions.get(b as usize..b as usize + 3))
                    {
                        scratch.push(Point3::new(p[0] as f64, p[1] as f64, p[2] as f64));
                    } else {
                        valid = false;
                        break;
                    }
                }
                if valid {
                    corners.note_ring(&scratch, keep_all);
                }
            }
        }

        let any_dissolvable = corners.has_dissolvable();
        if any_dissolvable {
            let hole_free: Vec<Vec<Point3<f64>>> = $parsed
                .iter()
                .filter(|(_, _, inner)| inner.iter().all(|l| l.len() < 3))
                .filter_map(|(_, outer, _)| ring_points(outer))
                .collect();
            corners.settle(&hole_free);
        }

        for (face_type, outer, inner) in &$parsed {
            // Straight corners every face agrees on leave the face, so no
            // ear-clipper can keep them on one side of an edge and cut them on
            // the other.
            let dissolved: Option<Vec<u32>> = if any_dissolvable {
                ring_points(outer)
                    .filter(|_| inner.iter().all(|l| l.len() < 3))
                    .and_then(|ring| corners.kept_corners(&ring))
                    .map(|kept| kept.into_iter().map(|i| outer[i]).collect())
            } else {
                None
            };
            let outer = dissolved.as_ref().unwrap_or(outer);
            $(let $corners = $indices.len();)?
            PolygonalFaceSetProcessor::triangulate_polygon(
                face_type,
                outer,
                inner,
                &$positions,
                &mut $indices,
            );
            $(let $corners = $indices.len() - $corners; $after_face)?
        }
    };
}

impl PolygonalFaceSetPlan {
    /// Replay the same global straight-corner and polygon builders without a decoder.
    pub(crate) fn evaluate(self) -> Mesh {
        let Self::Faces {
            positions,
            parsed,
            index_capacity,
            orient_outward,
            rtc_applied,
            ..
        } = self
        else {
            return Mesh::new();
        };
        triangulate_faces!(indices, positions, parsed, index_capacity);

        // Closed shells from some exporters may be consistently inward.
        // Flip globally to outward winding when needed, under the one
        // `Closed` policy shared with the triangulated processor.
        if orient_outward {
            PolygonalFaceSetProcessor::orient_closed_shell_outward(&positions, &mut indices);
        }

        let mut mesh = PolygonalFaceSetProcessor::build_flat_shaded_mesh(&positions, &indices);
        mesh.rtc_applied = rtc_applied;
        mesh
    }

    /// The first point of the first face whose corners are all listed, as a 0-based
    /// position: a face with an unlisted corner drops, so like an entry no face names
    /// it says nothing about where the geometry is.
    #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
    pub(crate) fn first_used_point(&self) -> Option<usize> {
        let Self::Faces { positions, parsed, .. } = self else { return None };
        let listed = |corner: &u32| (*corner as usize).checked_sub(1).is_some_and(|point| point.saturating_mul(3) < positions.len());
        parsed.iter()
            .find(|(_, outer, inner)| outer.iter().chain(inner.iter().flatten()).all(listed))
            .and_then(|(_, outer, ..)| outer.first())
            .map(|&corner| corner as usize - 1)
    }

    /// Re-read the point list relative to `frame`. The decoded faces stay as they are.
    #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
    pub(crate) fn in_frame(mut self, decoder: &mut EntityDecoder, coordinates: u32, frame: (f64, f64, f64)) -> Result<Self> {
        if let Self::Faces { positions, rtc_applied, .. } = &mut self {
            *positions = super::read_point_list(decoder, coordinates, Some(frame))?;
            *rtc_applied = true;
        }
        Ok(self)
    }

    /// The same triangles [`Self::evaluate`] meshes, with each one's `Faces` position.
    #[cfg(any(all(test, any(not(target_arch = "wasm32"), feature = "wasm_source_capture")), feature = "retained-runtime"))]
    pub(crate) fn source_triangles(self, face_count: u32) -> super::SourceTriangles {
        let Self::Faces { positions, parsed, face_positions, index_capacity, orient_outward, .. } = self else {
            return super::SourceTriangles { positions: Vec::new(), indices: Vec::new(), rows: Vec::new(), row_count: face_count, authored: Vec::new(), slots: Vec::new() };
        };
        let mut rows = Vec::new();
        let mut faces = face_positions.into_iter();
        triangulate_faces!(indices, positions, parsed, index_capacity, appended => {
            rows.extend(faces.next().into_iter().flat_map(|face| std::iter::repeat_n(face, appended / 3)));
        });
        if orient_outward {
            PolygonalFaceSetProcessor::orient_closed_shell_outward(&positions, &mut indices);
        }
        super::SourceTriangles { positions, indices, rows, row_count: face_count, authored: Vec::new(), slots: Vec::new() }.keep_emitted()
    }
}

#[cfg(test)]
#[path = "polygonal_plan_tests.rs"]
mod tests;
