// SPDX-License-Identifier: MPL-2.0
//! Owned production swept-disk inputs, sampled in raw IFC file length units.
use crate::profiles::indexed_3d::ArcTangents;
use crate::{Mesh, Point3, Vector3};

#[derive(Debug, Clone)]
pub(crate) struct SweptDiskPlan {
    pub(super) curve_points: Vec<Point3<f64>>,
    pub(crate) radius: f64,
    pub(crate) inner_radius: Option<f64>,
    pub(crate) segments: usize,
    /// The directrix's own unit tangents, when it has them.
    pub(super) tangents: Option<Vec<Vector3<f64>>>,
    pub(super) miter_chords: bool,
    pub(super) arc_tangents: Vec<ArcTangents>,
}

impl SweptDiskPlan {
    pub(crate) fn evaluate(&self) -> Mesh {
        // Generate tube mesh by sweeping circle along curve
        // 24 segments around the circle at Medium; scaled by quality.
        let (positions, indices) = super::mesh::build_tube_along(
            &self.curve_points,
            self.tangents.as_deref(),
            self.radius,
            self.inner_radius,
            self.segments,
            self.miter_chords,
            &self.arc_tangents,
        );

        let mut mesh = Mesh {
            positions,
            normals: Vec::new(),
            indices,
            rtc_applied: false,
            origin: [0.0; 3],
            welded_in_object_frame: false,
            plane_tags: None,
            instance_meta: None,
            local_bounds: None,
            local_to_world: None,
        };

        // Ship smooth per-vertex normals, computed here in the directrix-local
        // frame where the coordinates are small (0..directrix-length) and so
        // precise. Without this the swept-disk mesh carried empty normals and
        // downstream consumers recomputed them from world-space f32 positions.
        // At a georef-scale placement (national-grid rebar sits ~6 km from the
        // origin) the edge differences `v1 - v0` cancel catastrophically — the
        // tube renders as a field of specular sparkles. A round tube wants
        // smooth (area-weighted) normals, unlike the crease-heavy revolved
        // solid which is flat-shaded. (#1164)
        crate::calculate_normals(&mut mesh);

        mesh
    }

    #[inline(never)]
    pub(crate) fn extract_gpu_runs(&self) -> Vec<(Vec<f32>, Option<Vec<f32>>, Option<Vec<f32>>, bool)> {
        if self.miter_chords && self.curve_points.len() > 2 {
            let sections = super::miter::MiterSections::build(
                &self.curve_points,
                self.radius,
                &self.arc_tangents,
                self.segments,
            );
            return sections
                .into_iter()
                .map(|run| {
                    let mut points = Vec::with_capacity(run.points.len() * 3);
                    let mut u_axes = Vec::with_capacity(run.axes.len() * 3);
                    let mut v_axes = Vec::with_capacity(run.axes.len() * 3);
                    for p in &run.points {
                        points.extend_from_slice(&[p.x as f32, p.y as f32, p.z as f32]);
                    }
                    for (u, v) in &run.axes {
                        u_axes.extend_from_slice(&[u.x as f32, u.y as f32, u.z as f32]);
                        v_axes.extend_from_slice(&[v.x as f32, v.y as f32, v.z as f32]);
                    }
                    (points, Some(u_axes), Some(v_axes), run.closed)
                })
                .collect();
        }
        let mut points = Vec::with_capacity(self.curve_points.len() * 3);
        for p in &self.curve_points {
            points.extend_from_slice(&[p.x as f32, p.y as f32, p.z as f32]);
        }
        let (us, vs) = match &self.tangents {
            Some(t) if t.len() == self.curve_points.len() => super::curve_frames(t, &Vector3::z()),
            _ => {
                let ts = super::tube_tangents(&self.curve_points);
                super::rmf_along(&ts)
            }
        };
        let mut ua = Vec::with_capacity(us.len() * 3);
        let mut va = Vec::with_capacity(vs.len() * 3);
        for u in &us {
            ua.extend_from_slice(&[u.x as f32, u.y as f32, u.z as f32]);
        }
        for v in &vs {
            va.extend_from_slice(&[v.x as f32, v.y as f32, v.z as f32]);
        }
        vec![(points, Some(ua), Some(va), false)]
    }
}

#[cfg(test)]
#[path = "disk_plan_tests.rs"]
mod tests;
