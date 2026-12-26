// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pockets made of two overlapping boxes keep their depth however many of them
//! a slab has (#15126).
//!
//! The faces of a slab with many openings are split before it is cut, and the
//! cut merges them again. A right cut was refused because it had fewer than a
//! quarter of the split triangles. The two boxes were then cut one after
//! another, which left the floor of the second 1 mm too high. A slanted
//! pocket was left to the fallback that cuts bounding boxes (#635).

#[path = "common/host_volume.rs"]
mod host_volume;

use host_volume::volume;
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::{open_edges, Key};

const SLAB: u32 = 22;
/// Distance between two pairs, and what the slab adds around them.
const PITCH: f64 = 700.0;
const RIM: f64 = 400.0;
const THICKNESS: f64 = 400.0;
const DEPTH: f64 = 300.0;
/// The side of the corner that a slab with a notch lacks.
const NOTCH: f64 = 150.0;
/// The boxes of a pair: centre along X, size along X and Y. They overlap by 100 mm.
const PAIR: [[f64; 3]; 2] = [[-100.0, 300.0, 500.0], [100.0, 300.0, 400.0]];

/// A level slab with `places` by `places` pairs, open at the top. Millimetres.
fn slab_with_pairs(places: usize, notched: bool) -> String {
    let mut solids = String::new();
    for (k, [x, length, width]) in PAIR.into_iter().enumerate() {
        let id = 30 + 5 * k;
        solids += &format!(
            "#{id}=IFCCARTESIANPOINT(({x:?},0.,{:?}));
#{}=IFCAXIS2PLACEMENT3D(#{id},$,$);
#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{length:?},{width:?});
#{}=IFCEXTRUDEDAREASOLID(#{},#{},#2,{DEPTH:?});
",
            -DEPTH, id + 1, id + 2, id + 3, id + 2, id + 1,
        );
    }
    let at = |k: usize| (k as f64 - (places as f64 - 1.0) / 2.0) * PITCH;
    let spots: Vec<_> = (0..places * places).map(|place| [at(place % places), at(place / places)]).collect();
    slab(places as f64 * PITCH + RIM, notched, &(solids + "#40=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#33,#38));\n"), &spots)
}

/// A square slab with an opening of the shape #40 in `opening` at each of `spots`.
fn slab(side: f64, notched: bool, opening: &str, spots: &[[f64; 2]]) -> String {
    let half = side / 2.0;
    let inner = half - NOTCH;
    let outline = if notched {
        vec![[-half, -half], [half, -half], [half, inner], [inner, inner], [inner, half], [-half, half]]
    } else {
        vec![[-half, -half], [half, -half], [half, half], [-half, half]]
    };
    let mut points: Vec<String> = outline.iter().map(|[x, y]| format!("({x:?},{y:?})")).collect();
    points.push(points[0].clone());
    let mut data = format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.01,#4,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#5),#7);
#10=IFCLOCALPLACEMENT($,#4);
#17=IFCINDEXEDPOLYCURVE(#16,$,.F.);
#16=IFCCARTESIANPOINTLIST2D(({}));
#18=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#17);
#19=IFCCARTESIANPOINT((0.,0.,{:?}));
#{SLAB}=IFCSLAB('0000000000000000000002',$,'Slab',$,$,#10,#26,$,.FLOOR.);
#23=IFCAXIS2PLACEMENT3D(#19,$,$);
#24=IFCEXTRUDEDAREASOLID(#18,#23,#2,{THICKNESS:?});
#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));
",
        points.join(","),
        -THICKNESS,
    );
    data += opening;
    data += "#41=IFCPRODUCTDEFINITIONSHAPE($,$,(#40));\n";
    for (place, [x, y]) in spots.iter().enumerate() {
        let id = 100 + 5 * place;
        data += &format!(
            "#{id}=IFCCARTESIANPOINT(({x:?},{y:?},0.));
#{}=IFCAXIS2PLACEMENT3D(#{id},$,$);
#{}=IFCLOCALPLACEMENT(#10,#{});
#{}=IFCOPENINGELEMENT('{:022}',$,$,$,$,#{},#41,$,$);
#{}=IFCRELVOIDSELEMENT('{:022}',$,$,$,#{SLAB},#{});
",
            id + 1, id + 2, id + 1, id + 3, id + 3, id + 2, id + 4, id + 4, id + 3,
        );
    }
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// The slab less all pairs, in cubic metres. The boxes of one overlap by
/// 100 x 400 mm.
fn expected(places: usize, notched: bool) -> f64 {
    let side = places as f64 * PITCH + RIM;
    let pair = PAIR.iter().map(|[_, length, width]| length * width).sum::<f64>() - 100.0 * 400.0;
    let notch = if notched { NOTCH * NOTCH } else { 0.0 };
    ((side * side - notch) * THICKNESS - (places * places) as f64 * pair * DEPTH) * 1.0e-9
}

fn assert_slab(what: &str, ifc: &str, want: f64, side: f64) {
    let result = process(ifc.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let got = volume(&result, SLAB);
    // Rounding moves a face by up to half a step of the kernel's 1/65536 m grid.
    // A floor 1 mm too high under one box of each pair is at least four times this.
    let rounding = 2.0 * side.powi(2) * 1.0e-6 * 0.5 / 65_536.0;
    assert!((got - want).abs() < rounding, "{what}: {got:.5} m3, expected {want:.5} within {rounding:.5}");
    assert_eq!(result.stats.total_csg_failures, 0, "{what}: failures on record");
    for mesh in result.meshes.iter().filter(|mesh| mesh.express_id == SLAB) {
        assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Bits), 0, "{what}: open edges");
    }
}

fn assert_pairs(places: usize, notched: bool) {
    let what = format!("{places} x {places} pairs, notch {notched}");
    assert_slab(&what, &slab_with_pairs(places, notched), expected(places, notched), places as f64 * PITCH + RIM);
}

#[test]
fn nine_by_nine_pairs_of_pockets_keep_their_depth_15126() {
    assert_pairs(9, false);
}

#[test]
fn seven_by_seven_pairs_of_pockets_in_a_slab_with_a_notch_keep_their_depth_15126() {
    assert_pairs(7, true);
}

/// The sizes on both sides of the ones that went wrong.
#[test]
fn fewer_and_more_pairs_of_pockets_keep_their_depth_15126() {
    for (places, notched) in [(8, false), (12, false), (6, true)] {
        assert_pairs(places, notched);
    }
}

/// Slanted pockets with a triangular outline, and enough openings beside the slab
/// for its faces to be split twice (from 49 on). One pocket is cut on its own, two in one go.
#[test]
fn a_slanted_pocket_is_cut_as_drawn_15126() {
    const SIDE: f64 = 4_000.0;
    let triangle = format!(
        "#30=IFCCARTESIANPOINTLIST2D(((-200.,-200.),(200.,-200.),(-200.,200.),(-200.,-200.)));
#31=IFCINDEXEDPOLYCURVE(#30,$,.F.);
#32=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#31);
#33=IFCCARTESIANPOINT((0.,0.,{:?}));
#34=IFCAXIS2PLACEMENT3D(#33,$,$);
#36=IFCDIRECTION((3.,0.,4.));
#35=IFCEXTRUDEDAREASOLID(#32,#34,#36,{:?});
#40=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#35));
",
        -DEPTH,
        DEPTH * 5.0 / 4.0,
    );
    let pocket = 400.0 * 400.0 / 2.0 * DEPTH;
    for pockets in [1, 2] {
        let inside = (0..pockets).map(|k| [1_000.0 * k as f64 - 500.0, 0.0]);
        let beside = (0..60).map(|k| [1_000.0 * f64::from(k), 2.0 * SIDE]);
        let ifc = slab(SIDE, false, &triangle, &inside.chain(beside).collect::<Vec<_>>());
        let want = (SIDE * SIDE * THICKNESS - pockets as f64 * pocket) * 1.0e-9;
        assert_slab(&format!("{pockets} slanted pockets"), &ifc, want, SIDE);
    }
}
