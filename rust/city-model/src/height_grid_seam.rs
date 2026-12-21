// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Qualified same-lattice seam bridge between two adjacent height grids.
//! Bridges ONLY exact border edges where both grids share the same CRS,
//! vertical datum, source kind, sampling convention and compatible spacing,
//! and where every corner sample is valid. Nodata holes and incompatible
//! datums or resolutions are NEVER bridged or interpolated.

use crate::height_grid::{covers_once, feature_origin, HeightGrid};
use crate::limits::Budget;
use crate::height_grid_strip::{draw, Cell, Lattice};
use crate::plan_check::cross;
use crate::quantize::emitted;
use crate::{CityError, CityModel, Limits};
use ifc_lite_geometry::math::v3::V3;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GridLatticeKey {
    pub crs: String,
    pub vertical_crs: String,
    pub source_kind: String,
    pub sampling: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SeamSide {
    /// Grid A is west of Grid B: A's eastmost column connects to B's westmost column.
    EastWest,
    /// Grid A is north of Grid B: A's southmost row connects to B's northmost row.
    NorthSouth,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SeamBridgeInput {
    pub side: SeamSide,
    pub key_a: GridLatticeKey,
    pub key_b: GridLatticeKey,
    /// Maximum allowed planar gap between paired pixel centres (in metres).
    pub max_spacing_m: f64,
    pub grid_a: HeightGrid,
    pub grid_b: HeightGrid,
}

/// One border sample with the lattice sample one step behind it in its own grid.
#[derive(Clone, Copy)]
struct BorderSample {
    valid: bool,
    /// Where its grid draws it, as is `inner`.
    at: V3,
    /// The next sample inward, valid or masked. Masked slots still hold their
    /// finite lattice position, so this is the grid's own border cell. A valid
    /// sample further in says nothing about the border: on a strongly curved
    /// grid it can lie across the line of the border chord (#14219). Whether
    /// the valid samples overlap the seam is `joined_once`'s question.
    inner: V3,
}

/// `line(i)` walks the grid inward from border sample `i`.
fn border<L: Iterator<Item = usize>>(
    grid: &HeightGrid,
    count: usize,
    line: impl Fn(usize) -> L,
) -> Result<Vec<BorderSample>, CityError> {
    // The grid rounds to f32 around its own origin. The strip has to meet the
    // vertices that it draws, not the source samples behind them.
    let origin = feature_origin(grid);
    (0..count)
        .map(|i| {
            let mut inward = line(i);
            let edge = inward.next().unwrap_or(i);
            // Every grid here has at least two samples across the seam.
            let inner = inward.next().unwrap_or(edge);
            Ok(BorderSample {
                valid: grid.valid[edge],
                at: drawn(grid, origin, edge)?,
                inner: drawn(grid, origin, inner)?,
            })
        })
        .collect()
}

/// Where a grid draws one of its samples. Samples that it leaves out have no
/// rounded position.
fn drawn(grid: &HeightGrid, origin: Option<V3>, i: usize) -> Result<V3, CityError> {
    match origin {
        Some(frame) if grid.valid[i] => emitted(grid.positions[i], frame),
        _ => Ok(grid.positions[i]),
    }
}

/// Which grid a vertex of the joined lattice belongs to (`true` for the first) and its index there.
type Place<'a> = Box<dyn Fn(usize) -> (bool, usize) + 'a>;

/// Whether the two grids with the seam between them cover no ground twice. They
/// are read as one lattice, side by side, with the borders where each grid draws
/// them and again where the seam does.
fn joined_once(input: &SeamBridgeInput, snap: &Lattice, max_bytes: usize) -> Result<bool, CityError> {
    let (a, b) = (&input.grid_a, &input.grid_b);
    let (size, place): ([usize; 2], Place<'_>) = match input.side {
        SeamSide::EastWest => {
            let width = a.width + b.width;
            let place = move |i: usize| {
                let (row, col) = (i / width, i % width);
                if col < a.width { (true, row * a.width + col) } else { (false, row * b.width + col - a.width) }
            };
            ([width, a.height], Box::new(place))
        }
        SeamSide::NorthSouth => {
            let count = a.positions.len();
            ([a.width, a.height + b.height], Box::new(move |i| if i < count { (true, i) } else { (false, i - count) }))
        }
    };
    let (origin_a, origin_b) = (feature_origin(a), feature_origin(b));
    let at = |i: usize| {
        let (first, k) = place(i);
        let (grid, origin) = if first { (a, origin_a) } else { (b, origin_b) };
        // A sample too far out to draw was refused with its border already, or
        // belongs to a grid that cannot be built either.
        drawn(grid, origin, k).unwrap_or(grid.positions[k])
    };
    let on_border = |i: usize| match input.side {
        SeamSide::EastWest => (a.width - 1..=a.width).contains(&(i % size[0])),
        SeamSide::NorthSouth => (a.height - 1..=a.height).contains(&(i / size[0])),
    };
    let valid = |i: usize| match place(i) {
        (true, k) => a.valid[k],
        (false, k) => b.valid[k],
    };
    Ok(covers_once(size, at, valid, max_bytes)?
        && covers_once(size, |i| if on_border(i) { snap.place(at(i)) } else { at(i) }, valid, max_bytes)?)
}

/// The winding sign of each triangle that a continuous lattice would have along
/// one border cell. If all agree, the two seam triangles do not overlap each
/// other, and neither grid's own border cell already lies on the side of its
/// border that the seam fills. Reversed or folded borders disagree; valid
/// samples further in that overlap the seam are refused by `joined_once`.
fn continues_lattice(a: [BorderSample; 2], b: [BorderSample; 2], up: bool) -> bool {
    let agrees = |v: f64| if up { v > 0.0 } else { v < 0.0 };
    agrees(turn(a[0].at, b[0].at, a[1].at))
        && agrees(turn(b[0].at, b[1].at, a[1].at))
        && a.iter().all(|s| agrees(turn(s.inner, a[0].at, a[1].at)))
        && b.iter().all(|s| agrees(turn(s.inner, b[1].at, b[0].at)))
}

/// Planar cross product of `pq` and `pr`: positive when `p, q, r` turn left.
fn turn(p: V3, q: V3, r: V3) -> f64 {
    cross([p[0], p[1]], [q[0], q[1]], [r[0], r[1]])
}

/// Both borders step along the seam by the same vector, within 1 %. Grids of
/// different resolution do not, even where their ends happen to be close.
fn same_step(a: [BorderSample; 2], b: [BorderSample; 2]) -> bool {
    let step = |[from, to]: [BorderSample; 2]| [to.at[0] - from.at[0], to.at[1] - from.at[1]];
    let (a, b) = (step(a), step(b));
    let longest = a[0].hypot(a[1]).max(b[0].hypot(b[1]));
    (a[0] - b[0]).hypot(a[1] - b[1]) <= longest * 1e-2
}

fn validate_seam_grid(grid: &HeightGrid, limits: &Limits) -> Result<usize, CityError> {
    let count = grid
        .width
        .checked_mul(grid.height)
        .ok_or_else(|| CityError::Limit("height-grid seam dimension overflow".into()))?;
    crate::limits::check(count, limits.max_vertices, "height-grid seam source vertices")?;
    crate::limits::check(count, u32::MAX as usize, "height-grid seam u32 vertices")?;
    if grid.positions.len() != count || grid.valid.len() != count {
        return Err(CityError::Invalid(
            "height-grid seam dimensions do not match positions/validity".into(),
        ));
    }
    if grid.positions.iter().flatten().any(|v| !v.is_finite()) {
        return Err(CityError::Invalid(
            "height-grid seam coordinates must be finite".into(),
        ));
    }
    Ok(count)
}

/// Build a thin TINRelief strip bridging ONLY compatible, valid shared border edges.
/// Returns `Ok(None)` when the two lattices are incompatible, which includes borders
/// that differ in spacing, run in opposite directions or overlap (caller retains open gap).
pub fn build_height_grid_seam(input: &SeamBridgeInput, limits: &Limits) -> Result<Option<CityModel>, CityError> {
    if !input.max_spacing_m.is_finite() || input.max_spacing_m <= 0.0 || input.max_spacing_m > 10_000.0 {
        return Err(CityError::Invalid("invalid seam max_spacing_m".into()));
    }
    let samples = validate_seam_grid(&input.grid_a, limits)?
        .saturating_add(validate_seam_grid(&input.grid_b, limits)?);
    let source_bytes = samples.saturating_mul(size_of::<V3>() + size_of::<bool>());
    crate::limits::check(source_bytes, limits.max_bytes, "height-grid seam source bytes")?;
    crate::limits::check(1, limits.max_objects, "height-grid seam objects")?;
    // The overlap check below reads every sample of both grids.
    let mut budget = Budget::new(limits);
    budget.references(samples)?;
    if input.key_a != input.key_b {
        return Ok(None);
    }
    let (a, b) = (&input.grid_a, &input.grid_b);
    let (length, matching) = match input.side {
        SeamSide::EastWest => (a.height, a.height == b.height),
        SeamSide::NorthSouth => (a.width, a.width == b.width),
    };
    if !matching || [a.width, a.height, b.width, b.height].into_iter().any(|n| n < 2) {
        return Ok(None);
    }
    // Both borders and the open cells, then six vertices with normals and indices
    // for each cell. Counted before any of it is allocated.
    let buffers = (2 * length)
        .saturating_mul(size_of::<BorderSample>())
        .saturating_add((length - 1).saturating_mul(size_of::<Cell>()))
        .saturating_add((length - 1).saturating_mul(6 * (2 * size_of::<[f32; 3]>() + size_of::<u32>())));
    let known = source_bytes.saturating_add(buffers);
    crate::limits::check(known, limits.max_bytes, "height-grid seam aggregate buffer bytes")?;
    let (edge_a, edge_b) = match input.side {
        SeamSide::EastWest => {
            (
                border(a, a.height, |r| (r * a.width..(r + 1) * a.width).rev())?,
                border(b, b.height, |r| r * b.width..(r + 1) * b.width)?,
            )
        }
        SeamSide::NorthSouth => {
            (
                border(a, a.width, |c| (0..a.height).rev().map(move |r| r * a.width + c))?,
                border(b, b.width, |c| (0..b.height).map(move |r| r * b.width + c))?,
            )
        }
    };
    // Every cell must wind the same way, or the strip folds back on itself.
    let mut winding: Option<bool> = None;
    let mut cells = Vec::<Cell>::with_capacity(length - 1);
    let mut shortest = f64::INFINITY;
    let mut skipped_nodata = 0usize;

    for (cell_a, cell_b) in edge_a.windows(2).zip(edge_b.windows(2)) {
        let (cell_a, cell_b) = ([cell_a[0], cell_a[1]], [cell_b[0], cell_b[1]]);
        let ([pa0, pa1], [pb0, pb1]) = (cell_a.map(|s| s.at), cell_b.map(|s| s.at));
        if !cell_a.iter().chain(&cell_b).all(|s| s.valid) {
            skipped_nodata += 1;
            continue;
        }
        let d0 = (pa0[0] - pb0[0]).hypot(pa0[1] - pb0[1]);
        let d1 = (pa1[0] - pb1[0]).hypot(pa1[1] - pb1[1]);
        if d0 > input.max_spacing_m || d1 > input.max_spacing_m || d0 < 1e-6 || d1 < 1e-6 {
            return Ok(None);
        }
        // Borders that share a line leave no cell to fill: a zero turn never agrees.
        let up = *winding.get_or_insert(turn(pa0, pb0, pa1) > 0.0);
        if !same_step(cell_a, cell_b) || !continues_lattice(cell_a, cell_b, up) {
            return Ok(None);
        }
        cells.push([pa0, pa1, pb0, pb1]);
        crate::limits::check(cells.len() * 6, limits.max_vertices, "seam bridge vertices")?;
        crate::limits::check(cells.len() * 6, limits.max_output_vertices, "seam bridge output vertices")?;
        crate::limits::check(cells.len() * 6, u32::MAX as usize, "seam bridge u32 vertices")?;
        crate::limits::check(cells.len() * 6, limits.max_output_indices, "seam bridge output indices")?;
        crate::limits::check(cells.len() * 2, limits.max_surfaces, "seam bridge triangles")?;
        shortest = shortest.min((pa1[0] - pa0[0]).hypot(pa1[1] - pa0[1]));
    }
    let lattice = Lattice::new(shortest);
    if cells.is_empty() || !joined_once(input, &lattice, limits.max_bytes - known)? {
        return Ok(None);
    }
    let strips = draw(&cells, &lattice, limits)?;
    let metadata = Value::Object(serde_json::Map::from_iter([
            ("format".into(), json!("HeightGridSeam")),
            ("referenceSystem".into(), json!(input.key_a.crs)),
            ("seamPolicy".into(), json!("qualified-same-lattice-border-bridge")),
            ("skippedNodataCells".into(), json!(skipped_nodata)),
        ]));
    budget.metadata(&metadata)?;
    let attributes = json!({
        "seamSide": input.side,
        "skippedNodataCells": skipped_nodata,
        "heightOperation": "none; border samples as the two grids draw them"
    });
    let mut features = Vec::with_capacity(strips.len());
    for (i, strip) in strips.into_iter().enumerate() {
        let feature = strip.feature(i, attributes.clone());
        budget.feature(&feature)?;
        features.push(feature);
    }
    Ok(Some(CityModel {
        version: "1.0".into(),
        metadata,
        complete: skipped_nodata == 0,
        diagnostics: Vec::new(),
        features,
    }))
}

pub fn parse_height_grid_seam(bytes: &[u8], limits: &Limits) -> Result<Option<CityModel>, CityError> {
    crate::limits::preflight(bytes, limits)?;
    let input: SeamBridgeInput =
        serde_json::from_slice(bytes).map_err(|error| CityError::Invalid(error.to_string()))?;
    build_height_grid_seam(&input, limits)
}
