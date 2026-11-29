// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A curved B-spline face trimmed by its bounds in parameter space.
//!
//! Every loop point is inverted onto the surface ([`Sampler::invert`]), the
//! loops become rings in `(u, v)`, and the region they enclose (even-odd, so
//! holes and disjoint outer bounds need no classification) is triangulated
//! by the constrained Delaunay triangulator with the surface's own sample
//! grid as interior points. Loop vertices keep their authored 3D position, so
//! the face meets its neighbours where the brep says it does; interior
//! vertices are surface points. Triangles wind counter-clockwise in `(u, v)`,
//! along Su x Sv, as the untrimmed grid does, and `FacePlan` reverses them
//! for `SameSense = .F.`.
//!
//! When the loops cannot be placed on the surface (a point off it, a ring
//! wound around a closed direction, a triangulation that fails) the face
//! keeps the untrimmed grid and the fallback is reported, never dropped.

use super::bounds::{edge_distance_2d, inside_2d};
use super::bspline_invert::Sampler;
use super::bspline_plan::BSplinePlan;
use crate::math::tol;
use crate::{Point3, Result};
use nalgebra::Point2;

/// Most loop points a face may invert. Each costs a few dozen surface
/// evaluations; past this the face keeps the untrimmed grid.
const MAX_TRIM_POINTS: usize = 16_384;
/// An interior grid point closer than this many grid cells to a loop edge is
/// left out, so no sliver separates it from the edge. Grid cells.
const EDGE_CLEARANCE: f64 = 0.25;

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
            Trim::Mesh(mesh) => Ok(mesh),
            Trim::WholeDomain => self.surface.evaluate(),
            Trim::Unplaced => {
                super::note_untrimmed_bspline_face(self.face_id, self.bound_count);
                self.surface.evaluate()
            }
        }
    }
}

enum Trim {
    Mesh((Vec<f32>, Vec<u32>)),
    /// The loops bound the whole parameter domain: the untrimmed grid is the face.
    WholeDomain,
    /// The loops could not be placed on the surface.
    Unplaced,
}

/// A loop point in parameter space, with the authored point it came from.
#[derive(Clone, Copy)]
struct UvPoint {
    u: f64,
    v: f64,
    xyz: Point3<f64>,
    /// At a pole, the parameter along the collapsed edge is free:
    /// `Some(true)` frees u, `Some(false)` frees v.
    pole: Option<bool>,
}

fn trim(surface: &BSplinePlan, rings: &[Vec<Point3<f64>>]) -> Trim {
    let total: usize = rings.iter().map(Vec::len).sum();
    if rings.is_empty() || total > MAX_TRIM_POINTS {
        return Trim::Unplaced;
    }
    let Some(sampler) = Sampler::new(surface) else { return Trim::Unplaced };
    let Some(mut uv_rings) = invert_rings(&sampler, rings) else { return Trim::Unplaced };
    if !place_on_one_sheet(&sampler, &mut uv_rings) {
        return Trim::Unplaced;
    }
    if bounds_whole_domain(&sampler, &uv_rings) {
        return Trim::WholeDomain;
    }
    triangulate(&sampler, surface.segments(), &uv_rings).map_or(Trim::Unplaced, Trim::Mesh)
}

/// Every ring in parameter space, poles opened up to the parameters of their
/// neighbours, or `None` when a point is not on the surface.
fn invert_rings(sampler: &Sampler, rings: &[Vec<Point3<f64>>]) -> Option<Vec<Vec<UvPoint>>> {
    let first = rings.iter().flatten().next()?.coords;
    let (lo, hi) = rings.iter().flatten().fold((first, first), |(lo, hi), p| (lo.inf(&p.coords), hi.sup(&p.coords)));
    let reach = (hi - lo).norm().max(sampler.coincident) * tol::BSPLINE_TRIM_OFF_SURFACE_REL;
    let close = sampler.size * tol::BSPLINE_TRIM_TRUST_PREVIOUS_REL;
    let (u0, u1) = sampler.u_range;
    let (v0, v1) = sampler.v_range;
    // The point each collapsed domain edge maps to, and the fixed parameter.
    let pole_points: Vec<(Point3<f64>, bool, f64)> = [
        (sampler.poles[0], sampler.point(u0, v0), true, v0),
        (sampler.poles[1], sampler.point(u0, v1), true, v1),
        (sampler.poles[2], sampler.point(u0, v0), false, u0),
        (sampler.poles[3], sampler.point(u1, v0), false, u1),
    ]
    .into_iter()
    .filter_map(|(is_pole, p, frees_u, fixed)| is_pole.then_some((p, frees_u, fixed)))
    .collect();
    let mut out = Vec::with_capacity(rings.len());
    for ring in rings {
        let mut previous = None;
        let mut uv: Vec<UvPoint> = Vec::with_capacity(ring.len());
        for p in ring {
            if let Some(&(_, frees_u, fixed)) = pole_points.iter().find(|(q, _, _)| (q - p).norm() <= sampler.coincident) {
                let (u, v) = if frees_u { (u0, fixed) } else { (fixed, v0) };
                uv.push(UvPoint { u, v, xyz: *p, pole: Some(frees_u) });
                continue;
            }
            let (u, v, distance) = sampler.invert(p, previous, close);
            if !(distance <= reach) {
                return None;
            }
            previous = Some((u, v));
            uv.push(UvPoint { u, v, xyz: *p, pole: None });
        }
        out.push(uv);
    }
    Some(out)
}

/// Unwrap each ring across the seam of a closed direction so it is one
/// closed curve, bring the rings onto the same sheet, then open each pole
/// into the edge between its neighbours' parameters. False when a ring winds
/// around a closed direction (a band, which no single region of the domain
/// is) or is all poles.
fn place_on_one_sheet(sampler: &Sampler, rings: &mut [Vec<UvPoint>]) -> bool {
    let spans = (sampler.u_range.1 - sampler.u_range.0, sampler.v_range.1 - sampler.v_range.0);
    for (axis, closed, span) in [(true, sampler.closed.0, spans.0), (false, sampler.closed.1, spans.1)] {
        if !closed {
            continue;
        }
        let get = |p: &UvPoint| if axis { p.u } else { p.v };
        let mut anchor: Option<f64> = None;
        for ring in rings.iter_mut() {
            let mut last: Option<f64> = None;
            for p in ring.iter_mut().filter(|p| p.pole.is_none()) {
                let t = get(p);
                let shifted = match last {
                    Some(prev) => t + ((prev - t) / span).round() * span,
                    None => t,
                };
                if axis { p.u = shifted } else { p.v = shifted }
                last = Some(shifted);
            }
            let free: Vec<f64> = ring.iter().filter(|p| p.pole.is_none()).map(get).collect();
            let (Some(&start), Some(&end)) = (free.first(), free.last()) else { return false };
            if (end - start).abs() > span * 0.5 {
                return false;
            }
            // Later rings move by whole periods to sit beside the first.
            let centre = free.iter().sum::<f64>() / free.len() as f64;
            let shift = anchor.map_or(0.0, |a| ((a - centre) / span).round() * span);
            anchor.get_or_insert(centre);
            for p in ring.iter_mut().filter(|p| p.pole.is_none()) {
                if axis { p.u += shift } else { p.v += shift }
            }
        }
    }
    for ring in rings.iter_mut() {
        if ring.iter().all(|p| p.pole.is_some()) {
            return false;
        }
        *ring = open_poles(ring);
    }
    true
}

/// Each pole point becomes two: at the free parameter of the point before it
/// and of the point after it (the nearest non-pole neighbours).
fn open_poles(ring: &[UvPoint]) -> Vec<UvPoint> {
    let n = ring.len();
    let free_of = |p: &UvPoint, frees_u: bool| if frees_u { p.u } else { p.v };
    let neighbour = |i: usize, step: usize| (1..n).map(|k| &ring[(i + k * step) % n]).find(|p| p.pole.is_none());
    let mut out = Vec::with_capacity(n + 4);
    for (i, p) in ring.iter().enumerate() {
        let Some(frees_u) = p.pole else {
            out.push(*p);
            continue;
        };
        for side in [neighbour(i, n - 1), neighbour(i, 1)].into_iter().flatten() {
            let t = free_of(side, frees_u);
            let mut q = *p;
            if frees_u { q.u = t } else { q.v = t }
            out.push(q);
        }
    }
    out
}

/// Whether one ring runs around the whole domain rectangle.
fn bounds_whole_domain(sampler: &Sampler, rings: &[Vec<UvPoint>]) -> bool {
    let [ring] = rings else { return false };
    let (u0, u1) = sampler.u_range;
    let (v0, v1) = sampler.v_range;
    let unit: Vec<Point2<f64>> = ring.iter().map(|p| Point2::new((p.u - u0) / (u1 - u0), (p.v - v0) / (v1 - v0))).collect();
    let edge = tol::BSPLINE_TRIM_DOMAIN_EDGE + tol::PARAM_END_MARGIN / (u1 - u0).min(v1 - v0);
    let on_edge = unit.iter().all(|p| {
        (-edge..=1.0 + edge).contains(&p.x)
            && (-edge..=1.0 + edge).contains(&p.y)
            && p.x.min(1.0 - p.x).abs().min(p.y.min(1.0 - p.y).abs()) <= edge
    });
    on_edge && ring_area(&unit).abs() >= 1.0 - tol::BSPLINE_TRIM_DOMAIN_AREA_SLACK - 4.0 * edge
}

fn ring_area(ring: &[Point2<f64>]) -> f64 {
    let n = ring.len();
    (0..n).map(|i| ring[i].x * ring[(i + 1) % n].y - ring[(i + 1) % n].x * ring[i].y).sum::<f64>() * 0.5
}

/// The trimmed region's mesh: constrained Delaunay over the rings plus the
/// interior points of a `segments` grid laid over the rings' box, keeping the
/// triangles inside an odd number of rings.
fn triangulate(sampler: &Sampler, segments: (usize, usize), rings: &[Vec<UvPoint>]) -> Option<(Vec<f32>, Vec<u32>)> {
    let first = rings.iter().flatten().next()?;
    let (mut u_lo, mut u_hi, mut v_lo, mut v_hi) = (first.u, first.u, first.v, first.v);
    for p in rings.iter().flatten() {
        (u_lo, u_hi, v_lo, v_hi) = (u_lo.min(p.u), u_hi.max(p.u), v_lo.min(p.v), v_hi.max(p.v));
    }
    let (nx, ny) = (segments.0.max(1), segments.1.max(1));
    let (du, dv) = (u_hi - u_lo, v_hi - v_lo);
    let floor = tol::BSPLINE_TRIM_DEGENERATE_REL * (sampler.u_range.1 - sampler.u_range.0).max(sampler.v_range.1 - sampler.v_range.0);
    if !(du > floor && dv > floor) {
        return None;
    }
    // Grid-cell coordinates: one unit per cell on each axis.
    let to_grid = |p: &UvPoint| Point2::new((p.u - u_lo) / du * nx as f64, (p.v - v_lo) / dv * ny as f64);
    let mut points: Vec<Point2<f64>> = Vec::new();
    let mut xyz: Vec<Point3<f64>> = Vec::new();
    let mut segments_out: Vec<(usize, usize)> = Vec::new();
    let mut flat_rings: Vec<Vec<Point2<f64>>> = Vec::new();
    for ring in rings {
        let mut flat: Vec<(Point2<f64>, Point3<f64>)> = Vec::with_capacity(ring.len());
        for p in ring {
            let g = to_grid(p);
            if flat.last().is_none_or(|(q, _)| (q - g).norm() > tol::BSPLINE_TRIM_RING_POINT_EPS) {
                flat.push((g, p.xyz));
            }
        }
        while flat.len() > 1 && (flat[0].0 - flat[flat.len() - 1].0).norm() <= tol::BSPLINE_TRIM_RING_POINT_EPS {
            flat.pop();
        }
        let ring2: Vec<Point2<f64>> = flat.iter().map(|(g, _)| *g).collect();
        if ring2.len() < 3 || ring_area(&ring2).abs() <= tol::BSPLINE_TRIM_DEGENERATE_REL {
            continue;
        }
        let base = points.len();
        for k in 0..ring2.len() {
            segments_out.push((base + k, base + (k + 1) % ring2.len()));
        }
        points.extend_from_slice(&ring2);
        xyz.extend(flat.iter().map(|(_, p)| *p));
        flat_rings.push(ring2);
    }
    if flat_rings.is_empty() {
        return None;
    }
    let inside = |p: &Point2<f64>| flat_rings.iter().filter(|ring| inside_2d(p, ring)).count() % 2 == 1;
    for i in 1..nx {
        for j in 1..ny {
            let g = Point2::new(i as f64, j as f64);
            if inside(&g) && flat_rings.iter().all(|ring| edge_distance_2d(&g, ring) > EDGE_CLEARANCE) {
                let (u, v) = (u_lo + du * (i as f64 / nx as f64), v_lo + dv * (j as f64 / ny as f64));
                points.push(g);
                xyz.push(sampler.point(u, v));
            }
        }
    }
    let (_, triangles) = crate::cdt::triangulate_pslg(&points, &segments_out)?;
    let mut indices = Vec::with_capacity(triangles.len());
    for t in triangles.chunks_exact(3) {
        let (a, b, c) = (points[t[0]], points[t[1]], points[t[2]]);
        let centroid = Point2::new((a.x + b.x + c.x) / 3.0, (a.y + b.y + c.y) / 3.0);
        if inside(&centroid) {
            indices.extend(t.iter().map(|&i| i as u32));
        }
    }
    if indices.is_empty() {
        return None;
    }
    let mut positions = Vec::with_capacity(xyz.len() * 3);
    for p in &xyz {
        positions.extend_from_slice(&[p.x as f32, p.y as f32, p.z as f32]);
    }
    Some((positions, indices))
}

#[cfg(test)]
#[path = "bspline_trim_tests.rs"]
mod tests;
