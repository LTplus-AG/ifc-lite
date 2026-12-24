// SPDX-License-Identifier: MPL-2.0
//! Decoded f64 loops of a planar face, before triangle emission.
use super::super::helpers::push_rebased;
use crate::triangulation::triangulate_planar_face;
use crate::{Error, Point3, Result};
#[derive(Debug, Clone)]
pub(super) struct PlanarPlan {
    pub(super) outer: Vec<Point3<f64>>,
    pub(super) hole_points: Vec<Vec<Point3<f64>>>,
    pub(super) rtc: (f64, f64, f64),
}
impl PlanarPlan {
    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let Self {
            outer,
            hole_points,
            rtc,
        } = self;
        let mut positions = Vec::with_capacity(
            (outer.len() + hole_points.iter().map(|h| h.len()).sum::<usize>()) * 3,
        );
        push_rebased(
            &mut positions,
            outer.iter().chain(hole_points.iter().flatten()),
            rtc,
        );

        let indices = triangulate_planar_face(&outer, &hole_points)
            .map_err(|error| Error::geometry(error.to_string()))?;

        Ok((positions, indices))
    }
}
