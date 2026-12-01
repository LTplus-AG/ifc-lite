// SPDX-License-Identifier: MPL-2.0
//! Owned edge samples and tube parameters before tube construction.
use crate::Mesh;
use nalgebra::{Point3, Vector3};

#[derive(Debug, Clone)]
pub(crate) struct EdgePlan {
    pub(super) points: Vec<Point3<f64>>,
    /// The member's unit `Axis`, in the edge's frame; `None` takes the default.
    pub(super) axis: Option<Vector3<f64>>,
    /// In file units.
    pub(super) half_width: f64,
    /// `points` were rebased by the model RTC in f64 (`Mesh::rtc_applied`).
    pub(super) rtc_applied: bool,
}

impl EdgePlan {
    pub(crate) fn evaluate(&self) -> Mesh {
        let mut mesh = super::tube_mesh(&self.points, self.axis, self.half_width);
        mesh.rtc_applied = self.rtc_applied;
        mesh
    }
}

#[cfg(test)]
#[path = "structural_edge_plan_tests.rs"]
mod tests;
