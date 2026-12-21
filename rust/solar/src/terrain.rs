// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use serde::Deserialize;
use serde_json::{json, Value};
use std::f64::consts::TAU;

const EARTH_RADIUS: f64 = 6_371_008.8;
const HORIZON_BINS: usize = 720;

#[derive(Deserialize)]
struct Grid {
    size: usize,
    step: f64,
    heights: Vec<f64>,
}

impl Grid {
    fn validate(&self, name: &str) -> Result<(), String> {
        if !(3..=257).contains(&self.size)
            || self.size.is_multiple_of(2)
            || self.heights.len() != self.size * self.size
            || !self.step.is_finite()
            || self.step <= 0.0
            || !self.extent().is_finite()
            || self.heights.iter().any(|height| !height.is_finite())
        {
            return Err(format!("Invalid {name} terrain grid"));
        }
        Ok(())
    }

    fn extent(&self) -> f64 {
        (self.size / 2) as f64 * self.step
    }

    fn sample(&self, east: f64, north: f64) -> f64 {
        let center = (self.size / 2) as f64;
        let last = (self.size - 1) as f64;
        let x = (east / self.step + center).clamp(0.0, last);
        let y = (north / self.step + center).clamp(0.0, last);
        let col = (x as usize).min(self.size - 2);
        let row = (y as usize).min(self.size - 2);
        let tx = x - col as f64;
        let ty = y - row as f64;
        let index = row * self.size + col;
        let south = self.heights[index] * (1.0 - tx) + self.heights[index + 1] * tx;
        let north =
            self.heights[index + self.size] * (1.0 - tx) + self.heights[index + self.size + 1] * tx;
        south * (1.0 - ty) + north * ty
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerrainInput {
    near: Grid,
    far: Grid,
    east: [f64; 3],
    north: [f64; 3],
    origin: [f64; 3],
    observer_height: f64,
}

impl TerrainInput {
    // Horizon angles describe one viewpoint only. Preserve all distant DEM
    // samples so each receiver can trace its own ray to the first surface.
    fn distant_axis(&self) -> Vec<f64> {
        let edge = self.near.extent();
        let mut axis: Vec<_> = (0..self.far.size)
            .map(|i| (i as f64 - (self.far.size / 2) as f64) * self.far.step)
            .chain([-edge, edge])
            .collect();
        axis.sort_unstable_by(f64::total_cmp);
        axis.dedup();
        axis
    }

    fn altitude(&self, e: f64, n: f64) -> f64 {
        self.far.sample(e, n) - (e * e + n * n) / (2.0 * EARTH_RADIUS)
    }

    fn boundary_axis(&self, mut axis: Vec<f64>) -> Vec<f64> {
        let edge = self.near.extent();
        axis.retain(|v| v.abs() <= edge);
        axis.extend(
            (0..self.near.size).map(|i| (i as f64 - (self.near.size / 2) as f64) * self.near.step),
        );
        axis.sort_unstable_by(f64::total_cmp);
        axis.dedup();
        axis
    }

    // The seam includes extra vertices from both grids. Interpolate its two
    // edges exactly as meshed, including curvature at the far vertices.
    fn far_edge(&self, axis: &[f64], east: f64, north: f64) -> f64 {
        let vertical = east.abs() >= north.abs();
        let edge = self.near.extent();
        let t = if vertical { north } else { east };
        let i = axis.partition_point(|v| *v <= t).clamp(1, axis.len() - 1);
        let (lo, hi) = (axis[i - 1], axis[i]);
        let fraction = ((t - lo) / (hi - lo)).clamp(0., 1.);
        let sample = |v| {
            let (x, y) = if vertical {
                (edge.copysign(east), v)
            } else {
                (v, edge.copysign(north))
            };
            self.altitude(x, y)
        };
        sample(lo) * (1. - fraction) + sample(hi) * fraction
    }

    fn distant_mesh(&self, orientation: f64) -> Vec<f64> {
        let axis = self.distant_axis();
        let edge = self.near.extent();
        let point = |e: f64, n: f64, near: bool| {
            let altitude = if near {
                self.near.sample(e, n)
            } else if e.abs().max(n.abs()) == edge {
                self.far_edge(&axis, e, n)
            } else {
                self.altitude(e, n)
            };
            let mut p: [f64; 3] =
                std::array::from_fn(|i| self.origin[i] + e * self.east[i] + n * self.north[i]);
            p[1] += altitude;
            p
        };
        let mut out = Vec::new();
        let mut quad = |a: [f64; 3], b: [f64; 3], c: [f64; 3], d: [f64; 3], seam: bool| {
            let start = d[1] - a[1];
            let end = c[1] - b[1];
            if seam && start * end < 0. {
                // Split the wall where the linear rims meet, avoiding a bow tie.
                let t = start / (start - end);
                let p = std::array::from_fn(|i| a[i] + t * (b[i] - a[i]));
                for v in if orientation > 0. { [a,p,d,p,b,c] } else { [a,d,p,p,c,b] } {
                    out.extend(v);
                }
                return;
            }
            let order = if orientation > 0. {
                [a, b, c, a, c, d]
            } else {
                [a, c, b, a, d, c]
            };
            for v in order {
                out.extend(v);
            }
        };
        for x in axis.windows(2) {
            for z in axis.windows(2) {
                if x[0] >= -edge && x[1] <= edge && z[0] >= -edge && z[1] <= edge {
                    continue;
                }
                quad(
                    point(x[0], z[0], false),
                    point(x[1], z[0], false),
                    point(x[1], z[1], false),
                    point(x[0], z[1], false),
                    false,
                );
            }
        }
        // Stitch the two elevation resolutions at the shared square boundary.
        let axis = self.boundary_axis(axis.clone());
        for side in [-edge, edge] {
            for t in axis.windows(2) {
                for swap in [false, true] {
                    let vertex = |v, near| {
                        if swap {
                            point(side, v, near)
                        } else {
                            point(v, side, near)
                        }
                    };
                    // Traverse the near rim opposite the adjacent near tile.
                    // When the far grid rises, all four walls face the site.
                    let (a, b) = if swap == (side > 0.) { (t[1], t[0]) } else { (t[0], t[1]) };
                    quad(vertex(a, true), vertex(b, true), vertex(b, false), vertex(a, false), true);
                }
            }
        }
        out
    }

    fn triangles(&self, orientation: f64) -> Vec<f64> {
        let grid = &self.near;
        let center = (grid.size / 2) as f64;
        let points: Vec<[f64; 3]> = grid
            .heights
            .iter()
            .enumerate()
            .map(|(index, height)| {
                let east = ((index % grid.size) as f64 - center) * grid.step;
                let north = ((index / grid.size) as f64 - center) * grid.step;
                let [x, y, z] = std::array::from_fn(|axis| {
                    self.origin[axis] + east * self.east[axis] + north * self.north[axis]
                });
                [x, y + height, z]
            })
            .collect();
        let mut triangles = Vec::with_capacity((grid.size - 1).pow(2) * 18);
        for row in 0..grid.size - 1 {
            for col in 0..grid.size - 1 {
                let sw = row * grid.size + col;
                let se = sw + 1;
                let nw = sw + grid.size;
                let ne = nw + 1;
                for [a, b, c] in [[sw, se, ne], [sw, ne, nw]] {
                    let [b, c] = if orientation > 0.0 { [b, c] } else { [c, b] };
                    triangles.extend(points[a]);
                    triangles.extend(points[b]);
                    triangles.extend(points[c]);
                }
            }
        }
        triangles
    }

    fn profiles(&self) -> Vec<Vec<[f64; 2]>> {
        let grid = self.distant_axis();
        (0..HORIZON_BINS)
            .map(|bin| {
                let (east, north) = (TAU * bin as f64 / HORIZON_BINS as f64).sin_cos();
                // Grid intersections use geographic distances. The profile
                // measures the same ray after placement in the viewer mesh.
                let component = |i: usize| east * self.east[i] + north * self.north[i];
                let scale = component(0).hypot(component(2));
                let axis = east.abs().max(north.abs());
                let start = self.near.extent() / axis;
                let end = self.far.extent() / axis;
                let mut ranges = vec![start, end];
                for component in [east, north] {
                    for coordinate in &grid {
                        let r = coordinate / component;
                        if r > start && r < end {
                            ranges.push(r);
                        }
                    }
                }
                ranges.sort_unstable_by(f64::total_cmp);
                ranges.dedup();
                // Along each planar triangle the elevation angle is monotone.
                // Evaluate both grid crossings and the SW-NE diagonal inside each quad.
                let mut points = Vec::new();
                for pair in ranges.windows(2) {
                    let [lo, hi] = [pair[0], pair[1]];
                    let bounds = |dir: f64| {
                        let i = grid
                            .partition_point(|x| *x <= dir * (lo + hi) / 2.)
                            .clamp(1, grid.len() - 1);
                        (grid[i - 1], grid[i])
                    };
                    let (x, u) = bounds(east);
                    let (y, v) = bounds(north);
                    let a = self.altitude(x, y);
                    let b = self.altitude(u, y);
                    let c = self.altitude(u, v);
                    let d = self.altitude(x, v);
                    let sample = |r: f64| {
                        let tx = ((r * east - x) / (u - x)).clamp(0., 1.);
                        let ty = ((r * north - y) / (v - y)).clamp(0., 1.);
                        let height = if tx >= ty {
                            a * (1. - tx) + b * (tx - ty) + c * ty
                        } else {
                            a * (1. - ty) + d * (ty - tx) + c * tx
                        };
                        (r, height)
                    };
                    if points.is_empty() {
                        let wall = self
                            .far_edge(&grid, east * start, north * start)
                            .max(self.near.sample(east * start, north * start));
                        points.push((lo, wall.max(sample(lo).1)));
                    }
                    let crossing = (x * (v - y) - y * (u - x)) / (east * (v - y) - north * (u - x));
                    if crossing > lo && crossing < hi {
                        points.push(sample(crossing));
                    }
                    points.push(sample(hi));
                }
                let mut profile = Vec::new();
                let mut peak = f64::NEG_INFINITY;
                for (range, height) in points {
                    let distance = range * scale;
                    let angle = (height - self.observer_height).atan2(distance).to_degrees();
                    // Retain successive records so a low ridge can hide a taller, farther one.
                    if angle > peak {
                        peak = angle;
                        profile.push([angle, distance]);
                    }
                }
                profile
            })
            .collect()
    }
}

/// Build a Y-up terrain mesh and the distant horizon in clockwise azimuth order.
pub fn terrain(input: &Value) -> Result<Value, String> {
    let input = TerrainInput::deserialize(input)
        .map_err(|error| format!("Invalid terrain input: {error}"))?;
    input.near.validate("near")?;
    input.far.validate("far")?;
    if input.far.extent() <= input.near.extent() {
        return Err("Far terrain grid must extend beyond the near grid".into());
    }
    let orientation = input.east[2] * input.north[0] - input.east[0] * input.north[2];
    if !orientation.is_finite()
        || orientation.abs() < 1e-8
        || input.east[1] != 0.0
        || input.north[1] != 0.0
    {
        return Err("Terrain east and north must span the viewer ground plane".into());
    }
    let triangles = input.triangles(orientation);
    let distant = input.distant_mesh(orientation);
    if triangles
        .iter()
        .chain(&distant)
        .any(|coordinate| !coordinate.is_finite())
    {
        return Err("Terrain vertex coordinates exceed the numeric range".into());
    }
    let profiles = input.profiles();
    let horizon: Vec<_> = profiles
        .iter()
        .map(|p| {
            p.last()
                .map(|v| v[0])
                .filter(|v| v.is_finite())
                .ok_or("Invalid terrain horizon")
        })
        .collect::<Result<_, _>>()?;
    Ok(
        json!({ "triangles": triangles, "distant": distant, "horizon": horizon, "profiles": profiles }),
    )
}

#[cfg(test)]
#[path = "terrain_tests.rs"]
mod tests;
