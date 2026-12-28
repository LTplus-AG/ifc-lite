// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{Mesh, Point3, Result, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};

use super::super::helpers::{push_rebased, FaceData, FaceResult};
use super::faceted_plan;
use crate::router::GeometryProcessor;

// ---------- FacetedBrepProcessor ----------

/// FacetedBrep processor
/// Handles IfcFacetedBrep - explicit mesh with faces
/// Supports faces with inner bounds (holes)
/// Uses parallel triangulation for large BREPs
pub struct FacetedBrepProcessor;

impl FacetedBrepProcessor {
    pub fn new() -> Self {
        Self
    }

    /// Surface models interleave simple faces with other kinds of geometry.
    pub(super) fn triangulate_face(face: &FaceData, rtc: (f64, f64, f64)) -> FaceResult {
        Self::triangulate_faces(std::slice::from_ref(face), rtc)
    }

    /// One pair of output buffers per shell (or ordered Rayon chunk). Size
    /// for the common hole-free case. A failed hole must not reserve space
    /// for all its vertices or leave a gap in the next face's index base.
    pub(super) fn triangulate_faces(faces: &[FaceData], rtc: (f64, f64, f64)) -> FaceResult {
        let mut vertices = 0;
        let mut triangles = 0;
        for face in faces {
            if face.hole_points.is_empty() {
                let n = face.outer_points.len();
                vertices += n;
                triangles += n.saturating_sub(2);
            }
        }
        let mut result = FaceResult {
            positions: Vec::with_capacity(vertices * 3),
            indices: Vec::with_capacity(triangles * 3),
            refused: false,
        };
        let mut scratch = crate::triangulation::PlanarScratch::default();
        for face in faces {
            let ring = &face.outer_points;
            let base = (result.positions.len() / 3) as u32;
            if face.hole_points.is_empty() && Self::append_simple(ring, base, &mut result.indices) {
                push_rebased(&mut result.positions, ring, rtc);
                continue;
            }

            // Never fill over a failed opening (#7686 PROC-S5). Conversely,
            // successful empty triangulations still contribute their points.
            let Ok(indices) = scratch.triangulate(ring, &face.hole_points) else {
                result.refused = true;
                continue;
            };
            result
                .indices
                .extend(indices.into_iter().map(|i| base + i as u32));
            // The sizing pass skips holed faces: grow once for all their rings.
            let points = ring.len() + face.hole_points.iter().map(Vec::len).sum::<usize>();
            result.positions.reserve(points * 3);
            // Subtract RTC in f64 before narrowing, including every hole.
            push_rebased(&mut result.positions, ring, rtc);
            for hole in &face.hole_points {
                push_rebased(&mut result.positions, hole, rtc);
            }
        }
        result
    }

    /// Emit only the original fast paths. In particular a concave quad
    /// needs the interior diagonal, not necessarily 0-2 (#7686 GEOM-3).
    #[inline]
    fn append_simple(ring: &[Point3<f64>], base: u32, indices: &mut Vec<u32>) -> bool {
        use crate::triangulation::{calculate_polygon_normal, quad_split_3d};
        match ring.len() {
            3 => indices.extend_from_slice(&[base, base + 1, base + 2]),
            4 => indices.extend_from_slice(&quad_split_3d(ring).map(|i| base + i)),
            n @ 5..=8 if Self::is_convex_3d(ring, &calculate_polygon_normal(ring)) => {
                for i in 1..n as u32 - 1 {
                    indices.extend_from_slice(&[base, base + i, base + (i + 1)]);
                }
            }
            _ => return false,
        }
        true
    }

    /// Whether every corner of the ring turns the same way about `normal`.
    #[inline]
    fn is_convex_3d(ring: &[Point3<f64>], normal: &nalgebra::Vector3<f64>) -> bool {
        let n = ring.len();
        let mut sign = 0i8;
        for i in 0..n {
            let (p0, p1, p2) = (&ring[i], &ring[(i + 1) % n], &ring[(i + 2) % n]);
            let dot = (p1 - p0).cross(&(p2 - p1)).dot(normal);
            if dot.abs() > 1e-10 {
                let current_sign = if dot > 0.0 { 1i8 } else { -1i8 };
                if sign == 0 {
                    sign = current_sign;
                } else if sign != current_sign {
                    return false;
                }
            }
        }
        true
    }
}

impl FacetedBrepProcessor {
    /// Mesh the Brep. With `rtc_file_units`, the offset is subtracted from the
    /// f64 loop coordinates during f32 conversion, preserving sub-centimetre
    /// detail at national-grid magnitudes (e.g. Y ≈ 6.2M metres).
    fn process_rebased(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        rtc_file_units: Option<(f64, f64, f64)>,
    ) -> Result<Mesh> {
        Ok(faceted_plan::lower(entity, decoder, rtc_file_units)?.evaluate())
    }
}

impl FacetedBrepProcessor {
    /// Mesh the Brep rebased by `rtc` (file units) before f32 narrowing; the
    /// same work as [`GeometryProcessor::process_in_rtc_frame`].
    pub fn process_with_rtc(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        rtc: (f64, f64, f64),
    ) -> Result<Mesh> {
        self.process_rebased(entity, decoder, Some(rtc))
    }
}

impl GeometryProcessor for FacetedBrepProcessor {
    fn lower_owned(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        _quality: crate::TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>)
        -> Option<crate::Result<crate::program::OwnedConstructor>> {
        use crate::program::constructor::Constructor;
        Some(faceted_plan::lower(entity, decoder, rtc_file_units).map(|plan| crate::program::OwnedConstructor::new(Constructor::FacetedBrep(plan))))
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        _quality: TessellationQuality,
    ) -> Result<Mesh> {
        self.process_rebased(entity, decoder, None)
    }

    fn process_in_rtc_frame(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        schema: &IfcSchema,
        _quality: TessellationQuality,
        rtc_file_units: (f64, f64, f64),
    ) -> Option<Result<Mesh>> {
        Some(self.process_with_rtc(entity, decoder, schema, rtc_file_units))
    }

    /// `IfcFacetedBrepWithVoids` shares attribute 0 (Outer); its inner Voids
    /// shells are not rendered, as for `IfcAdvancedBrepWithVoids` (#7688).
    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcFacetedBrep, IfcType::IfcFacetedBrepWithVoids]
    }
}

impl Default for FacetedBrepProcessor {
    fn default() -> Self {
        Self::new()
    }
}
