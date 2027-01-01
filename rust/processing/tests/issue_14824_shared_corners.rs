// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: faces that meet after a cut can store their shared corner a rounding step
//! apart. The bar of the issue, cut to length in an IFC file, comes out closed bit for
//! bit, although the geometry engine leaves it open when it cuts it once.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, DEFAULT_GEOM_HASH_TOLERANCE};
use ifc_lite_processing::element::{
    produce_element_meshes, ElementJobKind, ElementMeshJob, GeometryHashConfig, MeshProductionContext,
    MeshProductionOptions, ProducedElementMeshes,
};
use ifc_lite_processing::{process_geometry, recover_occurrences_flat, RawInstanceOccurrence};
use rustc_hash::FxHashMap;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

const BEAM: u32 = 30;
/// Where the bar is cut off, in metres.
const CUT: f64 = 4.1;

/// A bar of 100 x 50 mm and 4.5 m with a step of `rise` metres along the middle of its
/// upper side, less a block that takes its end. The cut falls by `slope` along x.
/// `milli`: a file in millimetres.
fn model(rise: f64, milli: bool, slope: f64) -> String {
    let unit = if milli { 1000.0 } else { 1.0 };
    let l = |metres: f64| format!("{:?}", (metres * unit * 1e9).round() / 1e9);
    let ring = [[0.0, 0.0], [0.1, 0.0], [0.1, 0.05], [0.05, 0.05], [0.05, 0.05 + rise], [0.0, 0.05 + rise]];
    let points: String =
        ring.iter().enumerate().map(|(i, [x, y])| format!("#{}=IFCCARTESIANPOINT(({},{}));\n", 100 + i, l(*x), l(*y))).collect();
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

/// The bar with either step, in either unit, cut off square and at several slopes. Every
/// cut leaves it closed bit for bit.
#[test]
fn the_bar_of_the_issue_is_closed_bit_for_bit_14824() {
    let mut open_once = 0;
    for (milli, rise) in [(false, 600.0e-6), (false, 449.0e-6), (true, 600.0e-6), (true, 449.0e-6)] {
        for slope in [0.0, 0.01, 0.04, 0.06, 0.07, 0.1, 0.11, 0.3] {
            let what = format!("step of {rise} m, millimetres: {milli}, slope {slope}");
            let content = model(rise, milli, slope);

            // The geometry engine alone leaves some open.
            let mut decoder = EntityDecoder::new(&content);
            let router = GeometryRouter::with_units(&content, &mut decoder);
            let beam = decoder.decode_by_id(BEAM).expect("the bar");
            let once = router.process_element(&beam, &mut decoder).expect("the bar is meshed");
            open_once += usize::from(open_edges(&once.positions, &once.indices) > 0);

            let result = process_geometry(content.as_bytes());
            let [bar] = &result.meshes[..] else { panic!("{what}: {} meshes", result.meshes.len()) };
            assert_eq!(open_edges(&bar.positions, &bar.indices), 0, "{what}");
            // The cut plane meets the bar's axis-parallel edge at (0, 0, CUT) and falls with x.
            let (low, high) = (0.1 * 0.05, 0.05 * rise);
            let expected = CUT * (low + high) - slope * (low * 0.05 + high * 0.025);
            let got = volume(&bar.positions, &bar.indices).abs();
            // The kernel's 15.3 um grid may move each face by half a step.
            assert!((got - expected).abs() < 7.7e-6 * CUT * 0.31, "{what}: {got} m3, not {expected}");
            assert_eq!(result.stats.total_csg_failures, 0, "{what}");
        }
    }
    assert!(open_once > 0, "no cut leaves a gap to close");
}

/// The bar as the browser asks for it, with its fingerprint, volume and closure verdict.
fn fingerprinted(content: &str) -> ProducedElementMeshes {
    let context = MeshProductionContext {
        void_index: &FxHashMap::default(),
        geometry_style_index: &FxHashMap::default(),
        indexed_colour_full: &FxHashMap::default(),
        element_material_colors: &FxHashMap::default(),
        texture_index: &FxHashMap::default(),
        site_local_rotation: None,
    };
    let hash = GeometryHashConfig { tolerance: DEFAULT_GEOM_HASH_TOLERANCE, world_rtc: [0.0; 3] };
    let options = MeshProductionOptions { geometry_hash: Some(hash), ..Default::default() };
    let mut decoder = EntityDecoder::new(content);
    let router = GeometryRouter::with_units(content, &mut decoder);
    let beam = decoder.decode_by_id(BEAM).expect("the bar");
    let job = ElementMeshJob {
        id: BEAM,
        ifc_type: beam.ifc_type.clone(),
        entity: &beam,
        kind: ElementJobKind::Product,
        element_color: None,
        metadata: None,
    };
    produce_element_meshes(&job, &context, &options, &mut decoder, &router)
}

/// What is said about the bar is true of the mesh that ships: closed, with its volume.
#[test]
fn the_closure_and_volume_are_those_of_the_closed_bar_14824() {
    let mut wrong = Vec::new();
    for (milli, rise) in [(false, 600.0e-6), (false, 449.0e-6), (true, 600.0e-6), (true, 449.0e-6)] {
        for slope in [0.0, 0.01, 0.04, 0.06, 0.07, 0.1, 0.11, 0.3] {
            let what = format!("step of {rise} m, millimetres: {milli}, slope {slope}");
            let bar = fingerprinted(&model(rise, milli, slope));
            let [mesh] = &bar.meshes[..] else { panic!("{what}: {} meshes", bar.meshes.len()) };
            assert_eq!(open_edges(&mesh.positions, &mesh.indices), 0, "{what}");
            let ships = volume(&mesh.positions, &mesh.indices).abs();
            let closed = bar.geometry_closure.is_some_and(|c| c.is_trustworthy_solid());
            if !closed || !bar.geometry_volume.is_some_and(|said| (said - ships).abs() <= 1e-4 * ships) {
                wrong.push(format!("{what}: closed {closed}, volume {:?}, ships {ships}", bar.geometry_volume));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// A copy of a shared shape that becomes a mesh of its own is baked from the shape as it
/// was cut, so its gaps are closed on the copy.
#[test]
fn a_copy_of_a_shared_shape_is_closed_too_14824() {
    let corners = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let mut source = ifc_lite_geometry::Mesh::new();
    source.positions = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]].concat().iter().flat_map(|&i: &usize| corners[i]).collect();
    source.normals = [0.0, 0.0, 1.0].repeat(12);
    source.indices = (0..12).collect();
    // One face has its own copy of the corner at x = 1.
    source.positions[6] += 2.0 * f32::EPSILON;
    assert!(open_edges(&source.positions, &source.indices) > 0);

    let mut world_transform = [0.0; 16];
    (0..4).for_each(|k| world_transform[5 * k] = 1.0);
    let copy = RawInstanceOccurrence {
        express_id: 1,
        ifc_type: "IfcFlowFitting".to_string(),
        global_id: None,
        name: None,
        presentation_layer: None,
        color: [1.0; 4],
        rep_identity: 7,
        world_transform,
        geometry_item_id: None,
    };
    let cache = Arc::new(Mutex::new([(7, Arc::new(source))].into_iter().collect()));
    let mut out = Vec::new();
    assert!(recover_occurrences_flat(7, &[copy], &cache, [0.0; 3], &mut out));
    assert_eq!(open_edges(&out[0].positions, &out[0].indices), 0);
}
