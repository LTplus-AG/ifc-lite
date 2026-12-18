// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::limits::Budget;
use crate::{CityError, Diagnostic, DisplayTessellation};
use serde_json::Value;
use std::collections::HashSet;
use std::fmt;

#[derive(Clone, Copy)]
pub(crate) struct SourcePrecision {
    scale: [f64; 3],
    pub label: &'static str,
}

impl fmt::Display for DisplayTessellation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "plane band {:.9} m (grid limit {:.9} m)",
            self.plane_band_m, self.grid_limit_m
        )
    }
}

impl SourcePrecision {
    pub(crate) const fn new(scale: [f64; 3], label: &'static str) -> Self {
        Self { scale, label }
    }

    /// Require the authored positions to match this profile's zero-based
    /// lattice. Off-grid source polygons still get ordinary strict admission.
    pub(crate) fn matches_grid(self, points: &[[f64; 3]]) -> bool {
        points.iter().all(|point| {
            point
                .iter()
                .zip(self.scale)
                .all(|(&v, step)| v.abs() <= 1e7 && ((v / step).round() * step - v).abs() <= 3e-9)
        })
    }

    /// Use integer grid differences to check the projected winding. Subtracting
    /// large f64 world coordinates can otherwise turn an exactly collinear
    /// triple into a microscopic triangle in the tessellator's projection.
    pub(crate) fn projected_winding(
        self,
        [a, b, c]: [[f64; 3]; 3],
        [u, v]: [usize; 2],
    ) -> Option<i128> {
        let ticks = |point: [f64; 3], axis| {
            let difference: f64 = (point[axis] - a[axis]) / self.scale[axis];
            let nearest = difference.round();
            // Keep the determinant and its intermediate products inside i128.
            // Reject grid differences that cannot be resolved at this origin.
            (nearest.abs() <= (1_u64 << 53) as f64 && (difference - nearest).abs() <= 0.01)
                .then_some(nearest as i128)
        };
        Some((ticks(b, u)? * ticks(c, v)? - ticks(b, v)? * ticks(c, u)?).signum())
    }

    pub(crate) fn plane_band(
        self,
        normal: [f64; 3],
        min: f64,
        max: f64,
    ) -> Result<DisplayTessellation, CityError> {
        // Rounding by at most half a cell on every axis puts a sample within
        // half the projected cell width of a plane. A freely translated plane
        // parallel to Newell's normal can contain the samples in that band
        // exactly when their signed distance range fits in one projected cell.
        let limit = normal
            .iter()
            .zip(self.scale)
            .map(|(n, s)| n.abs() * s)
            .sum::<f64>();
        let band = DisplayTessellation {
            plane_band_m: max - min,
            grid_limit_m: limit,
        };
        // Allow a few f64 ulps at projected coordinate magnitudes (including UTM).
        if band.plane_band_m <= limit + 3e-9 {
            Ok(band)
        } else {
            Err(CityError::Invalid(format!(
                "non-planar surface exceeds {} {band}",
                self.label
            )))
        }
    }
}

pub(crate) fn mark_display_only(metadata: &mut Value) {
    metadata["geometryUse"] = Value::String("display-only".into());
}

pub(crate) fn record_display_face(
    diagnostics: &mut Vec<Diagnostic>,
    budget: &mut Budget<'_>,
    id: &str,
    message: String,
) -> Result<(), CityError> {
    // Include the fixed-size face marker and diagnostic fields as well as
    // user-supplied object IDs which would otherwise be cloned on every face.
    budget.output_metadata_bytes(id.len().saturating_add(message.len()).saturating_add(192))?;
    diagnostics.push(Diagnostic {
        code: "surface_quantization_accepted".into(),
        object_id: Some(id.into()),
        message,
    });
    Ok(())
}

// A projection can make an original 3D boundary edge appear redundant to the
// triangulator. Keep the boundary exactly so adjacent faces can share it.
pub(crate) fn check_boundary_edges(
    ring_lengths: impl Iterator<Item = usize>,
    indices: &[usize],
    source: &str,
) -> Result<(), CityError> {
    let edge = |a: usize, b: usize| (a.min(b), a.max(b));
    let mut boundary = HashSet::new();
    let mut start = 0;
    for len in ring_lengths {
        boundary.extend((0..len).map(|i| edge(start + i, start + (i + 1) % len)));
        start += len;
    }
    let mut interior = HashSet::new();
    let mut paired = HashSet::new();
    for t in indices.chunks_exact(3) {
        for e in [edge(t[0], t[1]), edge(t[1], t[2]), edge(t[2], t[0])] {
            if boundary.remove(&e) || interior.remove(&e) {
                paired.insert(e);
            } else if paired.contains(&e) {
                return Err(CityError::Invalid(format!(
                    "{source} tessellation repeats an edge"
                )));
            } else {
                interior.insert(e);
            }
        }
    }
    if !boundary.is_empty() || !interior.is_empty() {
        return Err(CityError::Invalid(format!(
            "{source} tessellation does not preserve ring edges"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::SourcePrecision;

    #[test]
    fn projected_grid_winding_detects_source_collinearity() {
        // Vienna inner-city control: these surveyed XY samples lie on one
        // millimetre-grid line.
        let grid = SourcePrecision::new([0.001; 3], "Vienna LoD2.1");
        let triangle = [
            [2754.963, 341075.285, 38.73],
            [2754.064, 341073.991, 38.73],
            [2753.165, 341072.697, 38.73],
        ];
        assert_eq!(grid.projected_winding(triangle, [0, 1]), Some(0));
    }
}
