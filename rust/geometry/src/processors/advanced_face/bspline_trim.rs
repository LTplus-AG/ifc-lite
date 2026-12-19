// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A curved B-spline face trimmed by its bounds in parameter space.
//!
//! Every loop point is inverted onto the surface ([`Sampler::invert`]), the
//! loops become rings in `(u, v)`, and the region they enclose (even-odd, so
//! holes and disjoint outer bounds need no classification) is meshed over
//! the surface's sample grid laid on the rings' box: grid cells wholly inside
//! as the grid meshes them, the band between them and the rings by the
//! constrained Delaunay triangulator, or zipped when one loop fills its box.
//! Loop vertices are the authored loop points, and where a loop edge longer
//! than a grid cell crosses a grid line, a point on that edge, so the face
//! meets its neighbours where the brep says it does (a T-junction at worst,
//! never a gap), as a loop round the whole domain does too, and no band
//! triangle spans more than a cell of a long edge. Interior vertices, the
//! points along a band's seam edges among them, are surface points.
//! Triangles wind counter-clockwise in `(u, v)`, along Su x Sv, as the
//! untrimmed grid does, and `FacePlan` reverses them for `SameSense = .F.`.
//! Two rings each wound once round a closed direction bound the band
//! between them.
//!
//! When the loops cannot be placed on the surface (a point off it or on two
//! sheets, a ring wound round a closed direction alone, a triangulation that
//! fails, a spent work budget) the face keeps the untrimmed grid and the
//! fallback is counted (`take_untrimmed_bspline_faces`), never dropped.

use super::bounds::inside_2d;
use super::bspline_invert::Sampler;
use super::bspline_plan::BSplinePlan;
use super::bspline_rings::{invert_rings, place_on_one_sheet, UvPoint};
use super::bspline_trim_mesh::{full_cells, inside_triangles, interior_points, zip_box_annulus};
use crate::math::{tol, v2};
use crate::{Point3, Result};
use nalgebra::Point2;

/// Most ring points the trim keeps once loop edges are split at grid lines:
/// twice the loop points it admits. A loop's edges each cross at most a row
/// and a column of the grid, so splitting could otherwise multiply the
/// admitted points by the grid's size before the triangulator's own budget
/// is consulted (#14048).
const MAX_SPLIT_RING_POINTS: usize = 2 * tol::FACE_MAX_LOOP_POINTS;

/// A curved B-spline face and its loops (rebased like the control net),
/// trimmed when the plan is evaluated.
#[derive(Debug, Clone)]
pub(crate) struct TrimmedBSplinePlan {
    pub(super) surface: BSplinePlan,
    pub(super) rings: Vec<Vec<Point3<f64>>>,
    pub(super) face_id: u32,
    pub(super) bound_count: usize,
}

impl TrimmedBSplinePlan {
    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        match trim(&self.surface, &self.rings) {
            Some(mesh) => Ok(mesh),
            None => {
                super::note_untrimmed_bspline_face(self.face_id, self.bound_count);
                self.surface.evaluate()
            }
        }
    }
}

/// The trimmed mesh, or `None` when the loops could not be placed.
fn trim(surface: &BSplinePlan, rings: &[Vec<Point3<f64>>]) -> Option<(Vec<f32>, Vec<u32>)> {
    let total: usize = rings.iter().map(Vec::len).sum();
    if rings.is_empty() || total > tol::FACE_MAX_LOOP_POINTS {
        return None;
    }
    let sampler = Sampler::new(surface)?;
    let uv_rings = place_on_one_sheet(&sampler, invert_rings(&sampler, rings)?)?;
    let whole = bounds_whole_domain(&sampler, &uv_rings);
    let mesh = triangulate(&sampler, &uv_rings, whole)?;
    // Inversion, seeds and samples are charged as they run; a face past its
    // budget falls back whole rather than keep a partial answer.
    (!sampler.exhausted()).then_some(mesh)
}

/// Whether one ring runs around the whole domain rectangle. Each axis is
/// measured as a fraction of its own domain.
fn bounds_whole_domain(sampler: &Sampler, rings: &[Vec<UvPoint>]) -> bool {
    let [ring] = rings else { return false };
    let (u0, u1) = sampler.u_range;
    let (v0, v1) = sampler.v_range;
    let unit = |p: &UvPoint| [(p.u - u0) / (u1 - u0), (p.v - v0) / (v1 - v0)];
    let edge = tol::BSPLINE_TRIM_DOMAIN_EDGE;
    let on_edge = ring.iter().map(unit).all(|[x, y]| {
        (-edge..=1.0 + edge).contains(&x) && (-edge..=1.0 + edge).contains(&y) && x.min(1.0 - x).abs().min(y.min(1.0 - y).abs()) <= edge
    });
    on_edge && v2::signed_area_by(ring.len(), |i| unit(&ring[i])).abs() >= 1.0 - tol::BSPLINE_TRIM_DOMAIN_AREA_SLACK - 4.0 * edge
}

/// The trimmed region's mesh over the surface's sample grid laid on the
/// rings' box (the whole domain, exactly, for a loop round it): the grid's
/// cells wholly inside as the grid meshes them, and the band between them
/// and the rings ([`mesh_band`]).
fn triangulate(sampler: &Sampler, rings: &[Vec<UvPoint>], whole: bool) -> Option<(Vec<f32>, Vec<u32>)> {
    let first = rings.iter().flatten().next()?;
    let (mut u_lo, mut u_hi, mut v_lo, mut v_hi) = (first.u, first.u, first.v, first.v);
    for p in rings.iter().flatten() {
        (u_lo, u_hi, v_lo, v_hi) = (u_lo.min(p.u), u_hi.max(p.u), v_lo.min(p.v), v_hi.max(p.v));
    }
    if whole {
        ((u_lo, u_hi), (v_lo, v_hi)) = (sampler.u_range, sampler.v_range);
    }
    let (nx, ny) = sampler.grid;
    let (du, dv) = (u_hi - u_lo, v_hi - v_lo);
    let extent = |d: f64, (lo, hi): (f64, f64)| d > tol::BSPLINE_TRIM_EXTENT_REL * (hi - lo);
    if !(extent(du, sampler.u_range) && extent(dv, sampler.v_range)) {
        return None;
    }
    // Grid-cell coordinates: one unit per cell on each axis.
    let to_grid = |p: &UvPoint| Point2::new((p.u - u_lo) / du * nx as f64, (p.v - v_lo) / dv * ny as f64);
    let mut points: Vec<Point2<f64>> = Vec::new();
    let mut xyz: Vec<Point3<f64>> = Vec::new();
    let mut constraints: Vec<(usize, usize)> = Vec::new();
    let mut flat_rings: Vec<Vec<Point2<f64>>> = Vec::new();
    let to_uv = |g: Point2<f64>| (u_lo + g.x / nx as f64 * du, v_lo + g.y / ny as f64 * dv);
    for ring in rings {
        let mut flat: Vec<RingPoint> = Vec::with_capacity(ring.len());
        for p in ring {
            let g = to_grid(p);
            match flat.last_mut() {
                // The kept point takes the dropped one's edge onwards.
                Some(last) if (last.0 - g).norm() <= tol::BSPLINE_TRIM_RING_POINT_EPS => last.2 = p.seam,
                _ => flat.push((g, p.xyz, p.seam)),
            }
        }
        while flat.len() > 1 && (flat[0].0 - flat[flat.len() - 1].0).norm() <= tol::BSPLINE_TRIM_RING_POINT_EPS {
            flat.pop();
        }
        let corners: Vec<Point2<f64>> = flat.iter().map(|(g, ..)| *g).collect();
        if corners.len() < 3 || v2::signed_area_by(corners.len(), |i| [corners[i].x, corners[i].y]).abs() <= tol::BSPLINE_TRIM_RING_AREA_EPS {
            continue;
        }
        let flat = split_at_grid_lines(&flat, sampler, to_uv, MAX_SPLIT_RING_POINTS.saturating_sub(points.len()))?;
        let ring2: Vec<Point2<f64>> = flat.iter().map(|(g, _)| *g).collect();
        let base = points.len();
        constraints.extend((0..ring2.len()).map(|k| (base + k, base + (k + 1) % ring2.len())));
        points.extend_from_slice(&ring2);
        xyz.extend(flat.iter().map(|(_, p)| *p));
        flat_rings.push(ring2);
    }
    if flat_rings.is_empty() {
        return None;
    }
    // Interior points on the surface the loops were inverted onto, one basis
    // per row and column.
    let keep = interior_points(&flat_rings, (nx, ny), tol::BSPLINE_TRIM_EDGE_CLEARANCE);
    let full = full_cells(&flat_rings, (nx, ny), &keep);
    // No grid point inside the loops needs no surface points.
    let surface = if keep.contains(&true) {
        let us: Vec<f64> = (1..nx).map(|i| u_lo + du * (i as f64 / nx as f64)).collect();
        let vs: Vec<f64> = (1..ny).map(|j| v_lo + dv * (j as f64 / ny as f64)).collect();
        sampler.grid(&us, &vs)
    } else {
        Vec::new()
    };
    // Vertex of each kept interior point, by (i - 1) * (ny - 1) + (j - 1).
    let mut vertex = vec![usize::MAX; keep.len()];
    for (k, _) in keep.iter().enumerate().filter(|(_, &kept)| kept) {
        vertex[k] = points.len();
        let rows = ny - 1;
        points.push(Point2::new((k / rows + 1) as f64, (k % rows + 1) as f64));
        xyz.push(surface[k]);
    }
    let grid = Grid { nx, ny, full, vertex };
    // Full cells as the untrimmed grid winds them.
    let mut indices: Vec<u32> = Vec::new();
    for c in (0..nx * ny).filter(|&c| grid.full[c]) {
        let (i, j) = (c / ny, c % ny);
        let (a, b, d, e) = (grid.at(i, j), grid.at(i + 1, j), grid.at(i + 1, j + 1), grid.at(i, j + 1));
        indices.extend([a, b, d, a, d, e].map(|k| k as u32));
    }
    mesh_band(&grid, &points, &xyz, constraints, &flat_rings, &mut indices)?;
    if indices.is_empty() {
        return None;
    }
    Some(mesh_buffers(&xyz, indices))
}

/// A ring point in grid-cell coordinates, the authored point, and whether
/// the edge to the next point is a seam edge ([`UvPoint::seam`]).
type RingPoint = (Point2<f64>, Point3<f64>, bool);

/// `ring` with each edge longer than a grid cell split where it crosses a
/// grid line, so a band triangle spans one cell of it, not the whole edge.
/// A loop edge's new points lie on its chord, the edge the neighbour sharing
/// it draws, so they are T-junctions there, not gaps; a seam edge runs
/// inside the face, so its new points are on the surface. `None` past `room`
/// points.
fn split_at_grid_lines(ring: &[RingPoint], sampler: &Sampler, to_uv: impl Fn(Point2<f64>) -> (f64, f64), room: usize) -> Option<Vec<(Point2<f64>, Point3<f64>)>> {
    let n = ring.len();
    let mut out = Vec::with_capacity(n);
    let mut cuts: Vec<f64> = Vec::new();
    for k in 0..n {
        let ((a, from, seam), (b, to, _)) = (ring[k], ring[(k + 1) % n]);
        out.push((a, from));
        let (d, length) = (b - a, (b - a).norm());
        if length <= 1.0 {
            continue;
        }
        cuts.clear();
        for (start, step) in [(a.x, d.x), (a.y, d.y)] {
            let (lo, hi) = (start.min(start + step), start.max(start + step));
            let mut line = lo.floor() + 1.0;
            while line < hi {
                cuts.push((line - start) / step);
                line += 1.0;
            }
        }
        cuts.sort_by(f64::total_cmp);
        // A cut nearer a point already on the edge than the clearance kept
        // round ring edges would only leave a sliver.
        let gap = tol::BSPLINE_TRIM_EDGE_CLEARANCE;
        let mut last = 0.0;
        for &t in &cuts {
            if (t - last) * length <= gap || (1.0 - t) * length <= gap {
                continue;
            }
            last = t;
            let g = a + d * t;
            let xyz = if seam {
                let (u, v) = to_uv(g);
                sampler.point(u, v)
            } else {
                from + (to - from) * t
            };
            out.push((g, xyz));
            if out.len() > room {
                return None;
            }
        }
    }
    (out.len() <= room).then_some(out)
}

/// The trim grid's full cells ([`full_cells`]) and the vertex of each kept
/// interior point.
struct Grid {
    nx: usize,
    ny: usize,
    full: Vec<bool>,
    /// By `(i - 1) * (ny - 1) + (j - 1)`; `usize::MAX` where not kept.
    vertex: Vec<usize>,
}

impl Grid {
    fn at(&self, i: usize, j: usize) -> usize {
        self.vertex[(i - 1) * (self.ny - 1) + (j - 1)]
    }

    fn is_full(&self, i: usize, j: usize) -> bool {
        i < self.nx && j < self.ny && self.full[i * self.ny + j]
    }
}

/// Mesh the band between the rings and the full cells into `indices`: zipped
/// when one loop fills its box, else constrained Delaunay over the ring
/// points and the grid points not deep inside the full cells, with the full
/// cells' outline joining the rings as constraints and the triangles inside
/// an odd number of them kept. `None` when the triangulation fails or
/// spends its work allowance.
fn mesh_band(grid: &Grid, points: &[Point2<f64>], xyz: &[Point3<f64>], mut constraints: Vec<(usize, usize)>, flat_rings: &[Vec<Point2<f64>>], indices: &mut Vec<u32>) -> Option<()> {
    let (nx, ny) = (grid.nx, grid.ny);
    // One loop with every cell one in from its box full (a loop round the
    // whole domain, or any loop that fills its box): the loop lies in the
    // band between the box and that rectangle, so zip it to the outline.
    let inner_full = nx >= 3 && ny >= 3 && (1..nx - 1).all(|i| (1..ny - 1).all(|j| grid.is_full(i, j)));
    if inner_full && flat_rings.len() == 1 {
        let (x1, y1) = (nx - 1, ny - 1);
        let outline = (1..x1).map(|i| (i, 1)).chain((1..y1).map(|j| (x1, j))).chain((2..=x1).rev().map(|i| (i, y1))).chain((2..=y1).rev().map(|j| (1, j)));
        let inner: Vec<(Point2<f64>, usize)> = outline.map(|(i, j)| (Point2::new(i as f64, j as f64), grid.at(i, j))).collect();
        if let Some(band) = zip_box_annulus(&flat_rings[0], &inner, (nx, ny), xyz) {
            indices.extend(band.iter().map(|&k| k as u32));
            return Some(());
        }
    }
    // A grid edge between a full cell and one that is not; its ends are full
    // cells' corners, so kept points.
    for i in 1..nx {
        for j in 0..ny {
            if grid.is_full(i - 1, j) != grid.is_full(i, j) {
                constraints.push((grid.at(i, j), grid.at(i, j + 1)));
            }
        }
    }
    for i in 0..nx {
        for j in 1..ny {
            if grid.is_full(i, j - 1) != grid.is_full(i, j) {
                constraints.push((grid.at(i, j), grid.at(i + 1, j)));
            }
        }
    }
    let deep = |i: usize, j: usize| grid.is_full(i - 1, j - 1) && grid.is_full(i, j - 1) && grid.is_full(i - 1, j) && grid.is_full(i, j);
    let mut band: Vec<usize> = (0..flat_rings.iter().map(Vec::len).sum()).collect();
    for i in 1..nx {
        for j in 1..ny {
            if grid.at(i, j) != usize::MAX && !deep(i, j) {
                band.push(grid.at(i, j));
            }
        }
    }
    let mut local = vec![usize::MAX; points.len()];
    for (k, &g) in band.iter().enumerate() {
        local[g] = k;
    }
    let band_points: Vec<Point2<f64>> = band.iter().map(|&g| points[g]).collect();
    let band_constraints: Vec<(usize, usize)> = constraints.iter().map(|&(a, b)| (local[a], local[b])).collect();
    // The constraints come from file-supplied loops, so the build is held to
    // a work allowance; past it the face keeps the untrimmed grid.
    let (_, triangles) = crate::cdt::triangulate_pslg_within_budget(&band_points, &band_constraints)?;
    let inside = inside_triangles(&triangles, &band_constraints);
    for (k, t) in triangles.chunks_exact(3).enumerate() {
        let keep = match &inside {
            Some(inside) => inside[k],
            None => {
                let (a, b, c) = (band_points[t[0]], band_points[t[1]], band_points[t[2]]);
                let centroid = Point2::new((a.x + b.x + c.x) / 3.0, (a.y + b.y + c.y) / 3.0);
                let in_full = grid.is_full(centroid.x as usize, centroid.y as usize);
                !in_full && flat_rings.iter().filter(|ring| inside_2d(&centroid, ring)).count() % 2 == 1
            }
        };
        if keep {
            indices.extend(t.iter().map(|&i| band[i] as u32));
        }
    }
    Some(())
}

fn mesh_buffers(xyz: &[Point3<f64>], indices: Vec<u32>) -> (Vec<f32>, Vec<u32>) {
    let mut positions = Vec::with_capacity(xyz.len() * 3);
    for p in xyz {
        positions.extend_from_slice(&[p.x as f32, p.y as f32, p.z as f32]);
    }
    (positions, indices)
}

#[cfg(test)]
#[path = "bspline_trim_tests.rs"]
mod tests;
