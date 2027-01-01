// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: faces that meet after a cut can store their shared corner a rounding step
//! apart. The bar of the issue, cut to length in an IFC file, comes out closed bit for
//! bit, although the geometry engine leaves it open when it cuts it once.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::GeometryRouter;
use ifc_lite_processing::process_geometry;
use std::collections::HashMap;

const BEAM: u32 = 30;
/// Where the bar is cut off, in metres.
const CUT: f64 = 4.1;

/// A bar of 100 x 50 mm and 4.5 m with a step of `rise` metres along the middle of its
/// upper side, less a block that takes its end. `milli`: a file in millimetres.
fn model(rise: f64, milli: bool) -> String { model_of(rise, milli, [1.0, 0.0], 0.0) }
fn model_of(rise: f64, milli: bool, [cos, sin]: [f64; 2], slope: f64) -> String {
    let unit = if milli { 1000.0 } else { 1.0 };
    let l = |metres: f64| format!("{:?}", (metres * unit * 1e9).round() / 1e9);
    let ring = [[0.0, 0.0], [0.1, 0.0], [0.1, 0.05], [0.05, 0.05], [0.05, 0.05 + rise], [0.0, 0.05 + rise]];
    let points: String =
        ring.iter().enumerate().map(|(i, [x, y])| format!("#{}=IFCCARTESIANPOINT(({},{}));\n", 100 + i, l(cos * x - sin * y), l(sin * x + cos * y))).collect();
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#5=IFCAXIS2PLACEMENT3D(#1,$,$);
#7=IFCLOCALPLACEMENT($,#5);
#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#9=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);
#10=IFCUNITASSIGNMENT((#9));
#11=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#8),#10);
{points}#110=IFCPOLYLINE((#100,#101,#102,#103,#104,#105,#100));
#111=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#110);
#112=IFCEXTRUDEDAREASOLID(#111,#5,#3,{length});
#120=IFCCARTESIANPOINT((0.,0.));
#121=IFCAXIS2PLACEMENT2D(#120,$);
#122=IFCRECTANGLEPROFILEDEF(.AREA.,$,#121,{one},{one});
#123=IFCCARTESIANPOINT((0.,0.,{cut}));
#126=IFCDIRECTION(({slope:?},0.,1.));
#124=IFCAXIS2PLACEMENT3D(#123,#126,$);
#125=IFCEXTRUDEDAREASOLID(#122,#124,#3,{one});
#130=IFCBOOLEANRESULT(.DIFFERENCE.,#112,#125);
#21=IFCSHAPEREPRESENTATION(#8,'Body','CSG',(#130));
#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#21));
#{BEAM}=IFCBEAM('0000000000000000000002',$,'Bar',$,$,#7,#22,$,$);
ENDSEC;
END-ISO-10303-21;
",
        prefix = if milli { ".MILLI." } else { "$" },
        length = l(4.5),
        one = l(1.0),
        cut = l(CUT),
    )
}

/// Edges whose two sides do not name the same corners, bit for bit.
fn open_edges(positions: &[f32], indices: &[u32]) -> usize {
    let key = |i: u32| [0, 1, 2].map(|k| (positions[3 * i as usize + k] + 0.0).to_bits());
    let mut edges: HashMap<_, i32> = HashMap::new();
    for t in indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(key);
        for (x, y) in [(a, b), (b, c), (c, a)] {
            *edges.entry((x.min(y), x.max(y))).or_default() += (x < y) as i32 - (y < x) as i32;
        }
    }
    edges.values().filter(|&&n| n != 0).count()
}

fn volume(positions: &[f32], indices: &[u32]) -> f64 {
    let at = |i: u32| [0, 1, 2].map(|k| f64::from(positions[3 * i as usize + k]));
    let triple = |[a, b, c]: [[f64; 3]; 3]| {
        a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
    };
    indices.chunks_exact(3).map(|t| triple([t[0], t[1], t[2]].map(at))).sum::<f64>() / 6.0
}

#[test]
fn the_bar_of_the_issue_is_closed_bit_for_bit_14824() {
    for milli in [false, true] {
        for rise in [600.0e-6, 449.0e-6] {
            let what = format!("step of {rise} m, millimetres: {milli}");
            let content = model(rise, milli);

            // One pass through the engine leaves gaps: what the second try is for.
            let mut decoder = EntityDecoder::new(&content);
            let router = GeometryRouter::with_units(&content, &mut decoder);
            let beam = decoder.decode_by_id(BEAM).expect("the bar");
            let once = router.process_element(&beam, &mut decoder).expect("the bar is meshed");
            assert!(open_edges(&once.positions, &once.indices) > 0, "{what}: nothing to close");

            let result = process_geometry(content.as_bytes());
            let [bar] = &result.meshes[..] else { panic!("{what}: {} meshes", result.meshes.len()) };
            assert_eq!(open_edges(&bar.positions, &bar.indices), 0, "{what}");
            // The cut may move by half a step of the kernel's 15.3 um grid.
            let expected = CUT * (0.1 * 0.05 + 0.05 * rise);
            let got = volume(&bar.positions, &bar.indices).abs();
            assert!((got - expected).abs() < 2.0e-5, "{what}: {got} m3, not {expected}");
            assert_eq!(result.stats.total_csg_failures, 0, "{what}");
        }
    }
}

#[test]
fn zz_explore() {
    for milli in [false, true] {
        for rise in [600.0e-6, 449.0e-6] {
            let (mut n, mut left, mut more) = (0, 0, 0);
            let mut shown = 0;
            for turn in [[1.0, 0.0], [0.8, 0.6], [0.28, 0.96]] {
                for k in 0..60 {
                    let slope = k as f64 / 100.0;
                    let content = model_of(rise, milli, turn, slope);
                    let mut decoder = EntityDecoder::new(&content);
                    let router = GeometryRouter::with_units(&content, &mut decoder);
                    let beam = decoder.decode_by_id(BEAM).expect("the bar");
                    let once = router.process_element(&beam, &mut decoder).expect("the bar is meshed");
                    let bar = &process_geometry(content.as_bytes()).meshes[0];
                    let (a, b) = (open_edges(&once.positions, &once.indices), open_edges(&bar.positions, &bar.indices));
                    n += (a > 0) as i32; left += (b > 0) as i32; more += (b > a) as i32;
                    if a > 0 && shown < 6 { shown += 1; eprintln!("ZZ   turn {turn:?} slope {slope}: {a} -> {b}"); }
                }
            }
            eprintln!("ZZ mm {milli} rise {rise}: open once {n} of 180, finally {left}, more {more}");
        }
    }
}
