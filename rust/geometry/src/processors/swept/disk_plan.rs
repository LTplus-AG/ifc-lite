// SPDX-License-Identifier: MPL-2.0
//! Owned production swept-disk inputs, sampled in raw IFC file length units.
use super::super::tangents::SweepTangents;
use crate::profiles::indexed_3d::ArcTangents;
use crate::{Mesh, Point3, Vector3};

#[derive(Debug, Clone)]
pub(crate) struct SweptDiskPlan {
    pub(super) curve_points: Vec<Point3<f64>>,
    pub(crate) radius: f64,
    pub(crate) inner_radius: Option<f64>,
    pub(crate) segments: usize,
    /// The directrix's own unit tangents, when it has them.
    pub(super) tangents: Option<SweepTangents>,
    pub(super) miter_chords: bool,
    pub(super) arc_tangents: Vec<ArcTangents>,
    /// `curve_points` were rebased by the RTC offset in f64 (`Mesh::rtc_applied`).
    pub(super) rtc_applied: bool,
}

impl SweptDiskPlan {
    /// Move the directrix into the RTC frame in f64, before any ring is
    /// narrowed: a disk has no Position, so survey coordinates sit in the
    /// curve. Tangents are directions and stay.
    pub(super) fn in_rtc_frame(mut self, rtc_file_units: Option<(f64, f64, f64)>) -> Self {
        if let Some((x, y, z)) = rtc_file_units {
            let offset = Vector3::new(x, y, z);
            self.curve_points.iter_mut().for_each(|point| *point -= offset);
            self.rtc_applied = true;
        }
        self
    }

    pub(crate) fn evaluate(&self) -> Mesh {
        // Generate tube mesh by sweeping circle along curve
        // 24 segments around the circle at Medium; scaled by quality.
        let (positions, indices) = super::mesh::build_tube_along(
            &self.curve_points,
            self.tangents.as_ref(),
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
            rtc_applied: self.rtc_applied,
            origin: [0.0; 3],
            welded_in_object_frame: false,
            plane_tags: None,
            restored_needles: Vec::new(),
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
    pub(crate) fn extract_gpu_runs(&self) -> Vec<(Vec<f32>, Vec<f32>, Vec<f32>, bool)> {
        #[inline(never)]
        fn push_xyz(out: &mut Vec<f32>, x: f64, y: f64, z: f64) {
            out.extend_from_slice(&[x as f32, y as f32, z as f32]);
        }
        if self.miter_chords && self.curve_points.len() > 2 {
            let sections = super::miter::MiterSections::build(
                &self.curve_points,
                self.radius,
                &self.arc_tangents,
                self.segments,
            );
            let mut out = Vec::with_capacity(sections.len());
            for run in sections {
                let (mut pts, mut ua, mut va) = (
                    Vec::with_capacity(run.points.len() * 3),
                    Vec::with_capacity(run.axes.len() * 3),
                    Vec::with_capacity(run.axes.len() * 3),
                );
                for p in &run.points {
                    push_xyz(&mut pts, p.x, p.y, p.z);
                }
                for (u, v) in &run.axes {
                    push_xyz(&mut ua, u.x, u.y, u.z);
                    push_xyz(&mut va, v.x, v.y, v.z);
                }
                out.push((pts, ua, va, run.closed));
            }
            return out;
        }
        let mut pts = Vec::with_capacity(self.curve_points.len() * 3);
        for p in &self.curve_points {
            push_xyz(&mut pts, p.x, p.y, p.z);
        }
        let (us, vs, closed) = smooth_frames(&self.curve_points, self.tangents.as_ref());
        let (mut ua, mut va) = (Vec::with_capacity(us.len() * 3), Vec::with_capacity(vs.len() * 3));
        for u in &us {
            push_xyz(&mut ua, u.x, u.y, u.z);
        }
        for v in &vs {
            push_xyz(&mut va, v.x, v.y, v.z);
        }
        vec![(pts, ua, va, closed)]
    }
}

/// Share the smooth run's seam and roll between the CPU mesh and GPU record.
pub(super) fn smooth_frames(
    points: &[Point3<f64>],
    tangents: Option<&SweepTangents>,
) -> (Vec<Vector3<f64>>, Vec<Vector3<f64>>, bool) {
    match tangents.filter(|t| t.vectors().len() == points.len()) {
        Some(SweepTangents::Periodic(t)) => {
            let (u, v) = super::rmf_along(t);
            (u, v, true)
        }
        Some(SweepTangents::Evaluated(t)) => {
            let (u, v) = super::curve_frames(t, &Vector3::z());
            (u, v, false)
        }
        None => {
            let (_, u, v) = super::build_tube_rmf(points);
            (u, v, false)
        }
    }
}

#[cfg(test)]
#[path = "disk_plan_tests.rs"]
mod tests;
