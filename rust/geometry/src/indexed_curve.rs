// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcIndexedPolyCurve.Segments` as vertices, for readers that draw the curve
//! itself (#14048). The profile and directrix samplers in `profiles` choose
//! their own density for meshes; here the caller does.

use crate::analytic::{arc_through, AnalyticCurveSegment};
use crate::curve_source::point_values;
use crate::profiles::indexed_segment;
use ifc_lite_core::AttributeValue;

/// An arc that sweeps less than this many radians is drawn as two chords
/// through its authored point. Its sagitta is at most about 2% of its chord, the
/// limit under which the trimmed-circle reader of 2D symbols draws one chord.
const SHALLOW_SWEEP: f64 = 0.16;

/// Emit the vertices `segments` run through, in order, in the curve's own frame
/// and raw file units, with z = 0 for a 2D list. `rows` is the point list's
/// `CoordList`; a row no segment names is not on the curve and is not read.
///
/// `arc_chords(radius, sweep)` gives the number of chords for one arc, the
/// radius in file units and the sweep in positive radians. Both ends of an arc
/// are its authored points. It is not called for an arc under 0.16 radians or
/// for three points without a circle through them: those are joined in the
/// authored order, two chords. The vertex two segments share is emitted by
/// both.
///
/// `emit` returns `None` to stop. The result is `None` then, and when an index
/// names no row, a named row is unreadable or beyond the `f32` range, a segment
/// is not an index list, a line has fewer than two indices or an arc not
/// exactly three. Vertices emitted before that are not a usable part of the
/// curve.
pub fn sample_indexed_segments(
    rows: &[AttributeValue],
    segments: &[AttributeValue],
    arc_chords: impl Fn(f64, f64) -> usize,
    mut emit: impl FnMut([f64; 3]) -> Option<()>,
) -> Option<()> {
    let point = |index: &AttributeValue| {
        let index = index.as_float().filter(|f| *f >= 1.0 && f.fract() == 0.0)?;
        point_values(rows.get(index as usize - 1)?.as_list()?).ok()
    };
    for segment in segments {
        let (is_arc, indices) = indexed_segment(segment);
        let indices = indices?;
        if !is_arc {
            if indices.len() < 2 {
                return None;
            }
            for index in indices {
                emit(point(index)?)?;
            }
            continue;
        }
        let [start, through, end] = indices else {
            return None;
        };
        let (start, through, end) = (point(start)?, point(through)?, point(end)?);
        emit(start)?;
        match arc_through(start, through, end) {
            Some(AnalyticCurveSegment::Arc {
                center,
                normal,
                x_axis: x,
                radius,
                start_angle,
                sweep_angle,
            }) if sweep_angle.abs() >= SHALLOW_SWEEP => {
                let y = [
                    normal[1] * x[2] - normal[2] * x[1],
                    normal[2] * x[0] - normal[0] * x[2],
                    normal[0] * x[1] - normal[1] * x[0],
                ];
                let chords = arc_chords(radius, sweep_angle.abs());
                for i in 1..chords {
                    let angle = start_angle + sweep_angle * i as f64 / chords as f64;
                    let (sin, cos) = angle.sin_cos();
                    emit(std::array::from_fn(|axis| {
                        center[axis] + radius * (cos * x[axis] + sin * y[axis])
                    }))?;
                }
            }
            _ => emit(through)?,
        }
        emit(end)?;
    }
    Some(())
}
