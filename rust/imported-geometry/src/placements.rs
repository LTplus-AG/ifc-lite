// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A repeated path to the same body, owner and colour is an alias only
//! when every finite vertex agrees to one micrometre (#16156).
use crate::{math::mesh_point, ImportError, ImportedSource, RawMesh};
use std::collections::HashMap;

type Matrix = [f64; 16];
type Placement = Option<Box<Matrix>>;
type Point = [f64; 3];
type Cell = [u64; 3];
const MAX_WORK: u64 = super::MAX_FRAMES * 16;

#[derive(Debug, Default)]
pub(super) struct Placements {
    bodies: HashMap<String, Body>,
    comparisons: u64,
}

#[derive(Debug)]
enum Body {
    First(Placement),
    Indexed(Box<Index>),
}

#[derive(Debug)]
struct Index {
    lo: Point,
    hi: Point,
    sample: Point,
    buckets: HashMap<Cell, Vec<Placement>>,
}

/// Whole cell numbers stay f64 and are hashed by their bits: wasm2js can't
/// translate the saturating f64 to i64 cast of `as i64`. Adding zero joins -0 and 0.
fn cell_key(cell: Point) -> Cell {
    cell.map(|v| if v.is_nan() { 0. } else { v + 0. }.to_bits())
}

fn finite(row: &[f64]) -> Option<Point> {
    let &[x, y, z, ..] = row else { return None };
    (x.is_finite() && y.is_finite() && z.is_finite()).then_some([x, y, z])
}

fn squared(a: Point, b: Point) -> f64 {
    (a[0]-b[0]).powi(2) + (a[1]-b[1]).powi(2) + (a[2]-b[2]).powi(2)
}

fn affine(m: Option<&Matrix>) -> bool {
    m.is_none_or(|m| m[3] == 0. && m[7] == 0. && m[11] == 0.)
}

impl Index {
    fn new(mesh: &RawMesh) -> Option<Self> {
        let mut points = mesh.points.iter().filter_map(|row| finite(row));
        let first = points.next()?;
        let (mut lo, mut hi, mut sample) = (first, first, first);
        let mut radius = 0.;
        for p in points {
            for i in 0..3 {
                lo[i] = lo[i].min(p[i]);
                hi[i] = hi[i].max(p[i]);
            }
            // Corner zero is often a common pivot. Index a distant actual
            // vertex, since an unoccupied box corner can move independently.
            let r = squared(first, p);
            if r > radius { sample = p; radius = r; }
        }
        Some(Self { lo, hi, sample, buckets: HashMap::new() })
    }

    fn cell(&self, transform: Option<&Matrix>) -> Result<Point, ImportError> {
        // Four micrometres per cell. Search neighbours across boundaries.
        Ok(mesh_point(&self.sample, transform)?.map(|v| (v * 250_000.).floor()))
    }

    // Allow for rounding at both corners and interior points, including
    // cancellation between large products. Fall back near the threshold.
    fn roundoff(&self, m: Option<&Matrix>) -> f64 {
        let Some(m) = m else { return 0. };
        let mut magnitude = 0.;
        for (i, row) in m.chunks_exact(4).enumerate() {
            let extent = if i == 3 { 1. } else { self.lo[i].abs().max(self.hi[i].abs()) };
            magnitude += extent * (row[0].abs() + row[1].abs() + row[2].abs());
        }
        16. * f64::EPSILON * magnitude / m[15].abs()
    }

    fn equivalent(&self, mesh: &RawMesh, a: Option<&Matrix>, b: Option<&Matrix>, work: &mut u64) -> Result<bool, ImportError> {
        if a == b { return Ok(true); }
        // Squared affine displacement is convex. Its maximum on a box
        // occurs at a corner. A failed bound proves nothing about the
        // actual vertices, so check those before keeping another copy.
        if affine(a) && affine(b) {
            let margin = 1e-6 - self.roundoff(a) - self.roundoff(b);
            let mut within = margin > 0.;
            for bits in 0..8 {
                if !within { break; }
                if *work >= MAX_WORK { return Ok(false); }
                *work += 1;
                let p: Point = std::array::from_fn(|i| if bits & (1 << i) == 0 { self.lo[i] } else { self.hi[i] });
                let d = squared(mesh_point(&p, a)?, mesh_point(&p, b)?);
                within = d.is_finite() && d <= margin * margin;
            }
            if within { return Ok(true); }
        }
        for row in &mesh.points {
            if *work >= MAX_WORK { return Ok(false); }
            *work += 1;
            let Some(p) = finite(row) else { continue };
            let d = squared(mesh_point(&p, a)?, mesh_point(&p, b)?);
            if !d.is_finite() || d > 1e-12 { return Ok(false); }
        }
        Ok(true)
    }
}

impl Placements {
    pub(super) fn admit(&mut self, key: String, transform: Option<Matrix>, known: Option<&ImportedSource>) -> Result<bool, ImportError> {
        // This budget only limits duplicate detection. An unproven alias
        // remains visible and the graph's normal output limits still apply.
        if self.comparisons >= MAX_WORK { return Ok(true); }
        let Some(body) = self.bodies.get_mut(&key) else {
            self.bodies.insert(key, Body::First(transform.map(Box::new)));
            return Ok(true);
        };
        let Some(ImportedSource::Mesh(mesh)) = known else { return Err(ImportError::IdentityMismatch); };
        let current = transform.as_ref();
        if let Body::First(first) = body {
            if current == first.as_deref() { return Ok(false); }
            self.comparisons += mesh.points.len() as u64;
            if self.comparisons >= MAX_WORK { return Ok(true); }
            let Some(mut index) = Index::new(mesh) else { return Ok(true) };
            let cell = index.cell(first.as_deref())?;
            index.buckets.insert(cell_key(cell), vec![first.take()]);
            *body = Body::Indexed(Box::new(index));
        }
        let Body::Indexed(index) = body else { return Ok(true) };
        let here = index.cell(current)?;
        let [x, y, z] = here;
        for i in [x - 1., x, x + 1.] {
            for j in [y - 1., y, y + 1.] {
                for k in [z - 1., z, z + 1.] {
                    if let Some(bucket) = index.buckets.get(&cell_key([i, j, k])) {
                        for prior in bucket {
                            if self.comparisons >= MAX_WORK { return Ok(true); }
                            if index.equivalent(mesh, current, prior.as_deref(), &mut self.comparisons)? { return Ok(false); }
                        }
                    }
                }
            }
        }
        index.buckets.entry(cell_key(here)).or_default().push(transform.map(Box::new));
        Ok(true)
    }
}

#[cfg(test)]
#[path = "placements_tests.rs"]
mod tests;
