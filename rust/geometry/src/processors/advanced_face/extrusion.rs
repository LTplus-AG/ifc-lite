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
//! On a closed swept curve, rings are unwrapped across its seam, and a face
//! bounded by two rings wound round the curve is cut along the seam (see
//! `extrusion_seam.rs`).
//!
//! A profile or curve the sampler does not support, loops that are not on
//! the surface, rings wound round the curve that bound no band, a face
//! costing more than `tol::EXTRUSION_FACE_MAX_WORK`, or a triangulation that
//! fails keep the planar boundary the face was drawn with before.

use super::super::helpers::push_rebased;
use super::bounds::{edge_distance_2d, face_regions, inside_2d, note_face_refused, noting_refusal};
use super::curves::{resolve_present, Refused};
use super::polyline::try_sample_curve_polyline;
use crate::math::tol;
use crate::placement::Axis2Placement;
use crate::profiles::ProfileProcessor;
use crate::{Error, Point2, Point3, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema};
use std::collections::HashSet;

#[path = "extrusion_seam.rs"]
mod seam;

/// Most loop points a face may map. Past this the face stays planar.
const MAX_LOOP_POINTS: usize = 16_384;
/// A sampled chord is off its curve by at most this fraction of its length
/// for arcs up to 60 degrees, so a loop point is accepted that far from the
/// curve's polyline too. Unit: relative to the longest chord of a curved
/// span; an authored straight segment is its own curve and gets none.
const CHORD_SAGITTA_REL: f64 = 0.25;
/// An interior point closer than this fraction of the larger point spacing
/// (columns or rows) to a loop edge is left out, so no needle separates it
/// from the edge. A face narrower than that keeps no interior column.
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

/// The swept curve's samples in the face's frame, the unit extrusion
/// direction, and the longest chord of a curved span.
struct Sweep {
    curve: Vec<Point3<f64>>,
    direction: Vector3<f64>,
    arc_chord: f64,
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
    let (mut points, arc_chord) = sample_swept_curve(&curve, decoder, quality).map_err(refused)?;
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
    Ok(Some(Sweep { curve: points, direction, arc_chord }))
}

type Samples = std::result::Result<(Vec<Point3<f64>>, f64), Refused>;

/// The swept curve's samples and the longest chord of a curved span. A
/// composite curve joins its segments' samples; empty when any part has no
/// sampler.
fn sample_swept_curve(curve: &DecodedEntity, decoder: &mut EntityDecoder, quality: TessellationQuality) -> Samples {
    if !curve.ifc_type.as_str().eq_ignore_ascii_case("IFCCOMPOSITECURVE") {
        return sample_leaf_curve(curve, decoder, quality);
    }
    let (mut points, mut arc_chord) = (Vec::new(), 0.0_f64);
    for segment in curve.get(slot::IfcCompositeCurve::SEGMENTS.index()).and_then(|a| a.as_list()).unwrap_or_default() {
        let segment = resolve_present(Some(segment), decoder)?.ok_or(Refused)?;
        let Some(parent) = resolve_present(segment.get(slot::IfcCompositeCurveSegment::PARENT_CURVE.index()), decoder)? else {
            return Ok((Vec::new(), 0.0));
        };
        let (mut part, chord) = sample_leaf_curve(&parent, decoder, quality)?;
        if part.is_empty() {
            return Ok((Vec::new(), 0.0));
        }
        if !segment.get_bool(slot::IfcCompositeCurveSegment::SAME_SENSE.index()).unwrap_or(true) {
            part.reverse();
        }
        points.extend(part);
        arc_chord = arc_chord.max(chord);
    }
    Ok((points, arc_chord))
}

fn sample_leaf_curve(curve: &DecodedEntity, decoder: &mut EntityDecoder, quality: TessellationQuality) -> Samples {
    let longest = |spans: &mut dyn Iterator<Item = &[Point3<f64>]>| spans.map(|s| (s[1] - s[0]).norm()).fold(0.0, f64::max);
    let kind = curve.ifc_type.as_str().to_ascii_uppercase();
    if kind == "IFCINDEXEDPOLYCURVE" {
        let points = ProfileProcessor::new(IfcSchema::new()).get_curve_points(curve, decoder, quality).map_err(|_| Refused)?;
        // A span between two authored points is a line segment; any other
        // is a chord of an arc segment.
        let authored = indexed_points(curve, decoder)?;
        let key = |p: &Point3<f64>| [p.x.to_bits(), p.y.to_bits(), p.z.to_bits()];
        let chord = longest(&mut points.windows(2).filter(|s| !(authored.contains(&key(&s[0])) && authored.contains(&key(&s[1])))));
        return Ok((points, chord));
    }
    let points = try_sample_curve_polyline(curve, decoder, quality)?;
    let straight = match kind.as_str() {
        "IFCPOLYLINE" | "IFCLINE" => true,
        "IFCTRIMMEDCURVE" => resolve_present(curve.get(slot::IfcTrimmedCurve::BASIS_CURVE.index()), decoder)?
            .is_some_and(|b| b.ifc_type.as_str().eq_ignore_ascii_case("IFCLINE")),
        _ => false,
    };
    let chord = if straight { 0.0 } else { longest(&mut points.windows(2)) };
    Ok((points, chord))
}

/// An `IfcIndexedPolyCurve`'s authored points, by coordinate bits.
fn indexed_points(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> std::result::Result<HashSet<[u64; 3]>, Refused> {
    let list = resolve_present(curve.get(slot::IfcIndexedPolyCurve::POINTS.index()), decoder)?.ok_or(Refused)?;
    // 2D and 3D point lists both hold their rows at CoordList.
    let rows = list.get(slot::IfcCartesianPointList3D::COORD_LIST.index()).and_then(|a| a.as_list()).ok_or(Refused)?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            let c = |i: usize| row.as_list().and_then(|r| r.get(i)).and_then(|v| v.as_float()); // not-an-attribute
            Some([c(0)?.to_bits(), c(1)?.to_bits(), c(2).unwrap_or(0.0).to_bits()])
        })
        .collect())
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
    // Mapping a loop point tests every curve span.
    let work = total as u64 * (sweep.curve.len() as u64 - 1);
    if total > MAX_LOOP_POINTS || work > tol::EXTRUSION_FACE_MAX_WORK {
        return None;
    }
    let (lo, hi) = rings.iter().flatten().fold((first.coords, first.coords), |(lo, hi), p| (lo.inf(&p.coords), hi.sup(&p.coords)));
    let size = (hi - lo).norm();
    let coincident = size * tol::EXTRUSION_FACE_COINCIDENT_REL;
    let lengths = arc_lengths(&sweep.curve);
    let reach = (size * tol::EXTRUSION_FACE_OFF_SURFACE_REL).max(sweep.arc_chord * CHORD_SAGITTA_REL);
    let period = ((sweep.curve[0] - sweep.curve[sweep.curve.len() - 1]).norm() <= coincident).then(|| lengths[lengths.len() - 1]);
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
        uw_rings = seam::unwrap(uw_rings, period, coincident)?;
    }
    triangulate(sweep, &lengths, period, &uw_rings, coincident, work)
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

/// Constrained Delaunay over the rings plus interior surface points (a
/// column at every curve sample inside the rings' `u` range), keeping the
/// triangles inside an odd number of rings. `work` is what mapping the
/// loops cost; past the budget the face keeps its planar boundary.
fn triangulate(
    sweep: &Sweep,
    lengths: &[f64],
    period: Option<f64>,
    rings: &[Vec<UwPoint>],
    coincident: f64,
    work: u64,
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
    // Rows as far apart as the columns, up to MAX_ROWS. A face lower than
    // its column spacing gets one row, no interior points: its loops,
    // sampled along the curve, carry its shape, and an interior row would
    // fold the thin triangles between them.
    let spacing = du / (columns.len() + 1) as f64;
    let rows = ((dw / spacing).ceil() as usize).clamp(1, MAX_ROWS).min((MAX_INTERIOR_POINTS / columns.len().max(1)).max(1));
    // Each candidate interior point is tested against every loop point twice
    // (inside, clearance), each triangle once, with about two triangles per
    // point.
    let (loop_points, candidates) = (points.len() as u64, (columns.len() * (rows - 1)) as u64);
    if work + loop_points * (candidates * 4 + loop_points * 2) > tol::EXTRUSION_FACE_MAX_WORK {
        return None;
    }
    let clearance = EDGE_CLEARANCE * spacing.max(dw / rows as f64) / scale;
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

#[cfg(test)]
#[path = "extrusion_shape_tests.rs"]
mod shape_tests;
