// SPDX-License-Identifier: MPL-2.0
//! Decoded f64 loops and analytic patch parameters, before triangle emission.
use super::super::helpers::push_rebased;
use crate::triangulation::triangulate_planar_face;
use crate::{Error, Point3, Result};
use nalgebra::{Matrix4, Vector3};

#[path = "cylinder_grid.rs"]
mod grid;
#[path = "analytic_strip.rs"]
mod strip;

/// Hard per-face ceilings for cylindrical and revolved patches so hostile
/// boundary or profile lists cannot allocate quadratic or overflowing
/// vertex/index buffers (including on 32-bit wasm).
const MAX_ANALYTIC_VERTICES: usize = 262_144;
const MAX_ANALYTIC_TRIANGLES: usize = 524_288;

fn checked_mesh_capacities(verts: usize, tris: usize) -> Result<(usize, usize)> {
    if verts > MAX_ANALYTIC_VERTICES
        || tris > MAX_ANALYTIC_TRIANGLES
        || u32::try_from(verts).is_err()
    {
        return Err(Error::geometry(format!(
            "analytic face exceeds mesh budget ({verts} vertices, {tris} triangles)"
        )));
    }
    let pos_cap = verts
        .checked_mul(3)
        .ok_or_else(|| Error::geometry("analytic face position capacity overflow".to_string()))?;
    let idx_cap = tris
        .checked_mul(3)
        .ok_or_else(|| Error::geometry("analytic face index capacity overflow".to_string()))?;
    Ok((pos_cap, idx_cap))
}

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

#[derive(Debug, Clone)]
pub(super) struct CylinderPlan {
    pub(super) radius: f64,
    pub(super) axis_transform: Matrix4<f64>,
    pub(super) min_z: f64,
    pub(super) max_z: f64,
    pub(super) bottom_rim: Vec<(f64, f64)>,
    pub(super) top_rim: Vec<(f64, f64)>,
    pub(super) interior_heights: Vec<f64>,
    pub(super) start_mid_heights: Vec<f64>,
    pub(super) end_mid_heights: Vec<f64>,
    pub(super) full_turn: bool,
    pub(super) rtc: (f64, f64, f64),
}
impl CylinderPlan {
    pub(super) fn checked_counts(&self) -> Result<(usize, usize)> {
        let nb = self.bottom_rim.len();
        let nt = self.top_rim.len();
        if nb < 2 || nt < 2 {
            return Ok((0, 0));
        }
        let (ms, me) = if self.full_turn {
            (0, 0)
        } else {
            (self.start_mid_heights.len(), self.end_mid_heights.len())
        };
        // The interior grid adds two triangles per extra vertex while
        // keeping the entire boundary intact (triangulated disk).
        let inner = (nb - 1)
            .checked_mul(self.interior_heights.len())
            .ok_or_else(|| Error::geometry("cylinder grid size overflow".to_string()))?;
        let verts = nb
            .checked_add(nt)
            .and_then(|v| v.checked_add(ms))
            .and_then(|v| v.checked_add(me))
            .and_then(|v| v.checked_add(inner))
            .ok_or_else(|| Error::geometry("cylindrical face vertex count overflow".to_string()))?;
        let tris = if self.full_turn {
            nb.checked_add(nt)
        } else {
            (nb - 1)
                .checked_add(nt - 1)
                .and_then(|t| t.checked_add(ms))
                .and_then(|t| t.checked_add(me))
                .and_then(|t| t.checked_add(inner.checked_mul(2)?))
        }
        .ok_or_else(|| Error::geometry("cylindrical face triangle count overflow".to_string()))?;
        checked_mesh_capacities(verts, tris)
    }

    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let (pos_cap, idx_cap) = self.checked_counts()?;
        if pos_cap == 0 || idx_cap == 0 {
            return Ok((Vec::new(), Vec::new()));
        }
        let Self {
            radius,
            axis_transform,
            min_z,
            max_z,
            ref bottom_rim,
            ref top_rim,
            ref start_mid_heights,
            ref end_mid_heights,
            ref interior_heights,
            full_turn,
            rtc,
        } = self;
        let nb = bottom_rim.len();
        let nt = top_rim.len();
        let mut positions = Vec::with_capacity(pos_cap);
        let push_cyl = |positions: &mut Vec<f32>, angle: f64, z: f64| {
            let local_point = Point3::new(radius * angle.cos(), radius * angle.sin(), z);
            let world_point = axis_transform.transform_point(&local_point);
            positions.push((world_point.x - rtc.0) as f32);
            positions.push((world_point.y - rtc.1) as f32);
            positions.push((world_point.z - rtc.2) as f32);
        };
        for &(_, angle) in bottom_rim {
            push_cyl(&mut positions, angle, min_z);
        }
        for &(_, angle) in top_rim {
            push_cyl(&mut positions, angle, max_z);
        }

        let mut indices = Vec::with_capacity(idx_cap);
        if full_turn {
            strip::stitch_cyclic_strip(0, bottom_rim, nb as u32, top_rim, &mut indices);
        } else {
            let start_mid_base = (nb + nt) as u32;
            let start_angle = bottom_rim[0].1;
            for &z in start_mid_heights {
                push_cyl(&mut positions, start_angle, z);
            }
            let end_mid_base = start_mid_base + start_mid_heights.len() as u32;
            let end_angle = bottom_rim[nb - 1].1;
            for &z in end_mid_heights {
                push_cyl(&mut positions, end_angle, z);
            }
            if interior_heights.is_empty() {
                strip::stitch_partial_cylinder_strip(
                    bottom_rim,
                    top_rim,
                    (start_mid_base, start_mid_heights.len()),
                    (end_mid_base, end_mid_heights.len()),
                    &mut indices,
                );
            } else {
                grid::stitch(&self, &mut indices, |a, z| push_cyl(&mut positions, a, z));
            }
        }

        Ok((positions, indices))
    }
}

#[derive(Debug, Clone)]
pub(super) struct RevolutionPlan {
    pub(super) axis_origin: Point3<f64>,
    pub(super) axis_x: Vector3<f64>,
    pub(super) axis_y: Vector3<f64>,
    pub(super) axis_dir: Vector3<f64>,
    pub(super) local_profile: Vec<(f64, f64, f64)>,
    pub(super) first_rim: Vec<(f64, f64)>,
    pub(super) second_rim: Vec<(f64, f64)>,
    pub(super) full_turn: bool,
    pub(super) natural_angle: f64,
    pub(super) rtc: (f64, f64, f64),
}
impl RevolutionPlan {
    pub(super) fn checked_counts(&self) -> Result<(usize, usize)> {
        let n_v = self.local_profile.len();
        let n0 = self.first_rim.len();
        let n1 = self.second_rim.len();
        if n_v < 2 || n0 < 2 || n1 < 2 {
            return Ok((0, 0));
        }
        let lo_rows = n_v / 2;
        let hi_rows = n_v - lo_rows;
        let verts = lo_rows
            .checked_mul(n0)
            .and_then(|a| hi_rows.checked_mul(n1).and_then(|b| a.checked_add(b)))
            .ok_or_else(|| Error::geometry("revolution face vertex count overflow".to_string()))?;
        let (lo_tris, mid_tris, hi_tris) = if self.full_turn {
            (
                (lo_rows - 1).checked_mul(2).and_then(|k| k.checked_mul(n0)),
                n0.checked_add(n1),
                (hi_rows - 1).checked_mul(2).and_then(|k| k.checked_mul(n1)),
            )
        } else {
            (
                (lo_rows - 1).checked_mul(2).and_then(|k| k.checked_mul(n0 - 1)),
                (n0 - 1).checked_add(n1 - 1),
                (hi_rows - 1).checked_mul(2).and_then(|k| k.checked_mul(n1 - 1)),
            )
        };
        let tris = lo_tris
            .and_then(|a| mid_tris.and_then(|b| a.checked_add(b)))
            .and_then(|ab| hi_tris.and_then(|c| ab.checked_add(c)))
            .ok_or_else(|| Error::geometry("revolution face triangle count overflow".to_string()))?;
        checked_mesh_capacities(verts, tris)
    }

    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let (pos_cap, idx_cap) = self.checked_counts()?;
        if pos_cap == 0 || idx_cap == 0 {
            return Ok((Vec::new(), Vec::new()));
        }
        let Self {
            axis_origin,
            axis_x,
            axis_y,
            axis_dir,
            local_profile,
            first_rim,
            second_rim,
            full_turn,
            natural_angle,
            rtc,
        } = self;
        let n_v = local_profile.len();
        let split = n_v / 2;
        let n0 = first_rim.len();
        let n1 = second_rim.len();
        let mut positions = Vec::with_capacity(pos_cap);
        for (j, &(rx, ry, z)) in local_profile.iter().enumerate() {
            let rim = if j < split { &first_rim } else { &second_rim };
            for &(_, boundary_angle) in rim {
                let v = boundary_angle - natural_angle;
                let (sin_v, cos_v) = v.sin_cos();
                let nrx = rx * cos_v - ry * sin_v;
                let nry = rx * sin_v + ry * cos_v;
                let world = axis_origin + axis_x * nrx + axis_y * nry + axis_dir * z;
                positions.push((world.x - rtc.0) as f32);
                positions.push((world.y - rtc.1) as f32);
                positions.push((world.z - rtc.2) as f32);
            }
        }

        let row_slice = |j: usize| -> (u32, &[(f64, f64)]) {
            if j < split {
                ((j * n0) as u32, first_rim.as_slice())
            } else {
                ((split * n0 + (j - split) * n1) as u32, second_rim.as_slice())
            }
        };
        let mut indices = Vec::with_capacity(idx_cap);
        for j in 0..(n_v - 1) {
            let (lo_base, lo_rim) = row_slice(j);
            let (hi_base, hi_rim) = row_slice(j + 1);
            if full_turn {
                strip::stitch_cyclic_strip(lo_base, lo_rim, hi_base, hi_rim, &mut indices);
            } else {
                strip::stitch_open_strip(lo_base, lo_rim, hi_base, hi_rim, &mut indices);
            }
        }

        Ok((positions, indices))
    }
}
