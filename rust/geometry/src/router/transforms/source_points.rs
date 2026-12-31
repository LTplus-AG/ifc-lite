// SPDX-License-Identifier: MPL-2.0
//! Keep triangulation, cleanup and welding on the established f32 mesh.
//! A weld reorders points, so match by the full object-space triple.
use super::GeometryRouter;
use crate::{Mesh, Point3};
use ifc_lite_core::{extract_coordinate_list_from_entity_f64, EntityDecoder};
use rustc_hash::FxHashMap;

pub(crate) struct SourcePoints {
    indices: FxHashMap<[u32; 3], u32>,
    points: Vec<f64>,
    pub(super) bounds: [f32; 6],
}

impl SourcePoints {
    pub(crate) fn capture(
        mesh: &Mesh,
        router: &GeometryRouter,
        decoder: &mut EntityDecoder,
        id: u32,
    ) -> Option<Box<Self>> {
        if mesh.rtc_applied || mesh.origin != [0.0; 3] || !router.local_frame_enabled() {
            return None;
        }
        let bounds = mesh
            .local_bounds
            .or_else(|| super::super::frame_parts::position_extent(&mesh.positions))?;
        let long = (0..3).any(|k| {
            let radius = (bounds[k + 3] - bounds[k]) * 0.5;
            super::local_origin::coarse_radius(radius)
        });
        if !long {
            return None;
        }
        let raw = extract_coordinate_list_from_entity_f64(decoder.get_raw_bytes(id)?)?;
        Self::match_points(raw, router.unit_scale(), &mesh.positions).map(Box::new)
    }

    fn match_points(mut raw: Vec<f64>, scale: f64, positions: &[f32]) -> Option<Self> {
        // Share the welder's map type. Scale the decoded buffer in place,
        // keeping its row indices valid across the subsequent mesh weld.
        let mut indices = FxHashMap::<[u32; 3], u32>::default();
        let rows = raw.as_chunks_mut::<3>().0;
        for i in 0..rows.len() {
            let key = rows[i].map(|v| (v as f32 * scale as f32).to_bits());
            rows[i] = rows[i].map(|v| v * scale);
            let first = *indices.entry(key).or_insert(u32::try_from(i).ok()?) as usize;
            // Never guess which authored point a collapsed vertex used.
            if first != i && rows[first] != rows[i] {
                return None;
            }
        }
        let mut source = Self {
            indices,
            points: raw,
            bounds: [f32::INFINITY; 6],
        };
        source.bounds[3..].fill(f32::NEG_INFINITY);
        let enclose = super::super::processing::raw_rebase::enclosing_f32;
        for p in positions.chunks_exact(3) {
            // A repaired vertex without a source disables the entire recovery.
            let exact = source.get(p)?;
            for k in 0..3 {
                source.bounds[k] = source.bounds[k].min(enclose(exact[k], true));
                source.bounds[k + 3] = source.bounds[k + 3].max(enclose(exact[k], false));
            }
        }
        Some(source)
    }

    pub(super) fn get(&self, p: &[f32]) -> Option<Point3<f64>> {
        let key = [p[0].to_bits(), p[1].to_bits(), p[2].to_bits()];
        let row = *self.indices.get(&key)? as usize;
        Some(Point3::from(self.points.as_chunks::<3>().0[row]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ambiguous_or_repaired_vertices_disable_recovery_for_the_whole_mesh() {
        let raw = [800.0, 0., 0., 800.000025, 0., 0.];
        assert!(SourcePoints::match_points(raw.to_vec(), 1., &[800., 0., 0.]).is_none());
        assert!(SourcePoints::match_points(raw[..3].to_vec(), 1., &[800., 0., 0., 400., 0., 0.]).is_none());
    }
}
