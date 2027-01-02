// SPDX-License-Identifier: MPL-2.0

//! How many straight pieces a sectioned solid needs between two authored
//! sections: enough that none turns by more than [`MAX_ANGLE_STEP_RAD`], and
//! enough that no point of the section strays from its path by more than the
//! quality's chord tolerance. Turn alone is not enough on a large radius: a
//! 26 m deck slab at R 660 m turns by less than one angle step, and its chord
//! is 129 mm off.

use super::sectioned_mesh::{same_topology, Section};
use super::sectioned_positions::PositionAlongDirectrix;
use super::{compute_frame, lerp_position, Directrix};
use crate::alignment_arc_length::ArcLengthMap;
use crate::profiles::MAX_SWEEP_VERTICES;
use crate::{scale_segments, Result, TessellationQuality};
use nalgebra::{Point2, Point3, Vector3};

/// Most heading change one piece may span at `Medium`.
const MAX_ANGLE_STEP_RAD: f64 = 0.0349; // 2°

/// Most pieces between two authored sections. A span that needs more is drawn
/// with this many and reported (`LineCut::TooFewPieces`).
pub(super) const MAX_PIECES: usize = 4096;

/// Pieces at `Medium` that the turn of a span gets before the ring points of a
/// hollow solid are shared out.
const FIRST_PIECES: usize = 256;

/// Share of a smooth stretch over which its bend is measured. The short one
/// finds a sharp bend at an end, the long one still measures where the short
/// one drowns in the rounding of map coordinates. Neither reads too much.
const BEND_STEPS: [f64; 2] = [1.0 / 1024.0, 1.0 / 32.0];

/// Most times a count is raised after its chords were checked. Each time the
/// share by which it falls short goes down to its square root at least.
const MAX_CHECKS: usize = 24;

/// A joint this close to the end of a piece, in pieces, is at its end. Chords
/// are checked this far inside: on the joint the frame is that of the stretch
/// before it.
const ON_JOINT: f64 = 1e-6;

type Authored = (Section, PositionAlongDirectrix);

/// The authored sections of one solid, sorted by station.
pub(super) struct Loft<'a> {
    pub(super) authored: &'a [Authored],
    pub(super) arc_map: Option<&'a ArcLengthMap>,
    pub(super) fixed_axis_vertical: bool,
}

/// Pieces of one span.
#[derive(Clone, Copy)]
struct Count {
    /// What it gets in any case.
    first: usize,
    /// What its turn and the chord tolerance ask for, not limited yet.
    needed: usize,
}

/// A span drawn with fewer pieces than it needs.
#[derive(Clone, Copy)]
pub(super) struct Short {
    pub(super) drawn: usize,
    pub(super) needed: usize,
}

/// Pieces of every span of `loft`, and the span that falls shortest of its
/// need, if any. `tolerance` is the largest distance from the path, in file
/// units.
pub(super) fn pieces(
    loft: &Loft<'_>,
    directrix: &mut Directrix<'_, '_>,
    quality: TessellationQuality,
    tolerance: f64,
) -> Result<(Vec<usize>, Option<Short>)> {
    let authored = loft.authored;
    let smooth = directrix.smooth_breaks();
    let counts = authored
        .windows(2)
        .map(|pair| count(loft, [&pair[0], &pair[1]], directrix, smooth.as_deref(), quality, tolerance))
        .collect::<Result<Vec<_>>>()?;
    let mut steps: Vec<usize> = counts.iter().map(|c| c.needed.min(MAX_PIECES)).collect();
    // A solid with holes is refused above MAX_SWEEP_VERTICES ring points.
    // Staying close to the curve must not cause that: what the first pieces
    // leave is shared out, so the sum stays below the limit.
    let placed = placed_points(authored, &steps);
    if sweeps_new_rings(authored) && placed > MAX_SWEEP_VERTICES {
        let first: Vec<usize> = counts.iter().map(|c| c.first).collect();
        let reserved = placed_points(authored, &first);
        let share = MAX_SWEEP_VERTICES.saturating_sub(reserved) as f64 / (placed - reserved).max(1) as f64;
        for (n, first) in steps.iter_mut().zip(first) {
            *n = first + ((*n - first) as f64 * share) as usize;
        }
    }
    let short = counts.iter().zip(&steps).filter(|(c, n)| c.needed > **n);
    let short = short.map(|(c, n)| Short { drawn: *n, needed: c.needed });
    let lack = |s: &Short| s.needed as f64 / s.drawn as f64;
    let shortest = short.max_by(|a, b| lack(a).total_cmp(&lack(b)));
    Ok((steps, shortest))
}

pub(super) fn sweeps_new_rings(authored: &[Authored]) -> bool {
    authored.iter().any(|(section, _)| crate::profiles::sweeps_new_rings(section))
}

/// Ring points the loft places with `steps` pieces per span.
pub(super) fn placed_points(authored: &[Authored], steps: &[usize]) -> usize {
    let points = |(section, _): &Authored| section.iter().map(crate::profiles::region_points).sum::<usize>();
    let spans = authored.windows(2).zip(steps);
    points(&authored[0]) + spans.map(|(pair, n)| n * points(&pair[0]).max(points(&pair[1]))).sum::<usize>()
}

fn count(
    loft: &Loft<'_>,
    span: [&Authored; 2],
    directrix: &mut Directrix<'_, '_>,
    smooth: Option<&[f64]>,
    quality: TessellationQuality,
    tolerance: f64,
) -> Result<Count> {
    let [a, b] = span.map(|(_, at)| at);
    if (b.distance_along - a.distance_along).abs() < 1e-9 {
        return Ok(Count { first: 1, needed: 1 });
    }
    let from = a.checked_horizontal_station(loft.arc_map)?;
    let to = b.checked_horizontal_station(loft.arc_map)?;
    let by_turn = (turn(from, to, directrix)? / MAX_ANGLE_STEP_RAD).ceil() as usize;
    let first = scale_segments(by_turn, 1, FIRST_PIECES, quality);
    // The bound only keeps the scaling finite: every level may pass MAX_PIECES.
    let by_turn = scale_segments(by_turn, 1, 8 * MAX_PIECES, quality);
    let Some(breaks) = smooth else { return Ok(Count { first, needed: by_turn }) };
    let inside = breaks.partition_point(|s| *s <= from)..breaks.partition_point(|s| *s < to);
    let breaks = breaks.get(inside).unwrap_or_default();
    Ok(Count { first, needed: by_turn.max(by_chord(loft, span, directrix, breaks, tolerance)?) })
}

/// Summed angle between the 3D tangents of 17 stations.
fn turn(from: f64, to: f64, directrix: &mut Directrix<'_, '_>) -> Result<f64> {
    const PROBES: usize = 16;
    let mut total = 0.0;
    let mut previous: Option<Vector3<f64>> = None;
    for i in 0..=PROBES {
        let t = i as f64 / PROBES as f64;
        let tangent = directrix.evaluate_checked(from + (to - from) * t)?.tangent;
        if let Some(previous) = previous {
            total += previous.dot(&tangent).clamp(-1.0, 1.0).acos();
        }
        previous = Some(tangent);
    }
    Ok(total)
}

/// Pieces after which no chord is farther than `tolerance` from the path of a
/// section point. The bend is read from points placed as the loft places them,
/// so offsets, a changing section and distances along the slope all count.
/// Chords where a bend can be sharpest are then checked themselves.
fn by_chord(
    loft: &Loft<'_>,
    span: [&Authored; 2],
    directrix: &mut Directrix<'_, '_>,
    breaks: &[f64],
    tolerance: f64,
) -> Result<usize> {
    let points = section_points(&span[0].0, &span[1].0);
    let mut ends = vec![0.0];
    for station in breaks {
        ends.push(share_at(*station, loft, span)?);
    }
    ends.push(1.0);
    // An ellipse has no corners, only the tips where it bends most.
    let corners = directrix.alignment.is_some();
    // A frame that exists at no probe decides nothing here. The loft reports it
    // where it needs one.
    let mut at = |t: f64| place(t, loft, span, &points, directrix).ok();
    let mut most = 0.0_f64;
    for stretch in ends.windows(2) {
        let (from, to) = (stretch[0], stretch[1]);
        for step in BEND_STEPS.map(|share| (to - from) * share) {
            // Half a step off the ends: a corner there is not a bend.
            for middle in [from + 1.5 * step, 0.5 * (from + to), to - 1.5 * step] {
                let (Some(a), Some(b), Some(c)) = (at(middle - step), at(middle), at(middle + step)) else { continue };
                let bends = a.iter().zip(&b).zip(&c).map(|((a, b), c)| sideways(a, b, c));
                let bend = bends.fold(0.0, f64::max) / (step * step);
                most = if bend.is_finite() { most.max(bend) } else { most };
            }
        }
    }
    // A chord over the share 1 / n is off by `most / n² / 8`.
    let mut n = (most / (8.0 * tolerance)).sqrt().ceil().max(1.0);
    for _ in 0..MAX_CHECKS {
        let mut off = 0.0_f64;
        for stretch in ends.windows(2) {
            // The pieces that lie in the stretch, or touch it where no corner is.
            let (from, to) = (stretch[0] * n, stretch[1] * n);
            let (first, last, from, to) = if corners {
                ((from - ON_JOINT).ceil(), (to + ON_JOINT).floor() - 1.0, from + ON_JOINT, to - ON_JOINT)
            } else {
                (from.floor(), to.ceil() - 1.0, 0.0, n)
            };
            if first <= last {
                for piece in [first, (0.5 * (first + last)).floor(), last] {
                    let (a, b) = (piece.max(from) / n, (piece + 1.0).min(to) / n);
                    let mut error = chord_error(a, b, tolerance, &mut at);
                    if corners && error > 0.9 * tolerance {
                        // An arc that ends vertical bends most on the joint
                        // itself. Only a corner there adds much more.
                        let whole = chord_error(piece / n, (piece + 1.0) / n, tolerance, &mut at);
                        error = if whole < 1.1 * error { error.max(whole) } else { error };
                    }
                    off = off.max(error);
                }
            }
        }
        if off <= tolerance {
            break;
        }
        n = (n * (off / tolerance).sqrt()).ceil().max(n + 1.0);
    }
    Ok(n as usize)
}

/// Largest distance of the placed points from the chord between two shares. A
/// path may bend mostly at one end of its chord, so it is read at quarters, and
/// closer around the worst of them where that can decide against `tolerance`.
fn chord_error(from: f64, to: f64, tolerance: f64, at: &mut impl FnMut(f64) -> Option<Vec<Point3<f64>>>) -> f64 {
    let (Some(a), Some(b)) = (at(from), at(to)) else { return 0.0 };
    let mut off = |share: f64| {
        let path = at(from + (to - from) * share).unwrap_or_default();
        let sides = a.iter().zip(&b).zip(&path).map(|((a, b), p)| {
            let along = (b - a).try_normalize(0.0).unwrap_or_default();
            (p - a).cross(&along).norm() - 4.0 * f64::EPSILON * p.coords.amax()
        });
        sides.fold(0.0, f64::max)
    };
    let (mut share, mut worst) = (0.5, off(0.5));
    for step in [0.25, 0.125, 0.0625, 0.03125] {
        // Quarters miss at most a sixteenth of the largest distance.
        if step < 0.25 && worst < 0.9 * tolerance {
            break;
        }
        for other in [share - step, share + step] {
            let distance = off(other);
            if distance > worst {
                (share, worst) = (other, distance);
            }
        }
    }
    worst
}

/// Points of both sections that the loft joins, and every point of both where
/// it joins none.
fn section_points(a: &Section, b: &Section) -> Vec<(Point2<f64>, Point2<f64>)> {
    let points = |s: &Section| -> Vec<Point2<f64>> {
        s.iter().flat_map(|region| region.outer.iter().chain(region.holes.iter().flatten())).copied().collect()
    };
    let (a_points, b_points) = (points(a), points(b));
    if same_topology(a, b) {
        return a_points.into_iter().zip(b_points).collect();
    }
    a_points.into_iter().chain(b_points).map(|p| (p, p)).collect()
}

/// Share of the span at which the loft reaches `station`.
fn share_at(station: f64, loft: &Loft<'_>, [a, b]: [&Authored; 2]) -> Result<f64> {
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..52 {
        let middle = 0.5 * (low + high);
        if lerp_position(&a.1, &b.1, middle).checked_horizontal_station(loft.arc_map)? < station {
            low = middle;
        } else {
            high = middle;
        }
    }
    Ok(high)
}

/// The section points at the share `t` of the span.
fn place(
    t: f64,
    loft: &Loft<'_>,
    [a, b]: [&Authored; 2],
    points: &[(Point2<f64>, Point2<f64>)],
    directrix: &mut Directrix<'_, '_>,
) -> Result<Vec<Point3<f64>>> {
    let frame = compute_frame(directrix, loft.arc_map, &lerp_position(&a.1, &b.1, t), loft.fixed_axis_vertical)?;
    let blend = |p: f64, q: f64| p * (1.0 - t) + q * t;
    let placed = |(p, q): &(Point2<f64>, Point2<f64>)| {
        frame.origin + frame.right * blend(p.x, q.x) + frame.up * blend(p.y, q.y)
    };
    Ok(points.iter().map(placed).collect())
}

/// Change of direction from `a`-`b` to `b`-`c`, square to `a`-`c`. Points that
/// only move at another pace along a straight path stay on their chord. Less
/// what rounding can add.
fn sideways(a: &Point3<f64>, b: &Point3<f64>, c: &Point3<f64>) -> f64 {
    let change = (c - b) - (b - a);
    let along = (c - a).try_normalize(0.0).unwrap_or_default();
    let rounding = 16.0 * f64::EPSILON * b.coords.amax();
    (change.cross(&along).norm() - rounding).max(0.0)
}

#[cfg(test)]
#[path = "sectioned_pieces_tests.rs"]
mod tests;
