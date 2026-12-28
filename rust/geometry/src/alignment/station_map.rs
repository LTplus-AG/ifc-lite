// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Authored stations of a chord-tessellated curve (#15022).
//!
//! A station counts authored arc length, but a sampled curve is walked along
//! its chords, which are shorter. Every authored segment therefore owns the
//! chords it was sampled to, and its length is spread over them. Stations on
//! an arc stay distinct up to its end, and the segments after an arc start at
//! their authored stations.

use super::authored_length::{
    authored_curve_length, authored_indexed_segment_lengths, MAX_LENGTH_DEPTH, MAX_LENGTH_NODES,
    MIN_LINE_SEGMENT_LENGTH,
};
use super::station::ENDPOINT_REL_TOL;
use crate::curve_segment::{authored_segment_length, try_sample_curve_segment};
use crate::math::tol;
use crate::placement::Axis2Placement;
use crate::profiles::ProfileProcessor;
use crate::{Error, Point3, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};

/// Authored length of a sampled curve, with its station map when the chords
/// are measurably shorter.
#[derive(Debug, Clone)]
pub(crate) struct AuthoredDomain {
    pub(crate) length: f64,
    map: Option<StationMap>,
}

impl AuthoredDomain {
    /// `length` alone: the chords already carry the authored stations.
    pub(super) fn unmapped(length: f64) -> Self {
        Self { length, map: None }
    }

    /// The domain of `curve` measured by `chord_length` over `samples`.
    pub(super) fn mapped(
        curve: &DecodedEntity,
        length: f64,
        samples: &[Point3<f64>],
        chord_length: fn(Vector3<f64>) -> f64,
        decoder: &mut EntityDecoder,
    ) -> Result<Self> {
        Ok(match StationMap::new(curve, length, samples, chord_length, decoder)? {
            Some(map) => Self { length: map.stations.last().copied().unwrap_or(length), map: Some(map) },
            None => Self::unmapped(length),
        })
    }

    /// The 3D domain of a sampled curve, or `None` without an authored length.
    pub(crate) fn spatial(
        curve: &DecodedEntity,
        samples: &[Point3<f64>],
        decoder: &mut EntityDecoder,
    ) -> Result<Option<Self>> {
        let Some(length) = authored_curve_length(curve, decoder) else {
            return Ok(None);
        };
        Self::mapped(curve, length, samples, spatial_length, decoder).map(Some)
    }

    /// Distance along chords of total length `chord_total` for an admitted
    /// authored `station`.
    pub(crate) fn chord_at(&self, station: f64, chord_total: f64) -> f64 {
        self.map.as_ref().map_or(station, |map| map.chord_at(station)).min(chord_total)
    }

    /// Authored station of every sampled vertex, when they differ from the
    /// chord distances.
    pub(super) fn vertex_stations(&self) -> Option<&[f64]> {
        self.map.as_ref().map(|map| map.stations.as_slice())
    }
}

pub(super) fn horizontal_length(chord: Vector3<f64>) -> f64 {
    (chord.x * chord.x + chord.y * chord.y).sqrt()
}

pub(super) fn spatial_length(chord: Vector3<f64>) -> f64 {
    chord.norm()
}

/// Authored station and chord distance of every sampled vertex, both
/// non-decreasing. A vertex maps to its exact chord distance, so a corner
/// keeps its incoming edge.
#[derive(Debug, Clone)]
struct StationMap {
    stations: Vec<f64>,
    chords: Vec<f64>,
}

impl StationMap {
    /// `None` when the chords are not measurably shorter than `length`.
    fn new(
        curve: &DecodedEntity,
        length: f64,
        samples: &[Point3<f64>],
        chord_length: fn(Vector3<f64>) -> f64,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<Self>> {
        // Sum exactly as both evaluators do, so the vertices match theirs.
        let mut total = 0.0;
        let mut chords = vec![total];
        for pair in samples.windows(2) {
            let chord = chord_length(pair[1] - pair[0]);
            if chord >= MIN_LINE_SEGMENT_LENGTH {
                total += chord;
            }
            chords.push(total);
        }
        if !(total > 0.0 && length > total + ENDPOINT_REL_TOL * length) {
            return Ok(None);
        }
        let whole = chords.len() - 1;
        let stations = PieceWalker::pieces(curve, decoder)?
            .and_then(|pieces| vertex_stations(&chords, &pieces))
            // Unknown segment ends: spread the whole length over all chords.
            .or_else(|| vertex_stations(&chords, &[Piece { chords: whole, length }]));
        Ok(stations.map(|stations| Self { stations, chords }))
    }

    fn chord_at(&self, station: f64) -> f64 {
        let i = self.stations.partition_point(|s| *s < station);
        let Some(&end) = self.stations.get(i) else {
            return self.chords.last().copied().unwrap_or(0.0);
        };
        if i == 0 || end == station {
            return self.chords[i];
        }
        let (start, from, to) = (self.stations[i - 1], self.chords[i - 1], self.chords[i]);
        let t = (station - start) / (end - start);
        // Rounding must not put a station past a corner back on its incoming edge.
        (from + t * (to - from)).max(from.next_up()).min(to)
    }
}

/// Spread the length of each piece over its own chords. A piece without a
/// length (a closing marker) or without a chord (shorter than the sampler
/// keeps) joins its neighbour. `None` when the pieces do not account for
/// every chord.
fn vertex_stations(chords: &[f64], pieces: &[Piece]) -> Option<Vec<f64>> {
    let mut ends: Vec<(usize, f64)> = Vec::with_capacity(pieces.len());
    let (mut vertex, mut station) = (0usize, 0.0f64);
    for piece in pieces {
        let start = chords[vertex];
        vertex += piece.chords;
        let end = *chords.get(vertex)?;
        station += piece.length;
        let spans = piece.length > 0.0 && end > start;
        if spans {
            ends.push((vertex, station));
        } else if let Some(last) = ends.last_mut() {
            *last = (vertex, station);
        }
    }
    if ends.last()?.0 + 1 != chords.len() {
        return None;
    }
    let mut stations = Vec::with_capacity(chords.len());
    stations.push(0.0);
    let (mut from, mut base) = (0usize, 0.0f64);
    for (to, end) in ends {
        let scale = (end - base) / (chords[to] - chords[from]);
        stations.extend(
            chords[from + 1..to].iter().map(|chord| (base + (chord - chords[from]) * scale).min(end)),
        );
        stations.push(end);
        (from, base) = (to, end);
    }
    Some(stations)
}

/// One authored segment: its length and the number of chords it was sampled to.
struct Piece {
    chords: usize,
    length: f64,
}

/// The pieces of a curve in sample order, with its first and last sample.
struct Walk {
    pieces: Vec<Piece>,
    ends: (Point3<f64>, Point3<f64>),
}

/// Follows the composite sampler segment by segment to count the chords of
/// each. Only curves [`authored_curve_length`] can measure are followed.
struct PieceWalker<'a, 'src> {
    processor: ProfileProcessor,
    decoder: &'a mut EntityDecoder<'src>,
    budget: usize,
    /// A clothoid past its integration limit. Other gaps only lose the segment ends.
    refused: Option<Error>,
}

impl PieceWalker<'_, '_> {
    fn pieces(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Option<Vec<Piece>>> {
        let processor = ProfileProcessor::new(IfcSchema::new());
        let mut walker = PieceWalker { processor, decoder, budget: MAX_LENGTH_NODES, refused: None };
        let walk = walker.curve(curve, 0);
        match walker.refused {
            Some(error) => Err(error),
            None => Ok(walk.map(|walk| walk.pieces)),
        }
    }

    fn curve(&mut self, curve: &DecodedEntity, depth: u32) -> Option<Walk> {
        if depth > MAX_LENGTH_DEPTH || self.budget == 0 {
            return None;
        }
        self.budget -= 1;
        match curve.ifc_type {
            IfcType::IfcCompositeCurve => self.composite(curve, depth),
            IfcType::IfcIndexedPolyCurve => {
                let lengths = authored_indexed_segment_lengths(curve, self.decoder)?;
                let samples = self
                    .processor
                    .sample_indexed_directrix(curve, self.decoder, TessellationQuality::Medium)
                    .ok()?;
                if samples.segment_ends.len() != lengths.len() {
                    return None;
                }
                let mut vertex = 0;
                let pieces = samples.segment_ends.iter().zip(lengths).map(|(&points, length)| {
                    let last = points.saturating_sub(1);
                    let chords = last - vertex;
                    vertex = last;
                    Piece { chords, length }
                });
                Some(Walk { pieces: pieces.collect(), ends: ends_of(&samples.points)? })
            }
            _ => {
                let length = authored_curve_length(curve, self.decoder)?;
                let points = self
                    .processor
                    .get_curve_points(curve, self.decoder, TessellationQuality::Medium)
                    .ok()?;
                let ends = ends_of(&points)?;
                Some(Walk { pieces: vec![Piece { chords: points.len() - 1, length }], ends })
            }
        }
    }

    fn composite(&mut self, curve: &DecodedEntity, depth: u32) -> Option<Walk> {
        let mut pieces = Vec::new();
        let mut ends: Option<(Point3<f64>, Point3<f64>)> = None;
        for item in curve.attr(slot::IfcCompositeCurve::SEGMENTS)?.as_list()? {
            let segment = self.decoder.decode_by_id(item.as_entity_ref()?).ok()?;
            match segment.ifc_type {
                IfcType::IfcCurveSegment => {
                    let length = authored_segment_length(&segment, self.decoder)?;
                    let mut chords = 0;
                    // The sampler drops a point that repeats the previous one.
                    let points = match try_sample_curve_segment(&segment, self.decoder) {
                        Some(Ok(points)) => points,
                        Some(Err(error)) => {
                            self.refused = Some(error);
                            return None;
                        }
                        None => self.marker_points(&segment)?,
                    };
                    for point in points {
                        let Some((first, last)) = ends else {
                            ends = Some((point, point));
                            continue;
                        };
                        if (last - point).norm() > tol::POINT_COINCIDENT_EPS {
                            ends = Some((first, point));
                            chords += 1;
                        }
                    }
                    pieces.push(Piece { chords, length });
                }
                IfcType::IfcCompositeCurveSegment => {
                    let parent = segment.ref_at(slot::IfcCompositeCurveSegment::PARENT_CURVE)?;
                    let parent = self.decoder.decode_by_id(parent).ok()?;
                    let mut walk = self.curve(&parent, depth + 1)?;
                    let same_sense = segment
                        .logical_at(slot::IfcCompositeCurveSegment::SAME_SENSE)
                        .unwrap_or(true);
                    if !same_sense {
                        walk.pieces.reverse();
                        walk.ends = (walk.ends.1, walk.ends.0);
                    }
                    // The sampler skips its first point, so its first chord
                    // starts at the previous end and no chord is added.
                    ends = Some((ends.map_or(walk.ends.0, |(first, _)| first), walk.ends.1));
                    pieces.append(&mut walk.pieces);
                }
                _ => return None,
            }
        }
        Some(Walk { pieces, ends: ends? })
    }

    /// A zero-length marker has a length on any parent curve. On a parent
    /// without a dense sampler, the composite sampler keeps the marker's
    /// placement origin, or nothing without a placement.
    fn marker_points(&mut self, segment: &DecodedEntity) -> Option<Vec<Point3<f64>>> {
        let placement = match segment.attr(slot::IfcCurveSegment::PLACEMENT) {
            Some(attr) if !attr.is_null() => self.decoder.resolve_ref(attr).ok()?,
            _ => None,
        };
        let Some(placement) = placement else {
            return Some(Vec::new());
        };
        let m = Axis2Placement::read(&placement, self.decoder).ok()?.matrix();
        Some(vec![Point3::new(m[(0, 3)], m[(1, 3)], m[(2, 3)])])
    }
}

fn ends_of(points: &[Point3<f64>]) -> Option<(Point3<f64>, Point3<f64>)> {
    Some((*points.first()?, *points.last()?))
}
