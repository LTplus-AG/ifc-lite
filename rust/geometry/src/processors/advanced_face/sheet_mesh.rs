// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Triangles between rings laid out in the parameters of a curved surface.

use super::bounds::{edge_distance_2d, inside_2d};
use super::bspline_trim_mesh::inside_triangles;
use super::sheet_rings::SheetPoint;
use crate::math::tol;
use crate::{Point2, Point3};

/// A point inside closer than this part of the spacing to an edge is left
/// out, so no needle separates it from the edge.
const EDGE_CLEARANCE: f64 = 0.25;

/// How the surface is laid out flat, and the parameter lines whose crossings
/// inside the rings become points of it.
pub(super) struct Sheet<'a> {
    pub(super) columns: Vec<f64>,
    pub(super) rows: Vec<f64>,
    pub(super) flat: &'a dyn Fn([f64; 2]) -> Point2<f64>,
    pub(super) point: &'a dyn Fn([f64; 2]) -> Point3<f64>,
}

/// Constrained Delaunay triangles of what an odd number of `rings` encloses,
/// counter-clockwise in the parameters. Every ring point is a corner and no
/// other point lies on a ring. `None` when the rings cross, enclose nothing or
/// cost too much.
pub(super) fn triangulate(rings: &[Vec<SheetPoint>], sheet: &Sheet<'_>) -> Option<(Vec<Point3<f64>>, Vec<u32>)> {
    let first = rings.iter().flatten().next()?.uv;
    let flat = sheet.flat;
    let mut points: Vec<Point2<f64>> = Vec::new();
    let mut xyz: Vec<Point3<f64>> = Vec::new();
    let mut segments: Vec<(usize, usize)> = Vec::new();
    let mut outlines: Vec<Vec<Point2<f64>>> = Vec::new();
    for ring in rings {
        let mut outline: Vec<(Point2<f64>, Point3<f64>)> = Vec::with_capacity(ring.len());
        for p in ring {
            let at = flat(p.uv);
            if outline.last().is_none_or(|(last, _)| *last != at) {
                outline.push((at, p.xyz));
            }
        }
        while outline.len() > 1 && outline[0].0 == outline[outline.len() - 1].0 {
            outline.pop();
        }
        if outline.len() < 3 {
            continue;
        }
        let (base, n) = (points.len(), outline.len());
        segments.extend((0..n).map(|k| (base + k, base + (k + 1) % n)));
        points.extend(outline.iter().map(|(at, _)| *at));
        xyz.extend(outline.iter().map(|(_, p)| *p));
        outlines.push(outline.into_iter().map(|(at, _)| at).collect());
    }
    let candidates = (sheet.columns.len() * sheet.rows.len()) as u64;
    if points.is_empty()
        || points.len() > tol::FACE_MAX_LOOP_POINTS
        || candidates * points.len() as u64 > tol::EXTRUSION_FACE_MAX_WORK
    {
        return None;
    }
    let columns: Vec<f64> = sheet.columns.iter().map(|&u| flat([u, first[1]]).x).collect();
    let rows: Vec<f64> = sheet.rows.iter().map(|&v| flat([first[0], v]).y).collect();
    let spacing = |lines: &[f64]| lines.windows(2).map(|pair| pair[1] - pair[0]).fold(f64::INFINITY, f64::min);
    let nearest = spacing(&columns).min(spacing(&rows));
    let clearance = if nearest.is_finite() { EDGE_CLEARANCE * nearest } else { 0.0 };
    for (&u, &x) in sheet.columns.iter().zip(&columns) {
        for (&v, &y) in sheet.rows.iter().zip(&rows) {
            let at = Point2::new(x, y);
            let within = outlines.iter().filter(|outline| inside_2d(&at, outline)).count() % 2 == 1;
            if within && outlines.iter().all(|outline| edge_distance_2d(&at, outline) > clearance) {
                points.push(at);
                xyz.push((sheet.point)([u, v]));
            }
        }
    }
    let (_, triangles) = crate::cdt::triangulate_pslg_within_budget(&points, &segments)?;
    let keep = inside_triangles(&triangles, &segments)?;
    let indices: Vec<u32> = triangles
        .chunks_exact(3)
        .zip(keep)
        // Two corners at a pole are one point: no triangle.
        .filter(|(t, keep)| *keep && xyz[t[0]] != xyz[t[1]] && xyz[t[1]] != xyz[t[2]] && xyz[t[2]] != xyz[t[0]])
        .flat_map(|(t, _)| [t[0] as u32, t[1] as u32, t[2] as u32])
        .collect();
    (!indices.is_empty()).then_some((xyz, indices))
}
