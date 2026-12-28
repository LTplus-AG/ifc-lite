// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A long thin extrusion is a closed solid, whatever unit its file uses.
//!
//! Profiles longer than 10000 times their width used to lose both end caps,
//! unless a side was under 0.001 FILE units. A 0.4 mm foil was therefore open
//! in millimetres and closed in metres.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::mesh::{bbox, open_edges, signed_volume, Key};
use ifc_lite_testkit::step_file;

/// Millimetres, metres and feet: the length unit's record and its size in
/// metres.
const UNITS: [(&str, f64); 3] = [
    ("#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);", 0.001),
    ("#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);", 1.0),
    (
        "#1=IFCCONVERSIONBASEDUNIT(#30,.LENGTHUNIT.,'FOOT',#31);\n\
         #30=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
         #31=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#32);\n\
         #32=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        0.3048,
    ),
];

/// A wall whose body is `ring` (metres) extruded upwards by `depth` metres.
fn extruded(ring: &[[f64; 2]], depth: f64, (unit_record, metres): (&str, f64)) -> Mesh {
    let points: Vec<String> = (0..=ring.len())
        .map(|i| ring[i % ring.len()])
        .map(|[x, y]| format!("({:?},{:?})", x / metres, y / metres))
        .collect();
    let content = step_file(
        "IFC4",
        &[
            unit_record.to_string(),
            "#2=IFCUNITASSIGNMENT((#1));".into(),
            "#3=IFCCARTESIANPOINT((0.,0.,0.));\n#4=IFCAXIS2PLACEMENT3D(#3,$,$);".into(),
            "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-9,#4,$);".into(),
            "#6=IFCPROJECT('0000000000000000000006',$,'foil',$,$,$,$,(#5),#2);".into(),
            format!("#7=IFCCARTESIANPOINTLIST2D(({}));", points.join(",")),
            "#8=IFCINDEXEDPOLYCURVE(#7,$,.F.);".into(),
            "#9=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#8);".into(),
            "#10=IFCDIRECTION((0.,0.,1.));".into(),
            format!("#11=IFCEXTRUDEDAREASOLID(#9,#4,#10,{:?});", depth / metres),
            "#12=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#11));".into(),
            "#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));\n#14=IFCLOCALPLACEMENT($,#4);".into(),
            "#15=IFCWALL('0000000000000000000015',$,'foil',$,$,#14,#13,$,$);".into(),
        ],
    );
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let router = GeometryRouter::with_units(&content, &mut decoder);
    let wall = decoder.decode_by_id(15).expect("decode the wall");
    router.process_element(&wall, &mut decoder).expect("mesh the wall")
}

fn assert_same_closed_solid(name: &str, ring: &[[f64; 2]], depth: f64, exact_m3: f64) {
    let mut first: Option<Mesh> = None;
    for unit in UNITS {
        let mesh = extruded(ring, depth, unit);
        let what = format!("{name}, unit of {} m", unit.1);
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!((volume / exact_m3 - 1.0).abs() < 1e-4, "{what}: {volume} m3, exact {exact_m3}");
        assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Grid(1e-5)), 0, "{what}: open edges");
        let (lo, hi) = bbox(&mesh.positions);
        assert!((f64::from(hi[2] - lo[2]) - depth).abs() < 1e-6, "{what}: height {}", hi[2] - lo[2]);

        let Some(first) = &first else {
            first = Some(mesh);
            continue;
        };
        assert_eq!(mesh.indices, first.indices, "{what}: other triangles than in millimetres");
        assert_eq!(mesh.positions.len(), first.positions.len(), "{what}");
        for (a, b) in mesh.positions.iter().zip(&first.positions) {
            assert!((a - b).abs() < 2e-6, "{what}: {a} m, in millimetres {b} m");
        }
    }
}

/// 5 m long and 0.4 mm thick: 12500 to 1.
#[test]
fn a_foil_is_closed_in_every_unit() {
    let ring = [[0.0, 0.0], [5.0, 0.0], [5.0, 0.0004], [0.0, 0.0004]];
    assert_same_closed_solid("foil", &ring, 3.0, 5.0 * 0.0004 * 3.0);
}

/// 30 m long and 2 mm thick: 15000 to 1, both sides above 0.001 in every unit.
#[test]
fn a_long_sheet_is_closed_in_every_unit() {
    let ring = [[0.0, 0.0], [30.0, 0.0], [30.0, 0.002], [0.0, 0.002]];
    assert_same_closed_solid("sheet", &ring, 1.0, 30.0 * 0.002);
}

/// The same foil with a 0.4 mm lip at its end, so the cap is no rectangle.
#[test]
fn a_folded_foil_is_closed_in_every_unit() {
    let t = 0.0004;
    let ring = [[0.0, 0.0], [12.0, 0.0], [12.0, 2.0 * t], [12.0 - t, 2.0 * t], [12.0 - t, t], [0.0, t]];
    assert_same_closed_solid("folded foil", &ring, 3.0, (12.0 * t + t * t) * 3.0);
}

/// The proportions of an ordinary wall, as a control.
#[test]
fn an_ordinary_wall_is_the_same_in_every_unit() {
    let ring = [[0.0, 0.0], [5.0, 0.0], [5.0, 0.2], [0.0, 0.2]];
    assert_same_closed_solid("wall", &ring, 3.0, 3.0);
}
