// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

mod heights;
mod mesh;
mod osm;
mod overlap;

type Point = [f64; 2];
type Ring = Vec<Point>;

const MAX_ELEMENTS: usize = 60_000;
const MAX_POINTS: usize = 300_000;
const MAX_RING: usize = 2_048;
const MAX_TRIANGLE_VALUES: usize = 3_000_000;
const MAX_COMPARISONS: usize = 8_000_000;

#[derive(Deserialize)]
struct Input {
    osm: osm::Response,
    latitude: f64,
    longitude: f64,
    east: [f64; 3],
    north: [f64; 3],
    origin: [f64; 3],
    radius: f64,
    #[serde(default)]
    excluded: HashSet<String>,
    #[serde(default)]
    overrides: HashMap<String, f64>,
    #[serde(default)]
    footprints: Vec<Vec<f64>>,
    #[serde(default, rename = "footprintTops")]
    footprint_tops: Vec<f64>,
    #[serde(default, rename = "footprintBases")]
    footprint_bases: Vec<f64>,
    ground: Ground,
}

#[derive(Deserialize)]
struct Ground {
    size: usize,
    step: f64,
    heights: Vec<f64>,
}

impl Ground {
    fn sample(&self, [east, north]: Point) -> f64 {
        let last = (self.size - 1) as f64;
        let x = (east / self.step + last * 0.5).clamp(0.0, last);
        let y = (north / self.step + last * 0.5).clamp(0.0, last);
        let (col, row) = (x.floor() as usize, y.floor() as usize);
        let (next_col, next_row) = ((col + 1).min(self.size - 1), (row + 1).min(self.size - 1));
        let (u, v) = (x.fract(), y.fract());
        let at = |r, c| self.heights[r * self.size + c];
        // Match the SW–NE diagonal used by terrain::Input::triangles.
        (1.0 - u.max(v)) * at(row, col)
            + u.min(v) * at(next_row, next_col)
            + (u - v).max(0.0) * at(row, next_col)
            + (v - u).max(0.0) * at(next_row, col)
    }
}

#[derive(Serialize)]
struct Row {
    key: String,
    name: String,
    height: f64,
    estimated: bool,
    duplicate: bool,
    triangles: Vec<f64>,
}

struct Polygon {
    excluded: bool,
    outline: bool,
    outer: Ring,
    holes: Vec<Ring>,
    roof: Option<mesh::RoofMesh>,
}

impl Polygon {
    pub(super) fn prepare_roof(&mut self, remaining: &mut usize) -> Result<&mesh::RoofMesh, String> {
        if self.roof.is_none() {
            let count = self.outer.len() + self.holes.iter().map(Vec::len).sum::<usize>();
            if count > MAX_RING {
                return Err("Building polygon vertex budget exceeded".into());
            }
            charge(remaining, count.saturating_mul(count))?;
            self.roof = Some(mesh::RoofMesh::new(self)?);
        }
        Ok(self.roof.as_ref().expect("roof initialized above"))
    }
}

#[derive(Clone, Copy)]
struct Bounds {
    min: Point,
    max: Point,
}

impl Bounds {
    fn of(ring: &[Point]) -> Self {
        let mut bounds = Self {
            min: ring[0],
            max: ring[0],
        };
        for &[x, y] in ring {
            bounds.min = [bounds.min[0].min(x), bounds.min[1].min(y)];
            bounds.max = [bounds.max[0].max(x), bounds.max[1].max(y)];
        }
        bounds
    }

    fn center(self) -> Point {
        [
            (self.min[0] + self.max[0]) * 0.5,
            (self.min[1] + self.max[1]) * 0.5,
        ]
    }

    fn intersects(self, other: Self) -> bool {
        self.max[0] > other.min[0]
            && other.max[0] > self.min[0]
            && self.max[1] > other.min[1]
            && other.max[1] > self.min[1]
    }

    fn union(self, other: Self) -> Self {
        Self {
            min: [self.min[0].min(other.min[0]), self.min[1].min(other.min[1])],
            max: [self.max[0].max(other.max[0]), self.max[1].max(other.max[1])],
        }
    }
}

impl Input {
    fn validate(&self) -> Result<(), String> {
        let vector_ok = |v: [f64; 3]| v.into_iter().all(|n| n.is_finite() && n.abs() <= 1.0e12);
        let determinant = self.east[0] * self.north[2] - self.east[2] * self.north[0];
        if !self.latitude.is_finite()
            || self.latitude.abs() > 90.0
            || !self.longitude.is_finite()
            || self.longitude.abs() > 180.0
            || !self.radius.is_finite()
            || !(0.0..=1.0e7).contains(&self.radius)
            || !vector_ok(self.origin)
            || !vector_ok(self.east)
            || !vector_ok(self.north)
            // Ground samples and IFC roof elevations use a horizontal site plane.
            || self.east[1] != 0.0
            || self.north[1] != 0.0
            || determinant.abs() < 1.0e-8
        {
            return Err("Invalid building site coordinates, basis or radius".into());
        }
        let ground = &self.ground;
        if !(1..=1024).contains(&ground.size)
            || ground.heights.len() != ground.size * ground.size
            || !ground.step.is_finite()
            || ground.step <= 0.0
            || ground
                .heights
                .iter()
                .any(|h| !h.is_finite() || h.abs() > 1.0e7)
        {
            return Err("Invalid building ground grid".into());
        }
        if self
            .overrides
            .values()
            .any(|h| !h.is_finite() || *h <= 0.0 || *h > 10_000.0)
        {
            return Err("Invalid building height override".into());
        }
        let mut coordinates = 0;
        if self.footprint_tops.len() != self.footprints.len()
            || self.footprint_bases.len() != self.footprints.len()
            || self
                .footprint_bases
                .iter()
                .zip(&self.footprint_tops)
                .any(|(base, top)| !base.is_finite() || !top.is_finite() || base > top)
        {
            return Err("Invalid IFC footprint elevations".into());
        }
        for ring in &self.footprints {
            coordinates += ring.len();
            if coordinates > MAX_POINTS * 2 {
                return Err("IFC footprint budget exceeded".into());
            }
            if ring.len() < 6
                || ring.len() % 2 != 0
                || ring.iter().any(|v| !v.is_finite() || v.abs() > 1.0e15)
            {
                return Err("Invalid IFC footprint polygon".into());
            }
        }
        Ok(())
    }

    fn place(&self, [east, north]: Point, height: f64) -> [f64; 3] {
        let mut p =
            std::array::from_fn(|i| self.origin[i] + east * self.east[i] + north * self.north[i]);
        p[1] += height;
        p
    }
}

fn charge(remaining: &mut usize, cost: usize) -> Result<(), String> {
    *remaining = remaining
        .checked_sub(cost)
        .ok_or("Building comparison budget exceeded")?;
    Ok(())
}

fn contains(ring: &[Point], [x, y]: Point) -> bool {
    edges(ring).fold(false, |inside, ([ax, ay], [bx, by])| {
        if (ay > y) != (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax {
            !inside
        } else {
            inside
        }
    })
}

// Ray parity is ambiguous at a touching vertex. Include boundary points
// when assigning a hole, checking the entire ring against each candidate.
fn encloses(outer: &[Point], hole: &[Point], remaining: &mut usize) -> Result<bool, String> {
    let inside = |p: Point| {
        contains(outer, p)
            || edges(outer).any(|(a, b)| {
                let length = (b[0] - a[0]).hypot(b[1] - a[1]);
                cross(a, b, p).abs() <= 1e-8 * length
                    && (0..2)
                        .all(|i| p[i] >= a[i].min(b[i]) - 1e-8 && p[i] <= a[i].max(b[i]) + 1e-8)
            })
    };
    for (a, b) in edges(hole) {
        if !inside(a) {
            return Ok(false);
        }
        // Split at boundary crossings and collinear vertices. Each open
        // interval lies entirely inside, outside, or on the boundary.
        let mut cuts = vec![0., 1.];
        let axis = usize::from((b[1] - a[1]).abs() > (b[0] - a[0]).abs());
        if a == b { continue; }
        for (c, d) in edges(outer) {
            let u = cross(c, d, a);
            let v = cross(c, d, b);
            let t = if cross(a, b, c) == 0. {
                (c[axis] - a[axis]) / (b[axis] - a[axis])
            } else if cross(a, b, c).signum() != cross(a, b, d).signum() && u != v {
                u / (u - v)
            } else {
                continue;
            };
            if t > 0. && t < 1. { cuts.push(t); }
        }
        cuts.sort_unstable_by(f64::total_cmp);
        cuts.dedup();
        charge(remaining, outer.len() * (cuts.len() - 2))?;
        for pair in cuts.windows(2) {
            let t = (pair[0] + pair[1]) * 0.5;
            if !inside(std::array::from_fn(|i| a[i] + t * (b[i] - a[i]))) {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn edges(ring: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    ring.iter()
        .copied()
        .zip(ring.iter().copied().cycle().skip(1))
}

fn cross([ax, ay]: Point, [bx, by]: Point, [cx, cy]: Point) -> f64 {
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

fn area(ring: &[Point]) -> f64 {
    edges(ring).map(|(a, b)| cross(ring[0], a, b)).sum::<f64>() * 0.5
}

fn inside_radius(polygon: &Polygon, radius: f64) -> bool {
    let touches = |ring: &[Point]| {
        edges(ring).any(|([ax, ay], [bx, by])| {
            let (dx, dy) = (bx - ax, by - ay);
            let t = (-(ax * dx + ay * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
            (ax + t * dx).hypot(ay + t * dy) <= radius
        })
    };
    if let Some(hole) = polygon.holes.iter().find(|hole| contains(hole, [0., 0.])) {
        return touches(hole);
    }
    contains(&polygon.outer, [0., 0.]) || touches(&polygon.outer)
}

pub fn buildings(input: &Value) -> Result<Value, String> {
    serde_json::to_value(solve(input, true)?).map_err(|e| e.to_string())
}

/// Refuse surroundings that `buildings` cannot build, on the same path but
/// without drawing. Its limit on drawn triangles is left out, and the comparisons
/// with IFC roofs count only if the caller has the `footprints`. A saved study has
/// none, so `buildings` can still refuse it with a message for a larger model.
pub fn check(input: &Value) -> Result<Value, String> {
    solve(input, false).map(|_| Value::Null)
}

fn solve(input: &Value, draw: bool) -> Result<Vec<Row>, String> {
    let mut input: Input = serde_json::from_value(input.clone())
        .map_err(|e| format!("Invalid building input: {e}"))?;
    input.validate()?;
    let mut remaining = MAX_COMPARISONS;
    input.osm.expand_groups(&mut input.excluded, &mut input.overrides, &mut remaining)?;
    input.osm.inherit_outer_tags(&mut remaining)?;
    let buildings = osm::collect(&input, &mut remaining)?;
    let footprints = overlap::Footprints::new(&input, &mut remaining)?;
    let mut rows = Vec::new();
    let mut values = 0;
    for mut building in buildings {
        let key = building.key;
        let (height, estimated) =
            heights::height(&building.tags, building.override_height);
        // Keep elevated parts separate even when a ground building spans their height.
        let minimum = heights::minimum(&building.tags);
        if minimum >= height {
            if building.override_height.is_some() {
                return Err(format!(
                    "Building '{key}' height override must exceed its minimum height"
                ));
            }
            continue;
        }
        let mut triangles = Vec::new();
        for polygon in &mut building.polygons {
            polygon.prepare_roof(&mut remaining)?;
        }
        let mut duplicate = true;
        for polygon in &building.polygons {
            let roof = polygon.roof.as_ref().expect("roof prepared above");
            let base = input.origin[1] + roof.ground(&input);
            if minimum <= 0.
                && footprints.covers(
                    roof.projected_triangles(&input),
                    base + minimum..=base + height,
                    &mut remaining,
                )?
            {
                continue;
            }
            duplicate = false;
            if draw && !building.excluded && !polygon.excluded && !polygon.outline {
                roof.append(
                    &input,
                    polygon,
                    &building.tags,
                    height,
                    &mut triangles,
                    &mut values,
                )?;
            }
        }
        if !draw {
            continue;
        }
        rows.push(Row {
            name: building
                .tags
                .get("name")
                .cloned()
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| key.clone()),
            key,
            height,
            estimated,
            duplicate,
            triangles,
        });
    }
    Ok(rows)
}

#[cfg(test)]
mod tests;
