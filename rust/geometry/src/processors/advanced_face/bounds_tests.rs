// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for the outer-bound region helpers in `bounds.rs` (#9945).
//! Split out so `bounds.rs` stays under the module-size ratchet.

use super::*;

fn p(x: f64, y: f64) -> Point2<f64> {
    Point2::new(x, y)
}

#[test]
fn a_tiny_loop_is_still_a_region_and_a_collinear_one_is_not_issue_9945() {
    let square = |x: f64, y: f64, s: f64| vec![Point3::new(x, y, 0.), Point3::new(x + s, y, 0.), Point3::new(x + s, y + s, 0.), Point3::new(x, y + s, 0.)];
    let (big, tiny) = (square(0., 0., 10.), square(20., 0., 5e-7));
    let regions = outer_bound_regions(&[&big, &tiny]).unwrap();
    assert_eq!(regions.len(), 2, "a 0.5 micrometre loop in metres is a region of its own");
    let line = vec![Point3::new(0., 0., 0.), Point3::new(1., 0., 0.), Point3::new(2., 0., 0.)];
    assert_eq!(outer_bound_regions(&[&big, &line]).unwrap().len(), 1, "a collinear loop bounds nothing");
}

#[test]
fn a_rectangle_over_a_v_dip_is_a_region_even_when_its_edge_runs_through_the_slot_vertices_issue_9945() {
    // A 10 x 10 square with a slot cut in from the top (x 3 to 3.2, down to y 2) that ends in a V-dip to (3.1, 1).
    // The rectangle (1,0.5)-(9,2) has every vertex and edge midpoint in the square and only touches the slot's
    // lower vertices (3,2) and (3.2,2) with its top edge, so neither the crossing nor the midpoint test sees
    // the dip. The dip's apex (3.1, 1) lies strictly inside the rectangle, so the rectangle is not inside the square.
    let p3 = |x: f64, y: f64| Point3::new(x, y, 0.);
    let outer = vec![p3(0., 0.), p3(10., 0.), p3(10., 10.), p3(3.2, 10.), p3(3.2, 2.), p3(3.1, 1.), p3(3., 2.), p3(3., 10.), p3(0., 10.)];
    let rectangle = vec![p3(1., 0.5), p3(9., 0.5), p3(9., 2.), p3(1., 2.)];
    let regions = outer_bound_regions(&[&outer, &rectangle]).unwrap();
    assert_eq!(regions.len(), 2, "the rectangle is a region of its own, not the square's opening");
    assert!(regions.iter().all(|region| region.holes.is_empty()));
}

#[test]
fn a_rectangle_around_a_thin_slit_whose_ends_touch_its_edges_is_a_region_issue_9945() {
    // A 10 x 10 square with a thin slit from the top down to (3.1, 2). The rectangle (1,2)-(9,9) has the slit's
    // ends on its own edges (3,9), (3.2,9) on the top and (3.1,2) on the bottom, so no vertex of the square is
    // strictly inside it, yet the whole slit is: it is not inside the square.
    let p3 = |x: f64, y: f64| Point3::new(x, y, 0.);
    let outer = vec![p3(0., 0.), p3(10., 0.), p3(10., 10.), p3(3.2, 10.), p3(3.2, 9.), p3(3.1, 2.), p3(3., 9.), p3(3., 10.), p3(0., 10.)];
    let rectangle = vec![p3(1., 2.), p3(9., 2.), p3(9., 9.), p3(1., 9.)];
    let regions = outer_bound_regions(&[&outer, &rectangle]).unwrap();
    assert_eq!(regions.len(), 2, "the rectangle is a region of its own, not the square's opening");
}

#[test]
fn a_touch_is_no_crossing_whichever_way_the_outer_edge_runs_issue_9945() {
    // The segment (5,0)-(7,3) only touches the line y = 0 at its start.
    assert!(!segments_cross(&p(5., 0.), &p(7., 3.), &p(0., 0.), &p(10., 0.)));
    assert!(!segments_cross(&p(5., 0.), &p(7., 3.), &p(10., 0.), &p(0., 0.)));
    assert!(!segments_cross(&p(7., 3.), &p(5., 0.), &p(10., 0.), &p(0., 0.)));
    // The same segments at 1e-7 scale (a tiny fixture) still cross or touch exactly as before.
    let k = 1e-7;
    assert!(!segments_cross(&p(5. * k, 0.), &p(7. * k, 3. * k), &p(0., 0.), &p(10. * k, 0.)));
    assert!(segments_cross(&p(5. * k, -k), &p(7. * k, 3. * k), &p(0., 0.), &p(10. * k, 0.)));
    assert!(segments_cross(&p(5. * k, -k), &p(7. * k, 3. * k), &p(10. * k, 0.), &p(0., 0.)));
    // A real crossing is one in every direction.
    assert!(segments_cross(&p(5., -1.), &p(7., 3.), &p(0., 0.), &p(10., 0.)));
    assert!(segments_cross(&p(5., -1.), &p(7., 3.), &p(10., 0.), &p(0., 0.)));
}

#[test]
fn a_ring_far_below_unit_size_finds_its_interior_point_14048() {
    // A square 2e-13 across: every span is narrower than the old absolute 1e-12 floor, so the scan fell back
    // to the first vertex, on the boundary, and a hole touching its outer loop there read as outside it.
    let k = 1e-13;
    let square = [p(0., 0.), p(2. * k, 0.), p(2. * k, 2. * k), p(0., 2. * k)];
    let q = interior_point_2d(&square);
    assert!(inside_2d(&q, &square) && edge_distance_2d(&q, &square) > 0.5 * k, "{q:?} is not inside");
    for (x, y) in [(0., 0.), (1., 0.), (1., 1.), (0., 1.)] {
        let flipped: Vec<Point2<f64>> = square.iter().rev().map(|s| p(s.x + x * k, s.y + y * k)).collect();
        let q = interior_point_2d(&flipped);
        assert!(inside_2d(&q, &flipped) && edge_distance_2d(&q, &flipped) > 0.5 * k, "{q:?} is not inside");
    }
}

#[test]
fn a_tiny_hole_touching_its_outer_loop_is_its_opening_on_every_side_14048() {
    // Outer bounds at 1e-13 scale: the hole's first vertex lies on the outer loop's edge, once per side.
    let k = 1e-13;
    let p3 = |x: f64, y: f64| Point3::new(x * k, y * k, 0.);
    let outer = vec![p3(0., 0.), p3(10., 0.), p3(10., 10.), p3(0., 10.)];
    for hole in [
        vec![p3(10., 4.), p3(8., 4.), p3(8., 6.), p3(10., 6.)],
        vec![p3(0., 4.), p3(2., 4.), p3(2., 6.), p3(0., 6.)],
        vec![p3(4., 10.), p3(4., 8.), p3(6., 8.), p3(6., 10.)],
        vec![p3(4., 0.), p3(4., 2.), p3(6., 2.), p3(6., 0.)],
    ] {
        let regions = outer_bound_regions(&[&outer, &hole]).unwrap();
        assert_eq!(regions.len(), 1, "the touching hole is an opening, not a region: {hole:?}");
        assert_eq!(regions[0].holes.len(), 1);
    }
}

#[test]
fn a_bounded_surface_ring_whose_closing_gap_is_nan_is_not_closed_14048() {
    use super::super::bounded::close_ring;
    let ring = |points: &[[f64; 3]]| points.iter().map(|&[x, y, z]| Point3::new(x, y, z)).collect::<Vec<_>>();
    let mut open = ring(&[[f64::NAN, 0., 0.], [1., 0., 0.], [1., 1., 0.], [f64::NAN, 0., 0.]]);
    assert!(close_ring(&mut open).is_err(), "a NaN gap must not pass the closure check");
    let mut closed = ring(&[[0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 0., 0.]]);
    assert!(close_ring(&mut closed).is_ok());
    assert_eq!(closed.len(), 3);
}

#[test]
fn ring_queries_on_an_empty_ring_do_not_panic_14048() {
    assert!(!inside_2d(&p(0., 0.), &[]));
    assert_eq!(edge_distance_2d(&p(0., 0.), &[]), f64::INFINITY);
    assert!(!inside_2d(&p(0., 0.), &[p(1., 1.)]));
}

// #13373. The first edge runs backwards around a translated quarter ellipse.
// The bound reverses the complete loop again, including its straight sides.
const SECTOR: &str = "
#1=IFCCARTESIANPOINT((3.,4.,5.));
#2=IFCCARTESIANPOINT((7.,4.,5.));
#3=IFCCARTESIANPOINT((3.,6.,5.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCELLIPSE(#4,4.,2.);
#6=IFCVERTEXPOINT(#1);
#7=IFCVERTEXPOINT(#2);
#8=IFCVERTEXPOINT(#3);
#9=IFCEDGECURVE(#7,#8,#5,.T.);
#10=IFCEDGE(#7,#6);
#11=IFCEDGE(#6,#8);
#12=IFCORIENTEDEDGE(*,*,#9,.F.);
#13=IFCORIENTEDEDGE(*,*,#10,.T.);
#14=IFCORIENTEDEDGE(*,*,#11,.T.);
#15=IFCEDGELOOP((#12,#13,#14));
#16=IFCFACEOUTERBOUND(#15,.F.);
#17=IFCFACE((#16));";

fn sector_bounds(source: &str) -> Result<Vec<(bool, Vec<Point3<f64>>)>> {
    let mut decoder = EntityDecoder::new(source);
    let face = decoder.decode_by_id(17)?;
    read_bounds(&face, &mut decoder, TessellationQuality::Medium)
}

#[test]
fn reversed_ellipse_sector_keeps_both_axes_and_corner_order_13373() {
    let bounds = sector_bounds(SECTOR).unwrap();
    let [(true, points)] = bounds.as_slice() else { panic!("expected one outer bound") };
    assert!(points.len() > 3);
    assert_eq!(points[0], Point3::new(3., 4., 5.));
    assert_eq!(points[1], Point3::new(7., 4., 5.));
    assert_eq!(points.last(), Some(&Point3::new(3., 6., 5.)));
    for pair in points[1..].windows(2) {
        assert!(pair[0].x > pair[1].x && pair[0].y < pair[1].y);
        let p = pair[1];
        let r2 = ((p.x - 3.) / 4.).powi(2) + ((p.y - 4.) / 2.).powi(2);
        assert!((r2 - 1.).abs() < 1e-12 && p.z == 5.);
    }
}

#[test]
fn broken_loop_members_refuse_the_face_without_skipping_an_edge_13373() {
    for (original, malformed) in [
        ("(#16)", "(#16,$)"),
        ("#16=IFCFACEOUTERBOUND(#15,.F.)", "#16=IFCPOLYLINE((#2,#3))"),
        ("(#12,#13,#14)", "(#12,$,#14)"),
        ("(#12,#13,#14)", "(#12,#2,#14)"),
        ("*,*,#9,.F.", "*,*,#1,.F."),
        ("#7,#8,#5", "#2,#8,#5"),
        ("#7,#8,#5", "#7,#8,#999"),
        ("#5=IFCELLIPSE(#4,4.,2.)", "#5=IFCCOMPOSITECURVE((#2),.F.)"),
    ] {
        take_face_refused();
        assert!(sector_bounds(&SECTOR.replace(original, malformed)).is_err(), "{malformed}");
        assert_eq!(take_face_refused(), [IfcType::IfcFace], "{malformed}");
    }
}

// #13373. An unrelated record can still resolve to a readable loop. Keep
// the existing unclassified-bound behavior even with debug assertions on.
#[test]
fn unexpected_bound_type_with_a_resolvable_loop_honors_orientation_13373() {
    let expected = sector_bounds(&SECTOR.replace("IFCFACEOUTERBOUND", "IFCFACEBOUND")).unwrap();
    let actual = sector_bounds(&SECTOR.replace("IFCFACEOUTERBOUND", "IFCLINE")).unwrap();
    assert_eq!(actual, expected);
    assert_eq!(actual[0].1[0], Point3::new(3., 4., 5.));
}
