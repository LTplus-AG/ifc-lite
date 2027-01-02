// SPDX-License-Identifier: MPL-2.0
//! Decoded f64 loops and analytic patch parameters, before triangle emission.
use super::super::helpers::push_rebased;
use crate::triangulation::triangulate_planar_face;
use crate::{Error, Point3, Result};
use nalgebra::{Matrix4, Vector3};

#[path = "cylinder_grid.rs"]
mod grid;
#[path = "analytic_strip.rs"]
pub(super) mod strip;

/// Hard per-face ceilings for cylindrical and revolved patches so hostile
/// boundary or profile lists cannot allocate quadratic or overflowing
/// vertex/index buffers (including on 32-bit wasm).
const MAX_ANALYTIC_VERTICES: usize = 262_144;
const MAX_ANALYTIC_TRIANGLES: usize = 524_288;

/// Buffer lengths for a mesh within the ceilings. Callers count with saturating
/// products, so a face too large to count is refused here like any other.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn checked_mesh_capacities(verts: usize, tris: usize) -> Result<(usize, usize)> {
    if verts > MAX_ANALYTIC_VERTICES || tris > MAX_ANALYTIC_TRIANGLES {
        return Err(Error::geometry(format!(
            "analytic face exceeds mesh budget ({verts} vertices, {tris} triangles)"
        )));
    }
    Ok((verts * 3, tris * 3))
}

#[derive(Debug, Clone)]
pub(super) struct PlanarPlan {
    pub(super) outer: Vec<Point3<f64>>,
    pub(super) hole_points: Vec<Vec<Point3<f64>>>,
    pub(super) rtc: (f64, f64, f64),
    /// Its triangles, if they are known before it is evaluated.
    pub(super) triangles: Option<Vec<u32>>,
}
impl PlanarPlan {
    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let Self {
            outer,
            hole_points,
            rtc,
            triangles,
        } = self;
        let mut positions = Vec::with_capacity(
            (outer.len() + hole_points.iter().map(|h| h.len()).sum::<usize>()) * 3,
        );
        push_rebased(
            &mut positions,
            outer.iter().chain(hole_points.iter().flatten()),
            rtc,
        );

        let indices = match triangles {
            Some(triangles) => triangles,
            None => triangulate_planar_face(&outer, &hole_points)
                .map_err(|error| Error::geometry(error.to_string()))?,
        };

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
    /// A shallow strip with no edge along its bottom rim.
    pub(super) bare: bool,
    /// The points of the bottom and of the top rim as the file's edge gives
    /// them, where a corner of the face lies off the radius; else empty (#14983).
    pub(super) rim_points: [Vec<Point3<f64>>; 2],
    pub(super) rtc: (f64, f64, f64),
}
impl CylinderPlan {
    pub(super) fn checked_counts(&self) -> Result<(usize, usize)> {
        let nb = self.bottom_rim.len();
        let nt = self.top_rim.len();
        if nb < 2 || nt < 2 {
            return Ok((0, 0));
        }
        let mids = if self.full_turn {
            0
        } else {
            self.start_mid_heights.len() + self.end_mid_heights.len()
        };
        // The interior grid adds two triangles per extra vertex while
        // keeping the entire boundary intact (triangulated disk).
        let inner = (nb - 1).saturating_mul(self.interior_heights.len());
        let tris = if self.full_turn {
            nb + nt
        } else {
            (nb + nt - 2 + mids).saturating_add(inner.saturating_mul(2))
        };
        checked_mesh_capacities((nb + nt + mids).saturating_add(inner), tris)
    }

    /// Append the world position at `angle` and height `z`, less the RTC offset.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn push(&self, positions: &mut Vec<f32>, angle: f64, z: f64) {
        let local = Point3::new(self.radius * angle.cos(), self.radius * angle.sin(), z);
        let world = self.axis_transform.transform_point(&local);
        positions.extend_from_slice(&[
            (world.x - self.rtc.0) as f32,
            (world.y - self.rtc.1) as f32,
            (world.z - self.rtc.2) as f32,
        ]);
    }

    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let (pos_cap, idx_cap) = self.checked_counts()?;
        if pos_cap == 0 || idx_cap == 0 {
            return Ok((Vec::new(), Vec::new()));
        }
        let mut positions = Vec::with_capacity(pos_cap);
        let mut indices = Vec::with_capacity(idx_cap);
        let rims = [(&self.bottom_rim, self.min_z), (&self.top_rim, self.max_z)];
        for ((rim, z), own) in rims.into_iter().zip(&self.rim_points) {
            // These are not put back on the radius: the face beside this one
            // has these very points.
            push_rebased(&mut positions, own, self.rtc);
            if own.is_empty() {
                for &(_, angle) in rim {
                    self.push(&mut positions, angle, z);
                }
            }
        }
        let nb = self.bottom_rim.len();
        let bottom = (0, self.bottom_rim.as_slice());
        let top = (nb as u32, self.top_rim.as_slice());
        if self.full_turn {
            strip::stitch_cyclic_strip(bottom, top, &mut indices);
            return Ok((positions, indices));
        }
        let ends = [
            (self.bottom_rim[0].1, &self.start_mid_heights),
            (self.bottom_rim[nb - 1].1, &self.end_mid_heights),
        ];
        for (angle, heights) in ends {
            for &z in heights {
                self.push(&mut positions, angle, z);
            }
        }
        if self.interior_heights.is_empty() {
            let start_mid = (top.0 + self.top_rim.len() as u32, self.start_mid_heights.len());
            let end_mid = (start_mid.0 + start_mid.1 as u32, self.end_mid_heights.len());
            strip::stitch_open_strip(bottom, top, start_mid, end_mid, &mut indices);
        } else {
            grid::stitch(&self, &mut positions, &mut indices);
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
        let verts = lo_rows.saturating_mul(n0).saturating_add(hi_rows.saturating_mul(n1));
        // Two triangles per cell between equal rows, and one per step of
        // either rim across the middle band. A full turn also closes the ring.
        let open = usize::from(!self.full_turn);
        let tris = (2 * lo_rows - 1)
            .saturating_mul(n0 - open)
            .saturating_add((2 * hi_rows - 1).saturating_mul(n1 - open));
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
                positions.extend_from_slice(&[
                    (world.x - rtc.0) as f32,
                    (world.y - rtc.1) as f32,
                    (world.z - rtc.2) as f32,
                ]);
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
            if full_turn {
                strip::stitch_cyclic_strip(row_slice(j), row_slice(j + 1), &mut indices);
            } else {
                strip::stitch_open_strip(row_slice(j), row_slice(j + 1), (0, 0), (0, 0), &mut indices);
            }
        }

        Ok((positions, indices))
    }
}
