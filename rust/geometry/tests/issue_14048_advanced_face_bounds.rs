// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: bounds of curve-bounded planes and degrees of B-spline surfaces,
//! through the public router on small hand-written records.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};

const PROBES: &str = include_str!(
    "../../../tools/ifcopenshell_reference/spec_probes/representation_surfaces.ifc"
);
/// The probe's square curve-bounded plane, product #92.
const PLANE: &str = "#86=IFCCURVEBOUNDEDPLANE(#79,#85,());";

fn product_mesh(source: &str, id: u32) -> Option<Mesh> {
    let mut decoder = EntityDecoder::new(source);
    decoder.seed_unit_scales(1.0, 1.0);
    let entity = decoder.decode_by_id(id).unwrap();
    GeometryRouter::new()
        .process_element(&entity, &mut decoder)
        .ok()
        .filter(|mesh| !mesh.indices.is_empty())
}

fn area(mesh: &Mesh) -> f64 {
    let at = |i: u32| {
        let b = i as usize * 3;
        [mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2]].map(f64::from)
    };
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (at(t[0]), at(t[1]), at(t[2]));
            let (e, f) = ([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
            let n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
            (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt() * 0.5
        })
        .sum()
}

/// The probe with its plane bounded by the polylines `outer` and `hole`.
fn bounded_plane(outer: &[[f64; 2]], hole: &[[f64; 2]]) -> String {
    let mut records = String::from("#86=IFCCURVEBOUNDEDPLANE(#79,#300,(#301));\n");
    let mut next = 310;
    for (id, ring) in [(300, outer), (301, hole)] {
        let mut refs = Vec::new();
        for p in ring.iter().chain(&ring[..1]) {
            records.push_str(&format!("#{next}=IFCCARTESIANPOINT(({:?},{:?}));\n", p[0], p[1]));
            refs.push(format!("#{next}"));
            next += 1;
        }
        records.push_str(&format!("#{id}=IFCPOLYLINE(({}));\n", refs.join(",")));
    }
    PROBES.replace(PLANE, &records)
}

/// A square with a narrow notch cut up from its bottom edge (0.4 < x < 0.6, y < 2.5).
const NOTCHED: [[f64; 2]; 8] = [[0., 0.], [0.4, 0.], [0.4, 2.5], [0.6, 2.5], [0.6, 0.], [3., 0.], [3., 3.], [0., 3.]];

/// Every vertex and edge midpoint of this hole lies in the notched square, but
/// its long edges cross the notch, so part of it is outside the plane's
/// boundary. Only its vertices were checked, and the plane was drawn.
#[test]
fn curve_bounded_plane_refuses_a_hole_spanning_a_notch_of_its_outer_boundary_14048() {
    let across = bounded_plane(&NOTCHED, &[[0.2, 1.], [2.8, 1.], [2.8, 2.], [0.2, 2.]]);
    assert!(product_mesh(&across, 92).is_none(), "a hole crossing the outer boundary is refused");
    // Control: beside the notch the same hole is cut out.
    let beside = bounded_plane(&NOTCHED, &[[1., 1.], [2.8, 1.], [2.8, 2.], [1., 2.]]);
    let mesh = product_mesh(&beside, 92).expect("a hole inside the boundary meshes");
    let expected = 9.0 - 0.2 * 2.5 - 1.8 * 1.0;
    assert!((area(&mesh) - expected).abs() < 1e-5, "area {} expected {expected}", area(&mesh));
}

/// A 10 x 10 square with a slot cut down from the top to `(3, 2)`-`(3.2, 2)`
/// that ends in a V-dip to `(3.1, 1)` (area 98.3), as `bounds_tests.rs` reads
/// it for face regions (#9945).
const V_DIP: [[f64; 2]; 9] = [[0., 0.], [10., 0.], [10., 10.], [3.2, 10.], [3.2, 2.], [3.1, 1.], [3., 2.], [3., 10.], [0., 10.]];
/// A 10 x 10 square with a thin slit down from the top to `(3.1, 2)` (area 99.1).
const SLIT: [[f64; 2]; 9] = [[0., 0.], [10., 0.], [10., 10.], [3.2, 10.], [3.2, 9.], [3.1, 2.], [3., 9.], [3., 10.], [0., 10.]];

/// A hole edge that runs through two outer vertices with the notch between
/// them crosses no outer edge properly, and its vertices and edge midpoints
/// all lie in the outer boundary; part of the outer boundary lies strictly
/// inside the hole instead. Both meshed to more than their outer area
/// (99.2 against 98.3, 106.6 against 99.1).
#[test]
fn curve_bounded_plane_refuses_a_hole_holding_part_of_its_outer_boundary_14048() {
    let dip = bounded_plane(&V_DIP, &[[1., 0.5], [9., 0.5], [9., 2.], [1., 2.]]);
    assert!(product_mesh(&dip, 92).is_none(), "the V-dip's apex lies inside the hole");
    let slit = bounded_plane(&SLIT, &[[1., 2.], [9., 2.], [9., 9.], [1., 9.]]);
    assert!(product_mesh(&slit, 92).is_none(), "the slit lies inside the hole");
    // Controls: holes clear of the slot are cut out, to the outer area less the hole's.
    for (outer, outer_area) in [(&V_DIP, 98.3), (&SLIT, 99.1)] {
        let source = bounded_plane(outer, &[[5., 3.], [9., 3.], [9., 8.], [5., 8.]]);
        let mesh = product_mesh(&source, 92).expect("a hole clear of the slot meshes");
        let expected = outer_area - 20.0;
        assert!((area(&mesh) - expected).abs() < 1e-4, "area {} expected {expected}", area(&mesh));
    }
}

/// A 10 x 10 square with a slot 0.2 wide cut up from its bottom edge to y = 9, its walls carrying extra vertices at
/// `(3, 3.5)` and `(3.2, 3)` (area 98.2).
const SLOT: [[f64; 2]; 10] =
    [[0., 0.], [3., 0.], [3., 3.5], [3., 9.], [3.2, 9.], [3.2, 3.], [3.2, 0.], [10., 0.], [10., 10.], [0., 10.]];
/// A 1 to 9 by 3 to 3.5 rectangle across the slot, with extra vertices where its long edges meet the slot's walls.
const ACROSS_SLOT: [[f64; 2]; 6] = [[1., 3.], [3., 3.], [9., 3.], [9., 3.5], [3.2, 3.5], [1., 3.5]];

/// A hole across a slot whose edges meet the slot's walls only at vertices of one ring or the other: every vertex
/// and edge midpoint of either ring lies in or on the other, and no two edges cross properly, so the plane was drawn
/// (area 140.1 against the outer's 98.2). Without the hole's extra vertices it was refused, so the verdict hung on
/// how the edges were subdivided. Each stretch of an edge between the places it meets the other boundary is now
/// tested, at the origin and at LV95 map coordinates.
#[test]
fn curve_bounded_plane_refuses_a_hole_across_a_slot_however_its_edges_are_split_14048() {
    for (x, y, at_origin) in [(0.0, 0.0, true), (2_600_000.0, 1_200_000.0, false)] {
        let shift = |ring: &[[f64; 2]]| ring.iter().map(|p| [p[0] + x, p[1] + y]).collect::<Vec<_>>();
        let across = bounded_plane(&shift(&SLOT), &shift(&ACROSS_SLOT));
        assert!(product_mesh(&across, 92).is_none(), "at ({x}, {y}) a hole across the slot is refused");
        let plain = bounded_plane(&shift(&SLOT), &shift(&[[1., 3.], [9., 3.], [9., 3.5], [1., 3.5]]));
        assert!(product_mesh(&plain, 92).is_none(), "at ({x}, {y}) the same hole without extra vertices is refused");
        // Control: beside the slot, with an extra vertex on an edge, the hole is cut out.
        let beside = bounded_plane(&shift(&SLOT), &shift(&[[4., 3.], [6., 3.], [9., 3.], [9., 3.5], [4., 3.5]]));
        let mesh = product_mesh(&beside, 92).expect("a hole beside the slot meshes");
        // f32 output at map coordinates is too coarse for the area.
        if at_origin {
            let expected = 98.2 - 2.5;
            assert!((area(&mesh) - expected).abs() < 1e-4, "area {} expected {expected}", area(&mesh));
        }
    }
}

/// The probe's plane bounded by a composite curve whose middle arc has an
/// overflowing radius: the arc's samples have a NaN height, while the curve
/// still closes on finite points. The off-plane check let NaN through.
#[test]
fn curve_bounded_plane_refuses_a_boundary_with_a_nan_height_14048() {
    let records = |radius: &str| {
        format!(
            "#86=IFCCURVEBOUNDEDPLANE(#79,#400,());\n\
             #401=IFCCARTESIANPOINT((0.,0.,0.));#402=IFCCARTESIANPOINT((1.,0.,0.));#403=IFCCARTESIANPOINT((0.,1.,0.));\n\
             #404=IFCPOLYLINE((#401,#402));#405=IFCPOLYLINE((#403,#401));\n\
             #406=IFCAXIS2PLACEMENT3D(#401,$,$);#407=IFCCIRCLE(#406,{radius});\n\
             #408=IFCTRIMMEDCURVE(#407,(#402),(#403),.T.,.CARTESIAN.);\n\
             #409=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#404);#410=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#408);\n\
             #411=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#405);#400=IFCCOMPOSITECURVE((#409,#410,#411),.F.);\n"
        )
    };
    assert!(product_mesh(&PROBES.replace(PLANE, &records("1.")), 92).is_some(), "control: the quarter disc meshes");
    assert!(product_mesh(&PROBES.replace(PLANE, &records("1.E400")), 92).is_none(), "a NaN height is off the plane");
}

fn wrap(data: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// Item #1 through the public router; `None` for a refusal or an empty mesh.
fn item_mesh(data: &str) -> Option<Mesh> {
    let content = wrap(data);
    let index = build_entity_index(&content);
    let mut decoder = EntityDecoder::with_index(&content, index);
    let entity = decoder.decode_by_id(1).expect("decode");
    GeometryRouter::new()
        .process_representation_item(&entity, &mut decoder)
        .ok()
        .filter(|mesh| !mesh.positions.is_empty())
}

/// A bilinear 2x2 B-spline patch whose degrees are written `u` and `v`.
fn patch(u: &str, v: &str) -> String {
    format!(
        "#1=IFCBSPLINESURFACEWITHKNOTS({u},{v},((#2,#3),(#4,#5)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);\n\
         #2=IFCCARTESIANPOINT((0.,0.,0.));\n#3=IFCCARTESIANPOINT((0.,1.,0.));\n#4=IFCCARTESIANPOINT((1.,0.,0.));\n\
         #5=IFCCARTESIANPOINT((1.,1.,0.));\n"
    )
}

/// A degree is a non-negative integer. A missing one was read as 3 (U) or 1
/// (V), a negative one as 0 and a fractional one truncated, drawing a
/// surface the file does not describe.
#[test]
fn bspline_surface_degree_that_is_not_a_non_negative_integer_is_refused_14048() {
    assert!(item_mesh(&patch("1", "1")).is_some(), "control: integer degrees mesh");
    assert!(item_mesh(&patch("1.", "1.")).is_some(), "control: integral reals mesh");
    for (u, v) in [("$", "1"), ("1", "$"), ("-1", "1"), ("1", "-1"), ("1.5", "1"), ("1", "1.5")] {
        assert!(item_mesh(&patch(u, v)).is_none(), "degrees ({u}, {v}) must be refused");
    }
}
