// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod footprint;
mod contact;
mod optimisation;
mod pair;
mod search;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_14190;

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use self::footprint::{Bounds, Footprint};
use self::optimisation::optimise;

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const REFERENCE_WATTS: f64 = 430.0;

#[derive(Deserialize)]
struct Input {
    faces: Vec<Surface>,
    spec: PanelSpec,
    #[serde(default)]
    excluded: Vec<String>,
    #[serde(default)]
    pinned: Vec<Position>,
    fixed: Option<Vec<Position>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Surface {
    key: String,
    width: f64,
    height: f64,
    cell_size: Option<f64>,
    nx: f64,
    ny: f64,
    triangles: Vec<f64>,
    values: CellValues,
}

#[derive(Deserialize)]
struct CellValues {
    ac: Option<Vec<Option<f64>>>,
}

#[derive(Deserialize)]
struct PanelSpec {
    width: f64,
    height: f64,
    watts: f64,
    count: f64,
    margin: f64,
    gap: f64,
}

impl PanelSpec {
    fn validate(&self) -> Result<(), String> {
        let area = self.width * self.height;
        if [self.width, self.height, self.watts, self.stride(), area]
            .into_iter()
            .all(|n| n.is_finite() && n > 0.0)
            && [self.margin, self.gap]
                .into_iter()
                .all(|n| n.is_finite() && n >= 0.0)
            && safe_count(self.count)
        {
            Ok(())
        } else {
            Err("Invalid solar panel specification".into())
        }
    }

    fn stride(&self) -> f64 {
        self.width.max(self.height) + self.gap
    }
}

fn safe_count(n: f64) -> bool {
    (0.0..=MAX_SAFE_INTEGER).contains(&n) && n.fract() == 0.0
}

#[derive(Clone, Deserialize, Serialize)]
struct Position {
    key: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Position {
    fn tolerance(&self, spec: &PanelSpec) -> f64 {
        let size = spec.stride();
        (size * 1e-8).min(16.0 * f64::EPSILON * size.max(self.x.abs()).max(self.y.abs()))
    }

    fn bounds(&self) -> Bounds {
        Bounds {
            left: self.x,
            bottom: self.y,
            right: self.x + self.width,
            top: self.y + self.height,
        }
    }
}

#[derive(Clone, Serialize)]
struct ModulePlacement {
    #[serde(flatten)]
    position: Position,
    energy: f64,
}

struct WorkBudget(usize);

impl WorkBudget {
    fn spend(&mut self, cost: usize) -> Result<(), String> {
        self.0 = self
            .0
            .checked_sub(cost)
            .ok_or("Solar panel layout exceeds its work budget")?;
        Ok(())
    }
}

struct CandidateFace<'a> {
    surface: &'a Surface,
    footprint: Footprint,
    dx: f64,
    dy: f64,
}

impl<'a> CandidateFace<'a> {
    fn new(surface: &'a Surface, work: &mut WorkBudget) -> Result<Self, String> {
        if ![surface.width, surface.height]
            .into_iter()
            .all(|n| n.is_finite() && n > 0.0)
            || ![surface.nx, surface.ny]
                .into_iter()
                .all(|n| safe_count(n) && n > 0.0)
            || !safe_count(surface.nx * surface.ny)
            || surface.cell_size.is_some_and(|step| {
                // Apply the producer's own rule, so a rounded quotient such as
                // 0.30000000000000004 / 0.1 keeps its extra column.
                !step.is_finite()
                    || step <= 0.0
                    || [(surface.width, surface.nx), (surface.height, surface.ny)]
                        .iter()
                        .any(|&(extent, count)| (extent / step).ceil() != count)
            })
        {
            return Err(format!("Invalid grid for solar face {}", surface.key));
        }
        Ok(Self {
            surface,
            footprint: Footprint::new(surface, work)?,
            dx: surface.cell_size.unwrap_or(surface.width / surface.nx),
            dy: surface.cell_size.unwrap_or(surface.height / surface.ny),
        })
    }

    fn energy(
        &self,
        bounds: Bounds,
        spec: &PanelSpec,
        work: &mut WorkBudget,
    ) -> Result<Option<f64>, String> {
        let Some(ac) = &self.surface.values.ac else {
            return Ok(None);
        };
        let mut weighted = 0.0;
        let start_x = (bounds.left / self.dx).floor();
        let start_y = (bounds.bottom / self.dy).floor();
        let end_x = (bounds.right / self.dx).ceil();
        let end_y = (bounds.top / self.dy).ceil();
        if ![start_x, start_y, end_x, end_y]
            .into_iter()
            .any(f64::is_nan)
            && start_x.max(0.0) < end_x.min(self.surface.nx)
        {
            for y in start_y.max(0.0) as u64..end_y.min(self.surface.ny) as u64 {
                let overlap_y = bounds.top.min((y + 1) as f64 * self.dy)
                    - bounds.bottom.max(y as f64 * self.dy);
                for x in start_x.max(0.0) as u64..end_x.min(self.surface.nx) as u64 {
                    work.spend(1)?;
                    let overlap_x = bounds.right.min((x + 1) as f64 * self.dx)
                        - bounds.left.max(x as f64 * self.dx);
                    // A panel edge computed by addition can round past a cell boundary.
                    if overlap_x <= 8. * f64::EPSILON * bounds.right.abs()
                        || overlap_y <= 8. * f64::EPSILON * bounds.top.abs()
                    {
                        continue;
                    }
                    let index = y * self.surface.nx as u64 + x;
                    let Some(value) = usize::try_from(index)
                        .ok()
                        .and_then(|i| ac.get(i))
                        .copied()
                        .flatten()
                        .filter(|n| n.is_finite() && *n >= 0.0)
                    else {
                        return Ok(None);
                    };
                    weighted += overlap_x * overlap_y * value;
                }
            }
        }
        let energy = weighted / bounds.area() * (spec.watts / REFERENCE_WATTS);
        Ok(energy.is_finite().then_some(energy))
    }
}

type Cells = HashMap<(i64, i64), Vec<Bounds>>;

#[derive(Default)]
struct Occupancy<'a>(HashMap<&'a str, Cells>);

impl<'a> Occupancy<'a> {
    fn insert(
        &mut self,
        p: &'a Position,
        spec: &PanelSpec,
        work: &mut WorkBudget,
    ) -> Result<bool, String> {
        let Some(cell) = self.free_cell(p, spec, work)? else {
            return Ok(false);
        };
        self.0.entry(&p.key).or_default().entry(cell).or_default().push(p.bounds());
        Ok(true)
    }

    fn free_cell(
        &self,
        p: &Position,
        spec: &PanelSpec,
        work: &mut WorkBudget,
    ) -> Result<Option<(i64, i64)>, String> {
        let size = spec.stride();
        let x = (p.x / size).floor();
        let y = (p.y / size).floor();
        if !(x.abs() < MAX_SAFE_INTEGER && y.abs() < MAX_SAFE_INTEGER) {
            return Err("Solar panel coordinates exceed layout limits".into());
        }
        let (x, y) = (x as i64, y as i64);
        let tolerance = p.tolerance(spec);
        let Some(cells) = self.0.get(p.key.as_str()) else {
            return Ok(Some((x, y)));
        };
        let bounds = p.bounds();
        for dy in -1..=1 {
            for dx in -1..=1 {
                if let Some(neighbors) = cells.get(&(x + dx, y + dy)) {
                    for q in neighbors {
                        work.spend(1)?;
                        if bounds.right + spec.gap > q.left + tolerance
                            && q.right + spec.gap > bounds.left + tolerance
                            && bounds.top + spec.gap > q.bottom + tolerance
                            && q.top + spec.gap > bounds.bottom + tolerance
                        {
                            return Ok(None);
                        }
                    }
                }
            }
        }
        Ok(Some((x, y)))
    }
}

#[derive(Default)]
struct Faces<'a> {
    ordered: Vec<&'a Surface>,
    indices: HashMap<&'a str, usize>,
    cache: HashMap<&'a str, CandidateFace<'a>>,
}

fn analysed<'a, 'cache>(
    cache: &'cache mut HashMap<&'a str, CandidateFace<'a>>,
    surface: &'a Surface,
    work: &mut WorkBudget,
) -> Result<&'cache CandidateFace<'a>, String> {
    use std::collections::hash_map::Entry;
    Ok(match cache.entry(&surface.key) {
        Entry::Occupied(entry) => entry.into_mut(),
        Entry::Vacant(entry) => entry.insert(CandidateFace::new(surface, work)?),
    })
}

fn fixed_placements(
    faces: &mut Faces<'_>,
    spec: &PanelSpec,
    positions: &[Position],
    work: &mut WorkBudget,
) -> Result<Vec<ModulePlacement>, String> {
    let mut occupancy = Occupancy::default();
    positions
        .iter()
        .map(|position| {
            work.spend(1)?;
            let key = &position.key;
            let index = faces
                .indices
                .get(key.as_str())
                .ok_or_else(|| format!("Solar panel face {key} is unavailable"))?;
            let face = analysed(&mut faces.cache, faces.ordered[*index], work)?;
            let matches = (position.width == spec.width && position.height == spec.height)
                || (position.width == spec.height && position.height == spec.width);
            let bounds = position.bounds();
            if !matches || !face.footprint.contains(bounds, spec.margin, work)? {
                return Err(format!(
                    "Fixed solar panel footprint is invalid on face {key}"
                ));
            }
            if !occupancy.insert(position, spec, work)? {
                return Err(format!(
                    "Fixed solar panels overlap or violate the gap on face {key}"
                ));
            }
            let energy = face
                .energy(bounds, spec, work)?
                .ok_or_else(|| format!("Fixed solar panel has no usable AC data on face {key}"))?;
            Ok(ModulePlacement {
                position: position.clone(),
                energy,
            })
        })
        .collect()
}

/// Optimize a panel layout, or re-score the supplied fixed positions in order.
pub fn layout(input: &Value) -> Result<Value, String> {
    let input = Input::deserialize(input).map_err(|err| err.to_string())?;
    input.spec.validate()?;
    let excluded: HashSet<_> = input.excluded.iter().map(String::as_str).collect();
    let mut faces = Faces::default();
    for face in &input.faces {
        if input.fixed.is_some() || !excluded.contains(face.key.as_str()) {
            if faces.indices.insert(&face.key, faces.ordered.len()).is_some() {
                return Err(format!("Duplicate solar panel face key: {}", face.key));
            }
            faces.ordered.push(face);
        }
    }
    let mut work = WorkBudget(10_000_000);
    let result = match input.fixed {
        Some(fixed) => fixed_placements(&mut faces, &input.spec, &fixed, &mut work)?,
        None => optimise(&mut faces, &input.spec, &input.pinned, &mut work)?,
    };
    serde_json::to_value(result).map_err(|err| err.to_string())
}
