// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14982: how far a face on a cylinder or a surface of revolution goes round
//! the axis, read from its loops, through the public router.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh, TessellationQuality};
use std::fmt::Write;

/// Radius, angle in degrees, height.
type Corner = (f64, f64, f64);

/// What leads from a corner to the next one.
#[derive(Clone, Copy)]
enum Edge<'a> {
    /// An edge without a curve: a straight line.
    Line,
    /// A circle round the axis, counter-clockwise or not.
    Arc(bool),
    /// An edge on an offset curve, which the edge sampler does not support.
    Unread,
    /// A polyline through these corners.
    Through(&'a [Corner]),
}

/// The round side of a cylinder of radius 1 and height 1.
const CYLINDER: &str = "#30=IFCCYLINDRICALSURFACE(#7,1.);";
/// The same surface as a surface of revolution.
const REVOLVED: &str = "#30=IFCSURFACEOFREVOLUTION(#31,$,#34);#31=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#32);\n\
    #32=IFCPOLYLINE((#33,#35));#33=IFCCARTESIANPOINT((1.,0.,0.));#35=IFCCARTESIANPOINT((1.,0.,1.));\n\
    #34=IFCAXIS1PLACEMENT(#4,#5);";
/// A cone of radius 1000 and height 1000 with its tip on the axis.
const CONE: &str = "#30=IFCSURFACEOFREVOLUTION(#31,$,#34);#31=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#32);\n\
    #32=IFCPOLYLINE((#33,#35));#33=IFCCARTESIANPOINT((1000.,0.,0.));#35=IFCCARTESIANPOINT((0.,0.,1000.));\n\
    #34=IFCAXIS1PLACEMENT(#4,#5);";

fn add(source: &mut String, id: &mut u32, record: String) -> u32 {
    *id += 1;
    writeln!(source, "#{id}={record};").unwrap();
    *id
}

fn point(source: &mut String, id: &mut u32, (r, degrees, z): Corner) -> u32 {
    let (sin, cos) = degrees.to_radians().sin_cos();
    add(source, id, format!("IFCCARTESIANPOINT(({:.15},{:.15},{z:.15}))", r * cos, r * sin))
}

/// A member whose body is one face on `surface` (#30) with these loops.
fn one_face(surface: &str, loops: &[Vec<(Corner, Edge)>]) -> String {
    let mut s = format!(
        "#4=IFCCARTESIANPOINT((0.,0.,0.));#5=IFCDIRECTION((0.,0.,1.));#6=IFCDIRECTION((1.,0.,0.));\n\
         #7=IFCAXIS2PLACEMENT3D(#4,#5,#6);#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);\n{surface}\n"
    );
    let mut id = 100;
    let mut bounds = Vec::new();
    for corners in loops {
        let vertices: Vec<u32> = corners
            .iter()
            .map(|&(corner, _)| {
                let at = point(&mut s, &mut id, corner);
                add(&mut s, &mut id, format!("IFCVERTEXPOINT(#{at})"))
            })
            .collect();
        let mut edges = Vec::new();
        for (i, &((r, _, z), edge)) in corners.iter().enumerate() {
            let (curve, same) = match edge {
                Edge::Line => ("$".to_string(), true),
                Edge::Arc(ccw) => {
                    let centre = point(&mut s, &mut id, (0.0, 0.0, z));
                    let frame = add(&mut s, &mut id, format!("IFCAXIS2PLACEMENT3D(#{centre},#5,#6)"));
                    (format!("#{}", add(&mut s, &mut id, format!("IFCCIRCLE(#{frame},{r:?})"))), ccw)
                }
                Edge::Unread => (format!("#{}", add(&mut s, &mut id, "IFCOFFSETCURVE3D(#4,0.1,.F.,#5)".into())), true),
                Edge::Through(corners) => {
                    let points: Vec<String> = corners.iter().map(|&c| format!("#{}", point(&mut s, &mut id, c))).collect();
                    (format!("#{}", add(&mut s, &mut id, format!("IFCPOLYLINE(({}))", points.join(",")))), true)
                }
            };
            let (from, to) = (vertices[i], vertices[(i + 1) % vertices.len()]);
            let same = if same { ".T." } else { ".F." };
            let edge = add(&mut s, &mut id, format!("IFCEDGECURVE(#{from},#{to},{curve},{same})"));
            edges.push(format!("#{}", add(&mut s, &mut id, format!("IFCORIENTEDEDGE(*,*,#{edge},.T.)"))));
        }
        let edges = add(&mut s, &mut id, format!("IFCEDGELOOP(({}))", edges.join(",")));
        let kind = if bounds.is_empty() { "IFCFACEOUTERBOUND" } else { "IFCFACEBOUND" };
        bounds.push(format!("#{}", add(&mut s, &mut id, format!("{kind}(#{edges},.T.)"))));
    }
    writeln!(
        s,
        "#20=IFCADVANCEDFACE(({}),#30,.T.);#21=IFCCLOSEDSHELL((#20));#22=IFCADVANCEDBREP(#21);\n\
         #23=IFCSHAPEREPRESENTATION(#8,'Body','AdvancedBrep',(#22));#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
         #25=IFCLOCALPLACEMENT($,#7);#26=IFCMEMBER('0000000000000000000002',$,'face',$,$,#25,#24,$,$);",
        bounds.join(",")
    )
    .unwrap();
    s
}

fn mesh(surface: &str, loops: &[Vec<(Corner, Edge)>], quality: TessellationQuality) -> Mesh {
    let source = one_face(surface, loops);
    let mut decoder = EntityDecoder::new(&source);
    decoder.seed_unit_scales(1.0, 1.0);
    let member = decoder.decode_by_id(26).unwrap();
    let mut router = GeometryRouter::new();
    router.set_tessellation_quality(quality);
    router.process_element(&member, &mut decoder).expect("the face is drawn")
}

/// The ranges of whole degrees round the axis the drawn face covers, as
/// `(first, one past the last)`.
fn drawn(surface: &str, loops: &[Vec<(Corner, Edge)>], quality: TessellationQuality) -> Vec<(usize, usize)> {
    let mesh = mesh(surface, loops, quality);
    let mut covered = [false; 360];
    for t in mesh.indices.chunks_exact(3) {
        let at = |i: u32| {
            let p = &mesh.positions[i as usize * 3..];
            (p[0].hypot(p[1]) > 1e-3).then(|| f64::from(p[1]).atan2(f64::from(p[0])).to_degrees())
        };
        // Turns from the first corner off the axis, each the short way.
        let angles: Vec<f64> = t.iter().filter_map(|&i| at(i)).collect();
        let turns = angles.iter().map(|a| (a - angles[0] + 540.0).rem_euclid(360.0) - 180.0);
        let (low, high) = turns.fold((0.0, 0.0), |(low, high): (f64, f64), d| (low.min(d), high.max(d)));
        for (degree, covered) in covered.iter_mut().enumerate() {
            let on = (degree as f64 + 0.5 - angles[0] - low).rem_euclid(360.0);
            *covered |= on < high - low;
        }
    }
    let mut ranges = Vec::new();
    for (degree, _) in covered.iter().enumerate().filter(|(_, &c)| c) {
        match ranges.last_mut() {
            Some((_, end)) if *end == degree => *end += 1,
            _ => ranges.push((degree, degree + 1)),
        }
    }
    ranges
}

const QUALITIES: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

/// Round at the bottom from `from` to `to` degrees, up, back at the top, down.
fn band(from: f64, to: f64, ccw: bool) -> Vec<(Corner, Edge<'static>)> {
    vec![
        ((1.0, from, 0.0), Edge::Arc(ccw)),
        ((1.0, to, 0.0), Edge::Line),
        ((1.0, to, 1.0), Edge::Arc(!ccw)),
        ((1.0, from, 1.0), Edge::Line),
    ]
}

/// The side of a cylinder as one face that meets itself at a seam, or as one
/// between two circles without a seam, seen from either side: it was drawn
/// without one step of its boundary.
#[test]
fn a_face_once_round_the_axis_is_drawn_whole_14982() {
    let seam = [vec![band(0.0, 0.0, true)], vec![band(0.0, 0.0, false)], vec![band(100.0, 100.0, true)]];
    let two_arcs = |z: f64| ring(z, &[0.0, 180.0], true);
    let rings = [vec![ring(0.0, &[0.0], true), ring(1.0, &[0.0], false)], vec![two_arcs(0.0), two_arcs(1.0)]];
    for surface in [CYLINDER, REVOLVED] {
        for quality in QUALITIES {
            for (i, loops) in seam.iter().chain(&rings).enumerate() {
                assert_eq!(drawn(surface, loops, quality), [(0, 360)], "loops {i} at {quality:?} on {surface}");
            }
        }
    }
}

/// A circle of arcs that begin at these angles, at this height.
fn ring(z: f64, starts: &[f64], ccw: bool) -> Vec<(Corner, Edge<'static>)> {
    let mut ring: Vec<_> = starts.iter().map(|&a| ((1.0, a, z), Edge::Arc(ccw))).collect();
    if !ccw {
        ring.reverse();
    }
    ring
}

/// Circles of arcs so short that the lowest quality gives them no point
/// between their ends: the arc still says which way round it goes.
#[test]
fn a_circle_of_short_arcs_is_drawn_whole_14982() {
    for surface in [CYLINDER, REVOLVED] {
        for quality in QUALITIES {
            for arcs in [6, 8, 12, 36] {
                let starts: Vec<f64> = (0..arcs).map(|i| f64::from(i) * 360.0 / f64::from(arcs)).collect();
                for upper_ccw in [true, false] {
                    let loops = [ring(0.0, &starts, true), ring(1.0, &starts, upper_ccw)];
                    assert_eq!(drawn(surface, &loops, quality), [(0, 360)], "{arcs} arcs at {quality:?} on {surface}");
                }
            }
        }
    }
}

/// The same full turn with another edge named first in its loops has its
/// corners in the same places, one of them where the surface's own angle is 0.
#[test]
fn a_full_turn_does_not_depend_on_the_first_edge_14982() {
    for surface in [CYLINDER, REVOLVED] {
        for quality in QUALITIES {
            let draw = |starts: &[f64]| mesh(surface, &[ring(0.0, starts, true), ring(1.0, starts, false)], quality);
            let (one, other) = (draw(&[0.0, 75.0]), draw(&[75.0, 0.0]));
            assert_eq!((&one.positions, &one.indices), (&other.positions, &other.indices), "{quality:?} on {surface}");
            let reach = one.positions.chunks_exact(3).fold(0.0, |far: f32, p| far.max(p[0]));
            assert_eq!(reach, 1.0, "{quality:?} on {surface}");
        }
    }
}

/// A partial face is the same to the last bit whichever edge its loop names
/// first. Its span came from the steps added up from there: one strip more
/// where the sum was a rounding over a whole number of strips.
#[test]
fn a_partial_face_does_not_depend_on_the_first_edge_14982() {
    let angles = [0.0, 22.5, 45.0, 90.0, 135.0, 180.0, 225.0, 262.5, 300.0, 330.0];
    // The same face turned round the axis, so that it also goes across 0.
    for turned in [0.0, 100.0, 200.0] {
        let edges = |z: f64, ccw: bool| {
            let mut edges: Vec<_> = angles.iter().map(|a| ((1.0, a + turned, z), Edge::Arc(ccw))).collect();
            if !ccw {
                edges.reverse();
            }
            edges[angles.len() - 1].1 = Edge::Line;
            edges
        };
        let corners = [edges(0.0, true), edges(1.0, false)].concat();
        for surface in [CYLINDER, REVOLVED] {
            for quality in QUALITIES {
                let first = mesh(surface, std::slice::from_ref(&corners), quality);
                for k in 1..corners.len() {
                    let mut ring = corners.clone();
                    ring.rotate_left(k);
                    let other = mesh(surface, &[ring], quality);
                    let bits = |m: &Mesh| m.positions.iter().map(|c| c.to_bits()).collect::<Vec<_>>();
                    let same = bits(&first) == bits(&other) && first.indices == other.indices;
                    assert!(same, "edge {k} first, {quality:?}, turned {turned}: {} triangles, not {}, on {surface}",
                        other.triangle_count(), first.triangle_count());
                }
            }
        }
    }
}

/// Part of a circle from `from` over `span` degrees in arcs of 45 and the rest.
fn arcs(z: f64, from: f64, span: f64) -> Vec<(Corner, Edge<'static>)> {
    let steps = (span / 45.0).ceil() as usize;
    let angles = (0..steps).map(|k| from + 45.0 * k as f64).chain([from + span]);
    angles.map(|a| ((1.0, a, z), Edge::Arc(true))).collect()
}

/// The same arcs, closed by an edge known only by its ends.
fn open_ring(z: f64, from: f64, span: f64) -> Vec<(Corner, Edge<'static>)> {
    let mut ring = arcs(z, from, span);
    ring[span.div_euclid(45.0) as usize + 1].1 = Edge::Unread;
    ring
}

/// Between two heights: the arcs, up, back and down.
fn slot((low, high): (f64, f64), from: f64, span: f64, top_from: f64) -> Vec<(Corner, Edge<'static>)> {
    let (mut bottom, mut top) = (arcs(low, from, span), arcs(high, top_from, span));
    top.reverse();
    for side in [&mut bottom, &mut top] {
        side.last_mut().unwrap().1 = Edge::Line;
    }
    for corner in &mut top {
        if matches!(corner.1, Edge::Arc(_)) {
            corner.1 = Edge::Arc(false);
        }
    }
    [bottom, top].concat()
}

/// Several loops go round almost as far as each other, from other angles: the
/// face is the same to the last bit in whatever order the file names them, and
/// whichever edge each of them begins with.
#[test]
fn a_face_does_not_depend_on_the_order_of_its_bounds_14982() {
    // 0.75 and 1.5 of the angle that counts as none, longer than the first.
    let nearly = [open_ring(0.0, 0.0, 330.0), open_ring(1.0, 90.0, 330.000042972), slot((0.4, 0.6), 180.0, 330.000085944, 180.0)];
    // As long as each other; one begins at 0, with points on both sides of it.
    let equal = [slot((0.0, 0.3), 0.0, 330.0, 360.0), slot((0.4, 0.6), 90.0, 330.0, 90.0), open_ring(1.0, 180.0, 330.0)];
    for bounds in [nearly, equal] {
        for surface in [CYLINDER, REVOLVED] {
            for quality in [TessellationQuality::Lowest, TessellationQuality::Medium] {
                let bits = |order: [usize; 3], first: usize| {
                    let loops = order.map(|i| {
                        let mut ring = bounds[i].clone();
                        let n = ring.len();
                        ring.rotate_left(first % n);
                        ring
                    });
                    let mesh = mesh(surface, &loops, quality);
                    (mesh.positions.iter().map(|c| c.to_bits()).collect::<Vec<_>>(), mesh.indices)
                };
                let one = bits([0, 1, 2], 0);
                for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
                    for first in 0..18 {
                        assert!(bits(order, first) == one, "bounds {order:?} from edge {first}, {quality:?}, on {surface}");
                    }
                }
            }
        }
    }
}

/// An opening as wide as the steps of the boundary beside it, seven of 45
/// degrees at the lowest quality, is not told from them by its width.
#[test]
fn an_opening_as_wide_as_a_step_stays_where_it_is_14982() {
    for surface in [CYLINDER, REVOLVED] {
        for first in (0..360).step_by(15) {
            let (from, to) = (f64::from(first), f64::from(first + 315));
            for face in [band(from, to, true), band(to, from, false)] {
                let got = drawn(surface, &[face], TessellationQuality::Lowest);
                let covered: usize = got.iter().map(|(from, to)| to - from).sum();
                let opening = (first as usize + 337) % 360;
                let open = got.iter().all(|&(from, to)| opening < from || to <= opening);
                assert!(open && (313..=317).contains(&covered), "from {first} degrees: {got:?} on {surface}");
            }
        }
    }
}

/// A part of the turn that is left open is narrower than one step of the
/// boundary: the step was left out in its place, and the opening drawn.
#[test]
fn a_narrow_opening_stays_where_it_is_14982() {
    for surface in [CYLINDER, REVOLVED] {
        assert_eq!(drawn(surface, &[band(0.0, 350.0, true)], TessellationQuality::Medium), [(0, 350)], "{surface}");
        assert_eq!(drawn(surface, &[band(350.0, 0.0, false)], TessellationQuality::Medium), [(0, 350)], "{surface}");
    }
}

/// Where the loop does not tell which way round it goes, the largest gap
/// still decides: beside an edge known by its ends only, and at the axis.
#[test]
fn a_partial_face_keeps_its_opening_14982() {
    for surface in [CYLINDER, REVOLVED] {
        for quality in QUALITIES {
            for (from, to) in [(0.0, 270.0), (0.0, 90.0), (0.0, 180.0)] {
                let mut partial = band(from, to, true);
                assert_eq!(drawn(surface, &[partial.clone()], quality), [(0, to as usize)], "{quality:?}, {surface}");
                // From the end of the arc back to its start the short way is
                // through the opening.
                for unknown in [Edge::Line, Edge::Unread] {
                    partial[2].1 = unknown;
                    let got = drawn(surface, &[partial.clone()], quality);
                    assert_eq!(got, [(0, to as usize)], "one edge by its ends, {quality:?}, {surface}");
                }
            }
        }
    }
    // Three quarters of a cone, up to its tip and down again.
    let (first, last) = ((1000.0, 0.0, 0.0), (1000.0, 270.0, 0.0));
    let cone = |tip: Corner| {
        let up = [last, (500.0, 270.0, 500.0), (1.0, 270.0, 999.0), tip];
        let down = [tip, (1.0, 0.0, 999.0), (500.0, 0.0, 500.0), first];
        let corners = [(first, Edge::Arc(true)), (last, Edge::Through(&up)), (tip, Edge::Through(&down))];
        drawn(CONE, &[corners.to_vec()], TessellationQuality::Medium)
    };
    assert_eq!(cone((0.0, 0.0, 1000.0)), [(0, 270)]);
    // A tip beside the axis by a rounding has an angle of its own, here one
    // in the opening: no worse than before, not a full turn.
    assert_eq!(cone((1e-7, 300.0, 1000.0)), [(0, 300)]);
}
