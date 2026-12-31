// SPDX-License-Identifier: MPL-2.0
//! Cylindrical and revolved faces on an even grid, whatever their neighbours do.
//!
//! Some exporters write one plane face with openings as several filled faces
//! on top of each other. Closing such a solid lets the per-element pass turn
//! those faces against each other, and the overlap then flickers (#14983). Its
//! round faces therefore keep an even grid and its seams stay as they were.
use super::analytic_plan::checked_mesh_capacities;
use super::plan::FaceGeometry;
use crate::{scale_segments, Point3, TessellationQuality};
use std::f64::consts::{PI, TAU};

/// Rows of `cols` points each, joined by two triangles per cell.
#[derive(Debug, Clone)]
pub(super) struct EvenGrid {
    positions: Vec<f32>,
    cols: usize,
    /// The rows step round the axis, not the columns: cells wind the other way.
    rows_turn: bool,
}

impl EvenGrid {
    /// `None` for a grid above the ceilings of every analytic face.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn new(
        rows: usize,
        cols: usize,
        rows_turn: bool,
        rtc: (f64, f64, f64),
        point: &dyn Fn(usize, usize) -> Point3<f64>,
    ) -> Option<Self> {
        let cells = rows.saturating_sub(1).saturating_mul(cols.saturating_sub(1));
        let (floats, _) = checked_mesh_capacities(rows.saturating_mul(cols), cells.saturating_mul(2)).ok()?;
        let mut positions = Vec::with_capacity(floats);
        for row in 0..rows {
            for col in 0..cols {
                let p = point(row, col);
                positions.extend_from_slice(&[
                    (p.x - rtc.0) as f32,
                    (p.y - rtc.1) as f32,
                    (p.z - rtc.2) as f32,
                ]);
            }
        }
        Some(Self { positions, cols, rows_turn })
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn evaluate(self) -> (Vec<f32>, Vec<u32>) {
        let rows = self.positions.len() / 3 / self.cols;
        let mut indices = Vec::with_capacity((rows - 1) * (self.cols - 1) * 6);
        for row in 0..rows - 1 {
            for col in 0..self.cols - 1 {
                let a = (row * self.cols + col) as u32;
                let up = a + self.cols as u32;
                indices.extend_from_slice(&if self.rows_turn {
                    [a, up, up + 1, a, up + 1, a + 1]
                } else {
                    [a, a + 1, up + 1, a, up + 1, up]
                });
            }
        }
        (self.positions, indices)
    }
}

/// The first angle a face covers and how far it goes on, from one of its rims.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn extent(rim: &[(f64, f64)], full_turn: bool) -> Option<(f64, f64)> {
    if full_turn {
        return Some((0.0, TAU));
    }
    Some((rim.first()?.1, rim.last()?.0))
}

impl FaceGeometry {
    pub(super) fn is_round(&self) -> bool {
        matches!(self, Self::Cylinder(_) | Self::Revolution(_))
    }

    /// Step a cylindrical or revolved face evenly round its axis, about every
    /// ten degrees, instead of at the points of its own edges. A face whose
    /// even grid would be too large keeps the points of its edges.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn step_evenly(&mut self, quality: TessellationQuality) {
        let grid = match self {
            Self::Cylinder(c) => extent(&c.bottom_rim, c.full_turn).and_then(|(start, span)| {
                let height = c.max_z - c.min_z;
                let around = scale_segments((span / (PI / 18.0)).ceil() as usize, 6, 32, quality);
                let up = scale_segments((height / (c.radius * 2.0)).ceil() as usize, 1, 8, quality);
                EvenGrid::new(up + 1, around + 1, false, c.rtc, &|row, col| {
                    let z = c.min_z + (height * row as f64 / up as f64);
                    let angle = start + (span * col as f64 / around as f64);
                    let local = Point3::new(c.radius * angle.cos(), c.radius * angle.sin(), z);
                    c.axis_transform.transform_point(&local)
                })
            }),
            Self::Revolution(r) => extent(&r.first_rim, r.full_turn).and_then(|(start, span)| {
                let around = scale_segments((span / (TAU / 36.0)).ceil() as usize, 4, 48, quality);
                EvenGrid::new(around + 1, r.local_profile.len(), true, r.rtc, &|row, col| {
                    let v = start + span * (row as f64) / (around as f64) - r.natural_angle;
                    let (cos, sin) = (v.cos(), v.sin());
                    let (rx, ry, z) = r.local_profile[col];
                    r.axis_origin
                        + r.axis_x * (rx * cos - ry * sin)
                        + r.axis_y * (rx * sin + ry * cos)
                        + r.axis_dir * z
                })
            }),
            _ => None,
        };
        if let Some(grid) = grid {
            *self = Self::Even(grid);
        }
    }
}

#[cfg(test)]
#[path = "even_steps_tests.rs"]
mod tests;
