// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A sectioned solid whose stations reach past its `IfcPolyline` (#16102). IFC
//! 4.3.2.0 gives such a station no point (`IfcPolyline` §8.9.3.51 ends at its
//! last point), so the solid is refused. One kind is an ordinary box all the
//! same: an upright rectangle swept along a line of two points. The part on the
//! line is drawn, by the extrusion path.
//!
//! It is read here only as the twelve beams write it, see [`SECTION`]. The ordinary
//! readers put a default in place of some values that do not read. That must not
//! decide that a refused solid is a box, so none of them is used.
//!
//! Which element may ask, and whether the finished box is where it belongs, is
//! decided in `router::line_end`.

use crate::alignment::station::admit_station;
use crate::math::tol::LINE_END_RECTANGLE_M;
use crate::Profile2D;
use ifc_lite_core::AttributeValue::{self, EntityRef, Enum, Float, Integer, List, Null, String, Typed};
use ifc_lite_core::{limits::MAX_MAPPED_ITEM_DEPTH, DecodedEntity, EntityDecoder};
use nalgebra::{Matrix4, Point2, Point3, Vector3};

/// The smallest side and length that is drawn. IFC has no such number. It keeps
/// what rounding may move, [`LINE_END_CORNER_M`], far below the size of the box.
const LEAST_METERS: f64 = 0.01;

/// A line of two points, written as a [`SECTION`] is.
const LINE: &str = "#IFCPOLYLINE((#IFCCARTESIANPOINT((n,n,n)),#IFCCARTESIANPOINT((n,n,n))))";

/// A section of the twelve beams, with every value of every record it refers to: `#` is
/// a reference, `n` a number, `i` an integer, `o` nothing or the number 0, `t` nothing or
/// a text. A solid with anything else in it, or with one value more or less, is not of
/// the kind drawn here.
const SECTION: &str = "#IFCDERIVEDPROFILEDEF(.AREA.,t,\
    #IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,t,#IFCINDEXEDPOLYCURVE(\
    #IFCCARTESIANPOINTLIST2D(((n,n),(n,n),(n,n),(n,n)),$),\
    (IFCLINEINDEX((i,i)),IFCLINEINDEX((i,i)),IFCLINEINDEX((i,i)),IFCLINEINDEX((i,i))),$)),\
    #IFCCARTESIANTRANSFORMATIONOPERATOR2D(#IFCDIRECTION((n,n)),#IFCDIRECTION((n,n)),#IFCCARTESIANPOINT((n,n)),$),t)";

/// The numbers of a [`SECTION`] after the four points: each edge goes from a point to
/// the next, and the operator moves nothing.
const EDGES_AND_OPERATOR: [f64; 14] = [1., 2., 2., 3., 3., 4., 4., 1., /* axes */ 1., 0., 0., 1., /* origin */ 0., 0.];

/// What `solid` has on its line, if it reaches past that line and is of the kind
/// this module draws: the four corners of its section, the frame they are
/// extruded in along Z, and the drawn and the authored length. All in file
/// units, of which one is `scale` metres.
pub(crate) fn on_line(solid: &DecodedEntity, decoder: &mut EntityDecoder, scale: f64) -> Option<(Profile2D, Matrix4<f64>, [f64; 2])> {
    // Each position is on the line, and in its default orientation.
    let position = format!("#IFCAXIS2PLACEMENTLINEAR(#IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(n),o,o,o,{LINE}),$,$)");
    let (form, mut numbers) = (format!("({LINE},({SECTION},{SECTION}),({position},{position}))"), Vec::new());
    read(&solid.attributes, &form, &mut numbers, decoder, 0)?;
    let (line, rest) = numbers.split_at(6);
    let (sections, positions) = rest.split_at(2 * (8 + EDGES_AND_OPERATOR.len()));
    let ((first, second), (one, other)) = (sections.split_at(sections.len() / 2), positions.split_at(1 + line.len()));
    let (corners, others) = first.split_at(8);
    let ([one, its_line @ ..], [other, other_line @ ..]) = (one, other) else { return None };
    let as_expected = first == second && others == EDGES_AND_OPERATOR && its_line == line && other_line == line;

    let (start, last) = (Point3::from_slice(&line[..3]), Point3::from_slice(&line[3..]));
    let (chord, end) = (last - start, (last - start).norm());
    if [one, other].iter().all(|&&station| admit_station(station, end).is_ok()) {
        return None; // on its line
    }
    let [from, to] = [one.min(*other), one.max(*other)].map(|s| s.max(0.0).min(end));
    let mut section = Profile2D::new(corners.as_chunks::<2>().0.iter().copied().map(Point2::from).collect());
    let &[a, b, c, d] = section.outer.as_slice() else { return None };
    let (plan, rounding) = (Vector3::new(chord.x, chord.y, 0.0), rounding_of(line));
    let enough = |length: f64, rounding: f64| length + rounding >= LEAST_METERS / scale;
    let equal = |difference: f64| difference <= LINE_END_RECTANGLE_M / scale + rounding_of(corners);
    // The upright section leans against a sloping line, and the body gets thinner.
    // Beyond 45 degrees the section lies more along the line than across it. The
    // conditions are written so that a NaN is refused too.
    if !(as_expected
        && enough(to - from, rounding)
        && chord.z.abs() <= plan.norm() + rounding
        // A rectangle, whichever corner comes first: opposite sides are equal and so
        // are the diagonals.
        && equal(((a - b) + (c - d)).norm())
        && equal(((a - c).norm() - (b - d).norm()).abs())
        && [a - b, b - c, c - d, d - a].iter().all(|side| enough(side.norm(), rounding_of(corners))))
    {
        return None;
    }
    section.make_outer_ccw();
    // As in `compute_frame`: section X is left of travel, Y is up.
    let (along, up) = (chord / end, Vector3::z());
    let frame = Matrix4::from_columns(&[
        up.cross(&plan.normalize()).to_homogeneous(),
        up.to_homogeneous(),
        along.to_homogeneous(),
        (start + along * from).to_homogeneous(),
    ]);
    Some((section, frame, [to - from, (other - one).abs()]))
}

/// The rest of `form` after `values`, if they are what it begins with. Their numbers go
/// to `numbers`, in the order of the file. Each step uses up a part of the form, so what
/// is read never exceeds it, however much a file lists or refers to itself. The form is
/// eight levels deep, so the shared limit on `depth` refuses nothing that it allows.
fn read<'f>(values: &[AttributeValue], form: &'f str, numbers: &mut Vec<f64>, decoder: &mut EntityDecoder, depth: u32) -> Option<&'f str> {
    if depth > MAX_MAPPED_ITEM_DEPTH {
        return None;
    }
    let mut rest = form;
    for (before, value) in std::iter::once('(').chain(std::iter::repeat(',')).zip(values) {
        rest = rest.strip_prefix(before)?;
        rest = match value {
            EntityRef(id) => {
                let record = decoder.decode_by_id(*id).ok()?;
                read(&record.attributes, rest.strip_prefix('#')?.strip_prefix(record.ifc_type.as_str())?, numbers, decoder, depth + 1)?
            }
            Typed { name, value } => read(std::slice::from_ref(&**value), rest.strip_prefix(&**name)?, numbers, decoder, depth + 1)?,
            List(values) => read(values, rest, numbers, decoder, depth + 1)?,
            Enum(name) => rest.strip_prefix('.')?.strip_prefix(name.as_str())?.strip_prefix('.')?,
            String(_) => rest.strip_prefix('t')?,
            Null => rest.strip_prefix(['$', 'o', 't'])?,
            Integer(0) | Float(0.0) if rest.starts_with('o') => rest.strip_prefix('o')?,
            Integer(number) => {
                numbers.push(*number as f64);
                rest.strip_prefix(['n', 'i'])?
            }
            // An f32 has to hold it, as everywhere.
            Float(number) if (*number as f32).is_finite() => {
                numbers.push(*number);
                rest.strip_prefix('n')?
            }
            _ => return None,
        };
    }
    rest.strip_prefix(')')
}

/// How far f64 can move a difference of the coordinates `read`. Without it the
/// answer at a limit would depend on where the beam starts.
fn rounding_of(read: &[f64]) -> f64 {
    8.0 * f64::EPSILON * read.iter().fold(0.0, |most: f64, v| most.max(v.abs()))
}
