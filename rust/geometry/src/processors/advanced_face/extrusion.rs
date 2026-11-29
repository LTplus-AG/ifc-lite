// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A face on an `IfcSurfaceOfLinearExtrusion`, meshed on its surface.
//!
//! The surface is `S(u, w) = C(u) + w d`: the swept curve `C`, read in the
//! surface's Position frame, moved along the extrusion direction `d`. A loop
//! point `p` maps to `u`, the arc length of the curve point nearest to it
//! seen along `d`, and to `w`, its offset from that curve point along `d`.
//! The loops become rings in `(u, w)` and the region they enclose (even-odd)
//! is triangulated by the constrained Delaunay triangulator with a column of
//! surface points at every curve sample, so the face follows the curve
//! instead of spanning it with a flat polygon. Loop vertices keep their
//! authored position.
//!
//! The face's sense is its loops' winding, as on a plane face: triangles
//! follow the largest ring's turn in `(u, w)`. For a valid face that is
//! `C' x d` reversed by `SameSense = .F.`; CATIA writes faces where the two
//! disagree, and the loops are what agree with the neighbouring faces.
//!
//! A profile or curve the sampler does not support, loops that are not on
//! the surface, a ring wound around a closed curve, or a triangulation that
//! fails keep the planar boundary the face was drawn with before.

use super::super::helpers::push_rebased;
use super::bounds::{edge_distance_2d, face_regions, inside_2d, note_face_refused, noting_refusal};
use super::curves::{resolve_present, Refused};
use super::polyline::try_sample_curve_polyline;
use crate::math::tol;
use crate::placement::Axis2Placement;
use crate::{Error, Point2, Point3, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};

/// Most loop points a face may map. Past this the face stays planar.
const MAX_LOOP_POINTS: usize = 16_384;
/// A sampled chord is off its curve by at most this fraction of its length
/// for arcs up to 60 degrees, so a loop point is accepted that far from the
/// curve's polyline too. Unit: relative to the longest chord.
const CHORD_SAGITTA_REL: f64 = 0.25;
/// An interior point closer than this fraction of the point spacing to a
/// loop edge is left out, so no sliver separates it from the edge.
const EDGE_CLEARANCE: f64 = 0.25;
/// Most interior rows along the extrusion direction, and most interior
/// points. The surface is straight along `d`, so rows only shape triangles.
const MAX_ROWS: usize = 32;
const MAX_INTERIOR_POINTS: usize = 8_192;

/// The face's triangles in the face's frame, rebased when evaluated.
#[derive(Debug, Clone)]
pub(crate) struct ExtrusionMesh {
    positions: Vec<Point3<f64>>,
    indices: Vec<u32>,
    rtc: (f64, f64, f64),
}

impl ExtrusionMesh {
    pub(super) fn evaluate(self) -> (Vec<f32>, Vec<u32>) {
        let mut positions = Vec::with_capacity(self.positions.len() * 3);
        push_rebased(&mut positions, &self.positions, self.rtc);
        (positions, self.indices)
    }
}

/// The face meshed on its surface, or `None` to keep the planar boundary.
/// Swept-curve data that is present but does not resolve refuses the face,
/// as it does a surface-of-revolution face.
pub(super) fn lower_extrusion(
    face: &DecodedEntity,
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<Option<ExtrusionMesh>> {
    let Some(sweep) = read_sweep(face, surface, decoder, quality)? else { return Ok(None) };
    let rings: Vec<Vec<Point3<f64>>> = face_regions(face, decoder, quality)?
        .into_iter()
        .flat_map(|region| region.outer.into_iter().chain(region.holes))
        .collect();
    Ok(mesh_on_surface(&sweep, &rings).map(|(positions, indices)| ExtrusionMesh { positions, indices, rtc }))
}

/// The swept curve's samples in the face's frame and the unit extrusion
/// direction.
struct Sweep {
    curve: Vec<Point3<f64>>,
    direction: Vector3<f64>,
}

fn read_sweep(
    face: &DecodedEntity,
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
) -> Result<Option<Sweep>> {
    let refused = |Refused| {
        note_face_refused(&face.ifc_type);
        Error::geometry(format!(
            "surface of linear extrusion face #{} has a swept curve that does not resolve; refusing the face",
            face.id
        ))
    };
    let Some(profile) = resolve_present(surface.get(slot::IfcSweptSurface::SWEPT_CURVE.index()), decoder).map_err(refused)? else {
        return Ok(None);
    };
    // Open and closed arbitrary profiles both hold their curve at slot 2.
    let kind = profile.ifc_type.as_str();
    if !(kind.eq_ignore_ascii_case("IFCARBITRARYOPENPROFILEDEF") || kind.eq_ignore_ascii_case("IFCARBITRARYCLOSEDPROFILEDEF")) {
        return Ok(None);
    }
    let Some(curve) = resolve_present(profile.get(slot::IfcArbitraryOpenProfileDef::CURVE.index()), decoder).map_err(refused)? else {
        return Ok(None);
    };
    let mut points = try_sample_curve_polyline(&curve, decoder, quality).map_err(refused)?;
    let Some(ratios) = decoder.direction3_at(surface, slot::IfcSurfaceOfLinearExtrusion::EXTRUDED_DIRECTION.index())? else {
        return Ok(None);
    };
    let mut direction = Vector3::from(ratios);
    if let Some(position) = resolve_present(surface.get(slot::IfcSweptSurface::POSITION.index()), decoder).map_err(refused)? {
        let frame = noting_refusal(face, Axis2Placement::read_3d(&position, decoder).map(|p| p.matrix()).map_err(Into::into))?;
        for p in &mut points {
            *p = frame.transform_point(p);
        }
        direction = frame.transform_vector(&direction);
    }
    let Some(direction) = direction.try_normalize(f64::EPSILON) else { return Ok(None) };
    points.dedup_by(|a, b| (*a - *b).norm() <= f64::EPSILON * a.coords.norm().max(1.0));
    if points.len() < 2 {
        return Ok(None);
    }
    Ok(Some(Sweep { curve: points, direction }))
}

/// A loop point in `(u, w)`, with the authored point it came from.
#[derive(Clone, Copy)]
struct UwPoint {
    uw: Point2<f64>,
    xyz: Point3<f64>,
}

/// The rings' mesh on the surface: positions and triangle indices.
fn mesh_on_surface(sweep: &Sweep, rings: &[Vec<Point3<f64>>]) -> Option<(Vec<Point3<f64>>, Vec<u32>)> {
    let total: usize = rings.iter().map(Vec::len).sum();
    let first = rings.iter().flatten().next()?;
    if total > MAX_LOOP_POINTS {
        return None;
    }
    let (lo, hi) = rings.iter().flatten().fold((first.coords, first.coords), |(lo, hi), p| (lo.inf(&p.coords), hi.sup(&p.coords)));
    let size = (hi - lo).norm();
    let lengths = arc_lengths(&sweep.curve);
    let chord = lengths.windows(2).map(|w| w[1] - w[0]).fold(0.0, f64::max);
    let reach = (size * tol::EXTRUSION_FACE_OFF_SURFACE_REL).max(chord * CHORD_SAGITTA_REL);
    let period = ((sweep.curve[0] - sweep.curve[sweep.curve.len() - 1]).norm() <= size * tol::EXTRUSION_FACE_COINCIDENT_REL)
        .then(|| lengths[lengths.len() - 1]);
    let mut uw_rings = Vec::with_capacity(rings.len());
    for ring in rings {
        let mut uw = Vec::with_capacity(ring.len());
        for p in ring {
            let (u, w, distance) = invert(sweep, &lengths, p);
            if !(distance <= reach) {
                return None;
            }
            uw.push(UwPoint { uw: Point2::new(u, w), xyz: *p });
        }
        uw_rings.push(uw);
    }
    if let Some(period) = period {
        if !unwrap(&mut uw_rings, period) {
            return None;
        }
    }
    triangulate(sweep, &lengths, period, &uw_rings, size * tol::EXTRUSION_FACE_COINCIDENT_REL)
}

/// Cumulative chord length at each curve sample.
fn arc_lengths(curve: &[Point3<f64>]) -> Vec<f64> {
    let mut lengths = Vec::with_capacity(curve.len());
    let mut total = 0.0;
    lengths.push(0.0);
    for pair in curve.windows(2) {
        total += (pair[1] - pair[0]).norm();
        lengths.push(total);
    }
    lengths
}

/// `(u, w, distance)` of `p`: the nearest point of the curve's polyline seen
/// along `d` (both projected on the plane normal to `d`), and `p`'s offset
/// from it along `d`. The curve need not lie in a plane.
fn invert(sweep: &Sweep, lengths: &[f64], p: &Point3<f64>) -> (f64, f64, f64) {
    let d = sweep.direction;
    let flat = |v: Vector3<f64>| v - d * v.dot(&d);
    let mut best = (0.0, 0.0, f64::INFINITY);
    for (k, pair) in sweep.curve.windows(2).enumerate() {
        let (e, r) = (flat(pair[1] - pair[0]), flat(p - pair[0]));
        let t = (r.dot(&e) / e.norm_squared().max(f64::MIN_POSITIVE)).clamp(0.0, 1.0);
        let distance = (r - e * t).norm();
        if distance < best.2 {
            let on_curve = pair[0] + (pair[1] - pair[0]) * t;
            best = (lengths[k] + t * (lengths[k + 1] - lengths[k]), (p - on_curve).dot(&d), distance);
        }
    }
    best
}

/// On a closed curve, unwrap each ring across the seam and move later rings
/// by whole periods beside the first. False when a ring winds around the
/// curve (a band, which no region of `(u, w)` is).
fn unwrap(rings: &mut [Vec<UwPoint>], period: f64) -> bool {
    let mut anchor: Option<f64> = None;
    for ring in rings.iter_mut() {
        let mut last: Option<f64> = None;
        for p in ring.iter_mut() {
            if let Some(prev) = last {
                p.uw.x += ((prev - p.uw.x) / period).round() * period;
            }
            last = Some(p.uw.x);
        }
        let (Some(start), Some(end)) = (ring.first(), ring.last()) else { continue };
        if (end.uw.x - start.uw.x).abs() > period * 0.5 {
            return false;
        }
        let centre = ring.iter().map(|p| p.uw.x).sum::<f64>() / ring.len() as f64;
        let shift = anchor.map_or(0.0, |a| ((a - centre) / period).round() * period);
        anchor.get_or_insert(centre);
        for p in ring.iter_mut() {
            p.uw.x += shift;
        }
    }
    true
}

/// Constrained Delaunay over the rings plus interior surface points (a
/// column at every curve sample inside the rings' `u` range), keeping the
/// triangles inside an odd number of rings.
fn triangulate(
    sweep: &Sweep,
    lengths: &[f64],
    period: Option<f64>,
    rings: &[Vec<UwPoint>],
    coincident: f64,
) -> Option<(Vec<Point3<f64>>, Vec<u32>)> {
    let first = rings.iter().flatten().next()?.uw;
    let (lo, hi) = rings.iter().flatten().fold((first, first), |(lo, hi), p| (lo.inf(&p.uw), hi.sup(&p.uw)));
    let (du, dw) = (hi.x - lo.x, hi.y - lo.y);
    if !(du > coincident && dw > coincident) {
        return None;
    }
    // Coordinates relative to the rings' box, in units of its larger side.
    let scale = du.max(dw);
    let local = |uw: Point2<f64>| Point2::new((uw.x - lo.x) / scale, (uw.y - lo.y) / scale);
    let eps = coincident / scale;
    let mut points: Vec<Point2<f64>> = Vec::new();
    let mut xyz: Vec<Point3<f64>> = Vec::new();
    let mut segments: Vec<(usize, usize)> = Vec::new();
    let mut flat_rings: Vec<Vec<Point2<f64>>> = Vec::new();
    for ring in rings {
        let mut flat: Vec<(Point2<f64>, Point3<f64>)> = Vec::with_capacity(ring.len());
        for p in ring {
            let g = local(p.uw);
            if flat.last().is_none_or(|(q, _)| (q - g).norm() > eps) {
                flat.push((g, p.xyz));
            }
        }
        while flat.len() > 1 && (flat[0].0 - flat[flat.len() - 1].0).norm() <= eps {
            flat.pop();
        }
        if flat.len() < 3 {
            continue;
        }
        let base = points.len();
        segments.extend((0..flat.len()).map(|k| (base + k, base + (k + 1) % flat.len())));
        points.extend(flat.iter().map(|(g, _)| *g));
        xyz.extend(flat.iter().map(|(_, p)| *p));
        flat_rings.push(flat.into_iter().map(|(g, _)| g).collect());
    }
    if flat_rings.is_empty() {
        return None;
    }
    // Columns: every curve sample strictly inside the u range, on every
    // period the range covers for a closed curve.
    let laps = period.map_or(0..=0, |p| (lo.x / p).floor() as i64..=(hi.x / p).ceil() as i64);
    let mut columns: Vec<(f64, usize)> = Vec::new();
    for lap in laps {
        let offset = period.map_or(0.0, |p| lap as f64 * p);
        // A closed curve's last sample is its first.
        let samples = lengths.len() - usize::from(period.is_some());
        columns.extend(
            lengths[..samples].iter().enumerate().map(|(k, &s)| (s + offset, k)).filter(|&(u, _)| u - lo.x > coincident && hi.x - u > coincident),
        );
    }
    // Columns closer than the finest row spacing would only add needles: keep
    // one per `dw / MAX_ROWS` of u. A face narrow in u keeps none, and its
    // loops, sampled along the curve, carry its shape on their own.
    let gap = dw / MAX_ROWS as f64;
    let mut last = lo.x;
    columns.retain(|&(u, _)| {
        let keep = u - last >= gap && hi.x - u >= gap;
        if keep {
            last = u;
        }
        keep
    });
    let spacing = du / (columns.len() + 1) as f64;
    let rows = ((dw / spacing).ceil() as usize).clamp(2, MAX_ROWS).min((MAX_INTERIOR_POINTS / columns.len().max(1)).max(2));
    let clearance = EDGE_CLEARANCE * spacing.min(dw / rows as f64) / scale;
    let inside = |p: &Point2<f64>| flat_rings.iter().filter(|ring| inside_2d(p, ring)).count() % 2 == 1;
    for &(u, k) in &columns {
        for j in 1..rows {
            let w = lo.y + dw * j as f64 / rows as f64;
            let g = local(Point2::new(u, w));
            if inside(&g) && flat_rings.iter().all(|ring| edge_distance_2d(&g, ring) > clearance) {
                points.push(g);
                xyz.push(sweep.curve[k] + sweep.direction * w);
            }
        }
    }
    let (_, triangles) = crate::cdt::triangulate_pslg(&points, &segments)?;
    // The CDT winds counter-clockwise; a clockwise outer ring turns the face.
    let outer = flat_rings.iter().map(|ring| ring_area(ring)).fold(0.0, |a: f64, b| if b.abs() > a.abs() { b } else { a });
    let mut indices = Vec::with_capacity(triangles.len());
    for t in triangles.chunks_exact(3) {
        let (a, b, c) = (points[t[0]], points[t[1]], points[t[2]]);
        if inside(&Point2::new((a.x + b.x + c.x) / 3.0, (a.y + b.y + c.y) / 3.0)) {
            let t = if outer < 0.0 { [t[0], t[2], t[1]] } else { [t[0], t[1], t[2]] };
            indices.extend(t.iter().map(|&i| i as u32));
        }
    }
    (!indices.is_empty()).then_some((xyz, indices))
}

/// Signed area of a ring, positive when counter-clockwise.
fn ring_area(ring: &[Point2<f64>]) -> f64 {
    let n = ring.len();
    (0..n).map(|i| ring[i].x * ring[(i + 1) % n].y - ring[(i + 1) % n].x * ring[i].y).sum::<f64>() * 0.5
}

#[cfg(test)]
#[path = "extrusion_tests.rs"]
mod tests;
